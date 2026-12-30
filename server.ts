import express, { Request, Response, NextFunction } from 'express';
import { createServer as createViteServer } from 'vite';
import path from 'path';
import fs from 'fs';
import { fileURLToPath } from 'url';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { mongoService } from './src/services/mongodb';
import { r2StorageService } from './src/services/r2Storage';
import { uazapiService, UazapiHttpError } from './src/services/uazapi';
import {
  workspaceManager,
  WorkspaceState,
  SessionData,
  ApiLogEntry,
  WhatsAppAccount,
  sanitizeSlug,
  isValidCustomSlug,
} from './src/services/workspaceManager';
import {
  createXpagCharge,
  getPublicXpagConfig,
  loadXpagPayments,
  formatExpirationDate,
  testXpagConnection,
  normalizeXpagConfig,
} from './src/services/xpag';
import { FlowExecutionCoordinator } from './src/services/flowExecutionRuntime';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const UPLOADS_DIR = path.resolve(__dirname, 'uploads');
if (!fs.existsSync(UPLOADS_DIR)) {
  fs.mkdirSync(UPLOADS_DIR, { recursive: true });
}

interface WorkspaceRequest extends Request {
  workspace: WorkspaceState;
}

function getWorkspaceFromReq(req: Request): WorkspaceState {
  const headerSlug = req.headers['x-workspace-id'];
  const querySlug = req.query.workspace;
  const raw =
    (typeof headerSlug === 'string' && headerSlug.trim()) ||
    (typeof querySlug === 'string' && querySlug.trim()) ||
    'default';
  return workspaceManager.getWorkspace(sanitizeSlug(raw));
}

function getRequestBaseUrl(req: Request): string {
  const proto = (req.headers['x-forwarded-proto'] as string) || req.protocol || 'http';
  const host = (req.headers['x-forwarded-host'] as string) || req.get('host') || 'localhost:3000';
  return `${proto}://${host}`;
}

function addApiLog(ws: WorkspaceState, entry: Omit<ApiLogEntry, 'id' | 'timestamp'>): ApiLogEntry {
  const fullEntry: ApiLogEntry = {
    id: `log_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
    timestamp: new Date().toISOString(),
    ...entry,
  };
  ws.apiLogs.unshift(fullEntry);
  if (ws.apiLogs.length > 200) {
    ws.apiLogs = ws.apiLogs.slice(0, 200);
  }
  ws.saveLogs();

  if (mongoService.isConnected(ws.slug)) {
    mongoService.addLog(fullEntry, ws.slug).catch((err) => {
      console.error(`[MongoDB:${ws.slug}] Error persisting log:`, err);
    });
  }
  return fullEntry;
}

function analyzeMetaError(status: number, data: any, recipient?: string): {
  code?: number;
  subcode?: number;
  message: string;
  type?: string;
  fbtrace_id?: string;
  tip: string;
} {
  const metaErr = data?.error || {};
  const code = metaErr.code;
  const subcode = metaErr.error_subcode;
  const message = metaErr.message || (typeof data === 'string' ? data : `HTTP ${status}`);
  const type = metaErr.type;
  const fbtrace_id = metaErr.fbtrace_id;

  let tip = 'Ocorreu um erro na API da Meta. Verifique o payload e a resposta completa abaixo.';

  if (code === 190) {
    tip =
      'Token de Acesso Inválido ou Expirado: Gere um "Token de Usuário do Sistema" permanente no Meta Business Manager com a permissão "whatsapp_business_messaging".';
  } else if (code === 131037) {
    tip =
      'Nome de Exibição Pendente de Aprovação (#131037): O número precisa ter o Nome de Exibição aprovado pela Meta antes de enviar mensagens ativas.';
  } else if (code === 131030) {
    tip = `Número Não Autorizado no Modo Teste: Adicione ${recipient || 'o número de destino'} na lista "Para" (To) no painel Meta Developers > WhatsApp > Configuração da API.`;
  } else if (code === 131047) {
    tip =
      'Janela de Atendimento Fechada: O período de 24h/72h expirou. A Meta exige Template pré-aprovado ou nova mensagem do cliente.';
  } else if (code === 100) {
    tip =
      'Parâmetro Inválido: Verifique o Phone Number ID e se o telefone está com DDI+DDD sem símbolos (ex: 5215512345678 ou 5511999999999).';
  } else if (code === 133010) {
    tip = 'Número Não Registrado no WhatsApp.';
  } else if (status === 401 || status === 403) {
    tip = 'Permissão Negada: Verifique se o Access Token possui a permissão "whatsapp_business_messaging".';
  } else if (status === 404) {
    tip = 'Phone Number ID Inexistente: Confira o ID no painel da Meta Developers.';
  }

  return { code, subcode, message, type, fbtrace_id, tip };
}

function replaceVariables(template: string, variables: Record<string, string>): string {
  if (!template) return '';
  return template.replace(/\{\{([^}]+)\}\}/g, (match, key) => {
    const cleanKey = key.trim();
    return variables[cleanKey] !== undefined ? variables[cleanKey] : match;
  });
}

function persistSession(ws: WorkspaceState, session: SessionData) {
  ws.saveSessions();
  if (mongoService.isConnected(ws.slug)) {
    mongoService.saveSession(session, ws.slug).catch((err) => {
      console.error(`[MongoDB:${ws.slug}] Error saving session:`, err);
    });
  }
}

function updateWindowState(session: SessionData): SessionData {
  if (session.windowExpiresAt) {
    session.isWindowOpen = Date.now() < new Date(session.windowExpiresAt).getTime();
  } else {
    session.isWindowOpen = false;
  }
  return session;
}

function getOrCreateSession(
  ws: WorkspaceState,
  phoneNumber: string,
  accountId?: string
): SessionData {
  let session = ws.sessions.get(phoneNumber);
  const now = new Date();
  if (!session) {
    const acc =
      ws.whatsappAccounts.find((a) => a.id === accountId) ||
      ws.whatsappAccounts.find((a) => a.isDefault) ||
      ws.whatsappAccounts[0];
    const windowExpires = new Date(now.getTime() + 24 * 60 * 60 * 1000);
    const autoDelete = new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000);

    session = {
      phoneNumber,
      accountId: acc?.id || '',
      accountPhoneNumberId: acc?.phoneNumberId || ws.metaConfig.phoneNumberId || '',
      activeFlowId: acc?.flow?.id || ws.currentFlow.id,
      currentNodeId: null,
      waitingForInput: false,
      variables: { phone: phoneNumber },
      history: [],
      lastCustomerMessageAt: now.toISOString(),
      windowExpiresAt: windowExpires.toISOString(),
      windowType: '24h_standard',
      isWindowOpen: true,
      botPaused: false,
      flowCompleted: false,
      autoDeleteDays: 7,
      autoDeleteAt: autoDelete.toISOString(),
      createdAt: now.toISOString(),
      updatedAt: now.toISOString(),
    };
    ws.sessions.set(phoneNumber, session);
    persistSession(ws, session);
  } else {
    if (accountId && !session.accountId) {
      session.accountId = accountId;
    }
    updateWindowState(session);
  }
  return session;
}

function cleanupExpiredSessions(ws: WorkspaceState) {
  const now = Date.now();
  let deletedCount = 0;
  for (const [phone, s] of ws.sessions.entries()) {
    if (phone === 'simulator_user') continue;
    const days = s.autoDeleteDays || 7;
    const lastActive = new Date(s.updatedAt).getTime();
    if (now - lastActive > days * 24 * 60 * 60 * 1000) {
      ws.sessions.delete(phone);
      if (mongoService.isConnected(ws.slug)) {
        mongoService.deleteSession(phone, ws.slug).catch(console.error);
      }
      deletedCount++;
    }
  }
  if (deletedCount > 0) {
    ws.saveSessions();
  }
}

// Fetch real phone number info from Meta Graph API
async function fetchMetaPhoneDetails(phoneNumberId: string, accessToken: string) {
  const url = `https://graph.facebook.com/v21.0/${encodeURIComponent(
    phoneNumberId
  )}?fields=id,display_phone_number,verified_name,quality_rating,code_verification_status`;
  const response = await fetch(url, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  const rawText = await response.text();
  let data: any;
  try {
    data = JSON.parse(rawText);
  } catch {
    data = { raw: rawText };
  }
  return { ok: response.ok, status: response.status, data };
}

function inferMimeType(filename: string): string {
  const extension = path.extname(filename).toLowerCase();
  const types: Record<string, string> = {
    '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp',
    '.gif': 'image/gif', '.pdf': 'application/pdf', '.mp3': 'audio/mpeg', '.ogg': 'audio/ogg',
    '.opus': 'audio/ogg', '.m4a': 'audio/mp4', '.mp4': 'video/mp4', '.mov': 'video/quicktime',
  };
  return types[extension] || 'application/octet-stream';
}

async function sendMetaWhatsAppMessage(
  ws: WorkspaceState,
  recipientPhone: string,
  messageType: 'text' | 'image' | 'document' | 'audio' | 'video',
  payload: { text?: string; mediaUrl?: string; caption?: string; filename?: string; replyToMessageId?: string },
  accountOverride?: { id?: string; name?: string; phoneNumberId?: string; accessToken?: string; uazapiToken?: string }
): Promise<{ success: boolean; data?: any; error?: string; logEntry?: ApiLogEntry }> {
  // UazAPI is the canonical WhatsApp transport. The Meta branch below remains
  // only as a compatibility path for legacy accounts that have not been
  // migrated yet; newly created lines always carry an isolated UazAPI token.
  if (accountOverride?.uazapiToken) {
    const cleanPhone = recipientPhone.replace(/\D/g, '');
    const isMedia = messageType !== 'text';
    const endpoint = isMedia ? 'POST /send/media' : 'POST /send/text';
    let requestPayload: any;
    try {
      let data: any;
      if (!isMedia) {
        requestPayload = { number: cleanPhone, text: payload.text || '', replyid: payload.replyToMessageId };
        data = await uazapiService.sendText(accountOverride.uazapiToken, cleanPhone, payload.text || '', payload.replyToMessageId);
      } else {
        let file = payload.mediaUrl || '';
        if (file.startsWith('/uploads/')) {
          const filename = path.basename(file);
          const localPath = path.resolve(UPLOADS_DIR, filename);
          if (!localPath.startsWith(`${UPLOADS_DIR}${path.sep}`) || !fs.existsSync(localPath)) {
            throw new Error('O arquivo local informado não foi encontrado.');
          }
          const mime = inferMimeType(filename);
          file = `data:${mime};base64,${fs.readFileSync(localPath).toString('base64')}`;
        }
        if (!file) throw new Error('Nenhuma mídia foi informada.');
        const type = messageType === 'audio' ? 'audio' : messageType;
        requestPayload = {
          number: cleanPhone,
          type,
          file: /^data:/i.test(file) ? '[base64]' : file,
          text: messageType === 'audio' ? undefined : payload.caption,
          docName: messageType === 'document' ? payload.filename || 'documento.pdf' : undefined,
          replyid: payload.replyToMessageId,
        };
        data = await uazapiService.sendMedia(accountOverride.uazapiToken, {
          number: cleanPhone,
          type,
          file,
          text: messageType === 'audio' ? undefined : payload.caption,
          docName: messageType === 'document' ? payload.filename || 'documento.pdf' : undefined,
          replyid: payload.replyToMessageId,
        });
      }
      const log = addApiLog(ws, {
        type: 'outgoing_message', direction: 'outbound', endpoint,
        accountId: accountOverride.id, accountName: accountOverride.name,
        recipient: cleanPhone, messageType, httpStatus: 200, success: true,
        requestPayload, responseBody: data,
      });
      return { success: true, data, logEntry: log };
    } catch (err: any) {
      const status = err instanceof UazapiHttpError ? err.status : 500;
      const responseBody = err instanceof UazapiHttpError ? err.responseBody : undefined;
      const message = err?.message || 'Falha ao enviar mensagem pela UazAPI.';
      const log = addApiLog(ws, {
        type: 'error', direction: 'outbound', endpoint,
        accountId: accountOverride.id, accountName: accountOverride.name,
        recipient: cleanPhone, messageType, httpStatus: status, success: false,
        requestPayload, responseBody, metaErrorMessage: message,
        diagnosticTip: responseBody?.provider_message_ptbr || responseBody?.message_ptbr || message,
      });
      return { success: false, error: `UazAPI (${status}): ${message}`, data: responseBody, logEntry: log };
    }
  }

  const activePhoneNumberId = (accountOverride?.phoneNumberId || ws.metaConfig.phoneNumberId || '').trim();
  const activeAccessToken = (accountOverride?.accessToken || ws.metaConfig.accessToken || '').trim();

  if (!activePhoneNumberId || !activeAccessToken) {
    const log = addApiLog(ws, {
      type: 'error',
      direction: 'outbound',
      endpoint: `POST /v21.0/${activePhoneNumberId || '{phoneNumberId}'}/messages`,
      recipient: recipientPhone,
      messageType,
      success: false,
      metaErrorMessage: 'Credenciais da Meta Cloud API não configuradas.',
      diagnosticTip:
        'Acesse "Configuração Meta API" e informe seu Phone Number ID e Access Token reais.',
    });
    return {
      success: false,
      error: 'Credenciais da Meta Cloud API não configuradas.',
      logEntry: log,
    };
  }

  const cleanPhone = recipientPhone.replace(/\D/g, '');
  const endpoint = `POST /v21.0/${activePhoneNumberId}/messages`;
  const url = `https://graph.facebook.com/v21.0/${activePhoneNumberId}/messages`;

  const body: any = {
    messaging_product: 'whatsapp',
    recipient_type: 'individual',
    to: cleanPhone,
    type: messageType,
  };

  if (messageType === 'text') {
    body.text = { body: payload.text || '' };
  } else if (messageType === 'image') {
    body.image = { link: payload.mediaUrl, caption: payload.caption || undefined };
  } else if (messageType === 'audio') {
    body.audio = { link: payload.mediaUrl };
  } else if (messageType === 'video') {
    body.video = { link: payload.mediaUrl, caption: payload.caption || undefined };
  } else if (messageType === 'document') {
    body.document = {
      link: payload.mediaUrl,
      caption: payload.caption || undefined,
      filename: payload.filename || 'documento.pdf',
    };
  }

  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${activeAccessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
    });

    const rawText = await res.text();
    let data: any;
    try {
      data = JSON.parse(rawText);
    } catch {
      data = { raw: rawText };
    }

    if (!res.ok) {
      const diag = analyzeMetaError(res.status, data, cleanPhone);
      const log = addApiLog(ws, {
        type: 'error',
        direction: 'outbound',
        endpoint,
        recipient: cleanPhone,
        messageType,
        httpStatus: res.status,
        success: false,
        requestPayload: body,
        responseBody: data,
        metaErrorCode: diag.code,
        metaErrorSubcode: diag.subcode,
        metaErrorMessage: diag.message,
        metaErrorType: diag.type,
        metaFbTraceId: diag.fbtrace_id,
        diagnosticTip: diag.tip,
      });
      return {
        success: false,
        error: `Meta API Erro (${res.status} - Código ${diag.code || 'N/A'}): ${diag.message}`,
        data,
        logEntry: log,
      };
    }

    const log = addApiLog(ws, {
      type: 'outgoing_message',
      direction: 'outbound',
      endpoint,
      recipient: cleanPhone,
      messageType,
      httpStatus: res.status,
      success: true,
      requestPayload: body,
      responseBody: data,
    });
    return { success: true, data, logEntry: log };
  } catch (err: any) {
    const log = addApiLog(ws, {
      type: 'error',
      direction: 'outbound',
      endpoint,
      recipient: cleanPhone,
      messageType,
      success: false,
      requestPayload: body,
      metaErrorMessage: err.message || 'Falha de rede ao conectar à Meta API',
      diagnosticTip: 'Verifique se o servidor consegue acessar graph.facebook.com.',
    });
    return { success: false, error: err.message || 'Network error calling Meta API', logEntry: log };
  }
}

function getActiveFlowForSession(ws: WorkspaceState, session: SessionData) {
  const sessionAccount =
    ws.whatsappAccounts.find((a) => a.id === session.accountId) ||
    ws.whatsappAccounts.find((a) => a.isDefault) ||
    ws.whatsappAccounts[0];
  return {
    account: sessionAccount,
    flow: sessionAccount?.flow || ws.currentFlow,
  };
}

function evaluateCondition(value: string, operator: string, expected: string): boolean {
  const val = (value || '').trim().toLowerCase();
  const exp = (expected || '').trim().toLowerCase();
  if (operator === 'equals') return val === exp;
  if (operator === 'starts_with') return val.startsWith(exp);
  if (operator === 'not_empty') return val.length > 0;
  return val.includes(exp);
}

type DurableWaitKind = 'delay' | 'reply_timeout' | 'node_delay';
type DelayUnit = 'seconds' | 'minutes' | 'hours' | 'days' | 'months';

function addDelay(base: Date, value: number, unit: DelayUnit): Date {
  const multipliers: Record<DelayUnit, number> = {
    seconds: 1000,
    minutes: 60 * 1000,
    hours: 60 * 60 * 1000,
    days: 24 * 60 * 60 * 1000,
    months: 30 * 24 * 60 * 60 * 1000,
  };
  return new Date(base.getTime() + Math.max(1, Number(value) || 1) * multipliers[unit]);
}

function clearDurableWait(session: SessionData) {
  session.waitingUntil = undefined;
  session.waitingNodeId = undefined;
  session.waitingNextNodeId = undefined;
  session.waitingKind = undefined;
  session.waitingIsLiveWhatsApp = undefined;
}

function scheduleDurableWait(
  session: SessionData,
  node: any,
  kind: DurableWaitKind,
  isLiveWhatsApp: boolean,
  nextNodeId?: string
) {
  const data = node?.data || {};
  let dueAt: Date;
  if (kind === 'delay' && data.delayMode === 'until' && data.delayUntil) {
    const parsed = new Date(data.delayUntil);
    dueAt = Number.isNaN(parsed.getTime())
      ? addDelay(new Date(), data.delayValue ?? data.delaySeconds ?? 2, data.delayUnit || 'seconds')
      : parsed;
  } else if (kind === 'reply_timeout') {
    dueAt = addDelay(new Date(), data.waitReplyTimeoutValue || 15, data.waitReplyTimeoutUnit || 'minutes');
  } else if (kind === 'node_delay') {
    dueAt = addDelay(new Date(), data.nextDelayValue || 1, data.nextDelayUnit || 'seconds');
  } else {
    dueAt = addDelay(new Date(), data.delayValue ?? data.delaySeconds ?? 2, data.delayUnit || 'seconds');
  }
  session.waitingUntil = dueAt.toISOString();
  session.waitingNodeId = node.id;
  session.waitingNextNodeId = nextNodeId;
  session.waitingKind = kind;
  session.waitingIsLiveWhatsApp = isLiveWhatsApp;
  session.updatedAt = new Date().toISOString();
}

function scheduleNextNodeDelay(session: SessionData, node: any, nextNodeId: string, isLiveWhatsApp: boolean): boolean {
  if (!node?.data?.nextDelayEnabled || !nextNodeId) return false;
  scheduleDurableWait(session, node, 'node_delay', isLiveWhatsApp, nextNodeId);
  return true;
}

const flowExecutionCoordinator = new FlowExecutionCoordinator();

function flowExecutionKey(ws: WorkspaceState, session: SessionData): string {
  return `${ws.slug}:${session.accountId || 'default'}:${session.phoneNumber}`;
}

async function executeFlowSteps(
  ws: WorkspaceState,
  session: SessionData,
  isLiveWhatsApp: boolean = false,
  publicBaseUrl: string = ''
): Promise<{ executionErrors: string[]; lastLog?: ApiLogEntry }> {
  if (session.botPaused) {
    return { executionErrors: [] };
  }

  // Durable waits are resumed by the scheduler; do not hold an HTTP request
  // or an in-memory Promise open for minutes or days.
  if (session.waitingUntil && session.waitingKind) {
    return { executionErrors: [] };
  }

  const { account: sessionAccount, flow: activeFlow } = getActiveFlowForSession(ws, session);
  const nodes = activeFlow?.nodes || [];
  const edges = activeFlow?.edges || [];
  const accountCreds = sessionAccount
    ? {
        id: sessionAccount.id,
        name: sessionAccount.name,
        phoneNumberId: sessionAccount.phoneNumberId,
        accessToken: sessionAccount.accessToken,
        uazapiToken: sessionAccount.uazapiToken,
      }
    : undefined;

  const executionErrors: string[] = [];
  let lastLog: ApiLogEntry | undefined;

  if (!session.currentNodeId) {
    const startNode = nodes.find((n: any) => n.type === 'start') || nodes[0];
    if (!startNode) return { executionErrors };
    session.currentNodeId = startNode.id;
  }

  let safetyCounter = 0;
  while (safetyCounter < 30) {
    safetyCounter++;
    const currentNode = nodes.find((n: any) => n.id === session.currentNodeId);
    if (!currentNode) break;

    let selectedSourceHandle: string | null = null;

    if (currentNode.type === 'send_text') {
      const parsedText = replaceVariables(currentNode.data.text || '', session.variables);
      session.history.push({
        id: `msg_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
        sender: 'bot',
        type: 'text',
        content: parsedText,
        timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
      });

      if (isLiveWhatsApp) {
        const sendResult = await sendMetaWhatsAppMessage(
          ws,
          session.phoneNumber,
          'text',
          { text: parsedText },
          accountCreds
        );
        if (sendResult.logEntry) lastLog = sendResult.logEntry;
        if (!sendResult.success) {
          executionErrors.push(sendResult.error || 'Erro ao enviar mensagem de texto.');
          break;
        }
      }
    } else if (currentNode.type === 'send_image') {
      const parsedCaption = replaceVariables(currentNode.data.caption || '', session.variables);
      session.history.push({
        id: `msg_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
        sender: 'bot',
        type: 'image',
        content: parsedCaption,
        mediaUrl: currentNode.data.mediaUrl,
        timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
      });

      if (isLiveWhatsApp && currentNode.data.mediaUrl) {
        const sendResult = await sendMetaWhatsAppMessage(
          ws,
          session.phoneNumber,
          'image',
          { mediaUrl: currentNode.data.mediaUrl, caption: parsedCaption },
          accountCreds
        );
        if (sendResult.logEntry) lastLog = sendResult.logEntry;
        if (!sendResult.success) {
          executionErrors.push(sendResult.error || 'Erro ao enviar imagem.');
          break;
        }
      }
    } else if (currentNode.type === 'send_audio') {
      session.history.push({
        id: `msg_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
        sender: 'bot',
        type: 'audio',
        content: '[Mensagem de Voz / Áudio]',
        mediaUrl: currentNode.data.mediaUrl,
        filename: currentNode.data.filename || 'audio.mp3',
        timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
      });

      if (isLiveWhatsApp && currentNode.data.mediaUrl) {
        const sendResult = await sendMetaWhatsAppMessage(
          ws,
          session.phoneNumber,
          'audio',
          { mediaUrl: currentNode.data.mediaUrl },
          accountCreds
        );
        if (sendResult.logEntry) lastLog = sendResult.logEntry;
        if (!sendResult.success) {
          executionErrors.push(sendResult.error || 'Erro ao enviar áudio.');
          break;
        }
      }
    } else if (currentNode.type === 'send_video') {
      const parsedCaption = replaceVariables(currentNode.data.caption || '', session.variables);
      session.history.push({
        id: `msg_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
        sender: 'bot',
        type: 'video',
        content: parsedCaption || '[Vídeo Enviado]',
        mediaUrl: currentNode.data.mediaUrl,
        caption: parsedCaption,
        timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
      });

      if (isLiveWhatsApp && currentNode.data.mediaUrl) {
        const sendResult = await sendMetaWhatsAppMessage(
          ws,
          session.phoneNumber,
          'video',
          { mediaUrl: currentNode.data.mediaUrl, caption: parsedCaption },
          accountCreds
        );
        if (sendResult.logEntry) lastLog = sendResult.logEntry;
        if (!sendResult.success) {
          executionErrors.push(sendResult.error || 'Erro ao enviar vídeo.');
          break;
        }
      }
    } else if (currentNode.type === 'send_document') {
      const parsedCaption = replaceVariables(currentNode.data.caption || '', session.variables);
      session.history.push({
        id: `msg_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
        sender: 'bot',
        type: 'document',
        content: parsedCaption,
        mediaUrl: currentNode.data.mediaUrl,
        filename: currentNode.data.filename || 'documento.pdf',
        timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
      });

      if (isLiveWhatsApp && currentNode.data.mediaUrl) {
        const sendResult = await sendMetaWhatsAppMessage(
          ws,
          session.phoneNumber,
          'document',
          {
            mediaUrl: currentNode.data.mediaUrl,
            caption: parsedCaption,
            filename: currentNode.data.filename,
          },
          accountCreds
        );
        if (sendResult.logEntry) lastLog = sendResult.logEntry;
        if (!sendResult.success) {
          executionErrors.push(sendResult.error || 'Erro ao enviar documento.');
          break;
        }
      }
    } else if (currentNode.type === 'xpag_payment') {
      // Determine method (SPEI or OXXO)
      let method: 'SPEI' | 'OXXO' = 'SPEI';
      const rawMethodSetting = currentNode.data.xpagMethod || 'SPEI';
      if (rawMethodSetting === 'OXXO') {
        method = 'OXXO';
      } else if (rawMethodSetting === 'variable') {
        const varName = currentNode.data.xpagMethodVariable || 'metodo_pagamento';
        const val = (session.variables[varName] || '').toUpperCase();
        method = val.includes('OXXO') || val.includes('BOLETO') || val.includes('EFECTIVO') || val === '2'
          ? 'OXXO'
          : 'SPEI';
      }

      const rawAmount = replaceVariables(String(currentNode.data.xpagAmount || '499.00'), session.variables)
        .replace(/[^0-9.,]/g, '')
        .replace(',', '.');
      const parsedAmount = parseFloat(rawAmount) || 0;
      const description = replaceVariables(
        currentNode.data.xpagDescription || 'Pedido via WhatsApp',
        session.variables
      );
      const emailVar = currentNode.data.xpagEmailVariable || 'email';
      const webhookCb = publicBaseUrl
        ? `${publicBaseUrl}/api/xpag/webhook/${encodeURIComponent(ws.slug)}`
        : `/api/xpag/webhook/${encodeURIComponent(ws.slug)}`;

      const chargeResult = await createXpagCharge(
        ws.dir,
        ws.xpagConfig,
        {
          workspaceSlug: ws.slug,
          phoneNumber: session.phoneNumber,
          accountId: session.accountId,
          method,
          amount: parsedAmount,
          description,
          customerName: session.variables.nome || session.name,
          customerEmail: session.variables[emailVar],
          nodeId: currentNode.id,
          paidConfirmationMessage: currentNode.data.xpagPaidMessage,
          isSimulator: !isLiveWhatsApp,
        },
        webhookCb
      );

      // Keep in-memory payments synced
      ws.xpagPayments = loadXpagPayments(ws.dir);

      if (!chargeResult.success || !chargeResult.payment) {
        const errMsg = chargeResult.error || 'Erro ao gerar cobrança na Xpag Global.';
        executionErrors.push(errMsg);
        addApiLog(ws, {
          type: 'error',
          direction: 'outbound',
          endpoint: 'POST Xpag Global Charge',
          recipient: session.phoneNumber,
          messageType: `xpag_${method.toLowerCase()}`,
          success: false,
          metaErrorMessage: errMsg,
          responseBody: chargeResult.rawResponse,
          diagnosticTip: 'Verifique sua API Key, Base URL e endpoint na aba Xpag Global (MX).',
        });
        session.history.push({
          id: `msg_${Date.now()}_xerr`,
          sender: 'system',
          type: 'info',
          content: `Erro Xpag Global (${method}): ${errMsg}`,
          timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
        });
        break;
      }

      const p = chargeResult.payment;
      const expStr = formatExpirationDate(p.expiresAt);
      const amountStr = p.amount.toFixed(2);

      // Populate session variables for subsequent nodes
      session.variables.xpag_id = p.id;
      session.variables.xpag_metodo = p.method;
      session.variables.xpag_valor = amountStr;
      session.variables.xpag_clabe = p.clabe || '';
      session.variables.xpag_banco = p.bankName || '';
      session.variables.xpag_referencia = p.reference || '';
      session.variables.xpag_link_voucher = p.voucherUrl || p.barcodeUrl || '';
      session.variables.xpag_status = p.status;
      session.variables.xpag_expira_em = expStr;

      // Format WhatsApp message
      const defaultSpeiTpl =
        `🏦 *Datos para transferencia SPEI (México)*\n` +
        `${p.environment === 'sandbox' ? '⚠️ _Modo Sandbox / Simulación_\n' : ''}` +
        `\n💵 *Monto:* $${amountStr} MXN\n` +
        `🏛️ *Banco:* ${p.bankName || 'SPEI'}\n` +
        `🔢 *CLABE:* \`${p.clabe || p.reference}\`\n` +
        `🧾 *Referencia:* ${p.reference || p.externalRef}\n` +
        `⏰ *Vence:* ${expStr}\n\n` +
        `Realiza la transferencia desde tu app bancaria y te confirmaremos automáticamente.`;

      const defaultOxxoTpl =
        `🏪 *Boleta / Ficha de pago OXXO (México)*\n` +
        `${p.environment === 'sandbox' ? '⚠️ _Modo Sandbox / Simulación_\n' : ''}` +
        `\n💵 *Monto:* $${amountStr} MXN\n` +
        `🧾 *Referencia OXXO:* \`${p.reference}\`\n` +
        (p.voucherUrl ? `🔗 *Ficha/Voucher:* ${p.voucherUrl}\n` : '') +
        `⏰ *Vence:* ${expStr}\n\n` +
        `Presenta esta referencia en cualquier tienda OXXO para pagar en efectivo.`;

      const customTpl =
        p.method === 'SPEI' ? currentNode.data.xpagSpeiMessage : currentNode.data.xpagOxxoMessage;
      const paymentText = customTpl
        ? replaceVariables(customTpl, {
            ...session.variables,
            clabe: p.clabe || '',
            banco: p.bankName || 'SPEI',
            referencia: p.reference || '',
            valor: amountStr,
            link_voucher: p.voucherUrl || p.barcodeUrl || '',
            expira_em: expStr,
          })
        : p.method === 'SPEI'
        ? defaultSpeiTpl
        : defaultOxxoTpl;

      addApiLog(ws, {
        type: 'outgoing_message',
        direction: 'outbound',
        endpoint: `Xpag Global (${p.environment}) ${p.method}`,
        recipient: session.phoneNumber,
        messageType: `xpag_${p.method.toLowerCase()}`,
        httpStatus: 200,
        success: true,
        requestPayload: { amount: p.amount, currency: p.currency, method: p.method, description },
        responseBody: p,
      });

      session.history.push({
        id: `msg_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
        sender: 'bot',
        type: 'text',
        content: paymentText,
        timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
      });

      if (isLiveWhatsApp) {
        const sendResult = await sendMetaWhatsAppMessage(
          ws,
          session.phoneNumber,
          'text',
          { text: paymentText },
          accountCreds
        );
        if (sendResult.logEntry) lastLog = sendResult.logEntry;
        if (!sendResult.success) {
          executionErrors.push(sendResult.error || 'Erro ao enviar dados de pagamento no WhatsApp.');
          break;
        }
      }
    } else if (currentNode.type === 'condition') {
      const varName = currentNode.data.conditionVariable || 'resposta';
      const op = currentNode.data.conditionOperator || 'contains';
      const expected = currentNode.data.conditionValue || '';
      const actual = session.variables[varName] || '';
      selectedSourceHandle = evaluateCondition(actual, op, expected) ? 'true' : 'false';
    } else if (currentNode.type === 'wait_reply') {
      session.waitingForInput = true;
      session.waitingVariableName = currentNode.data.variableName || 'user_reply';
        if (currentNode.data.waitReplyTimeoutEnabled) {
          scheduleDurableWait(session, currentNode, 'reply_timeout', isLiveWhatsApp);
        }
      session.updatedAt = new Date().toISOString();
      persistSession(ws, session);
      return { executionErrors, lastLog };
    } else if (currentNode.type === 'delay') {
        scheduleDurableWait(session, currentNode, 'delay', isLiveWhatsApp);
        persistSession(ws, session);
        return { executionErrors, lastLog };
    }

    const outgoingEdge = selectedSourceHandle
      ? edges.find((e: any) => e.source === currentNode.id && e.sourceHandle === selectedSourceHandle) ||
        edges.find((e: any) => e.source === currentNode.id)
      : edges.find((e: any) => e.source === currentNode.id);

    if (outgoingEdge) {
      if (scheduleNextNodeDelay(session, currentNode, outgoingEdge.target, isLiveWhatsApp)) {
        persistSession(ws, session);
        return { executionErrors, lastLog };
      }
      session.currentNodeId = outgoingEdge.target;
    } else {
      session.currentNodeId = null;
      session.waitingForInput = false;
      session.flowCompleted = true;
      break;
    }
  }

  session.updatedAt = new Date().toISOString();
  persistSession(ws, session);
  return { executionErrors, lastLog };
}

// Only one runner may mutate a contact at a time. WhatsApp can deliver a
// second webhook while the first one is still waiting on UazAPI; without this
// guard that second message can restart the funnel from its trigger.
async function runFlowStep(
  ws: WorkspaceState,
  session: SessionData,
  isLiveWhatsApp: boolean = false,
  publicBaseUrl: string = ''
): Promise<{ executionErrors: string[]; lastLog?: ApiLogEntry }> {
  const result = await flowExecutionCoordinator.tryRunExclusive(
    flowExecutionKey(ws, session),
    () => executeFlowSteps(ws, session, isLiveWhatsApp, publicBaseUrl)
  );
  return result.executed && result.value ? result.value : { executionErrors: [] };
}

function checkStartTriggerMatch(activeFlow: any, userMessageText: string): boolean {
  const startNode = activeFlow?.nodes?.find((n: any) => n.type === 'start');
  const triggerType = startNode?.data?.triggerType || activeFlow?.triggerType || 'all';
  const keywords: string[] = startNode?.data?.triggerKeywords || activeFlow?.triggerKeywords || [];

  if (triggerType === 'all') return true;
  if (!keywords || keywords.length === 0) return true;

  const normalized = userMessageText.trim().toLowerCase();
  if (triggerType === 'exact') {
    return keywords.some((k) => k.trim().toLowerCase() === normalized);
  }
  if (triggerType === 'contains') {
    return keywords.some((k) => normalized.includes(k.trim().toLowerCase()));
  }
  return true;
}

async function handleIncomingUserMessage(
  ws: WorkspaceState,
  session: SessionData,
  userMessageText: string,
  isLiveWhatsApp: boolean = false,
  publicBaseUrl: string = ''
): Promise<{ executionErrors: string[]; lastLog?: ApiLogEntry }> {
  const now = new Date();
  session.lastCustomerMessageAt = now.toISOString();

  if (session.referral?.isFromAd) {
    session.windowType = '72h_ads';
    const expires = session.windowExpiresAt ? new Date(session.windowExpiresAt).getTime() : 0;
    if (expires < now.getTime()) {
      session.windowExpiresAt = new Date(now.getTime() + 24 * 60 * 60 * 1000).toISOString();
      session.windowType = '24h_standard';
    }
  } else {
    session.windowType = '24h_standard';
    session.windowExpiresAt = new Date(now.getTime() + 24 * 60 * 60 * 1000).toISOString();
  }
  session.isWindowOpen = true;

  session.history.push({
    id: `msg_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
    sender: 'user',
    type: 'text',
    content: userMessageText,
    timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
  });

  if (session.botPaused) {
    session.updatedAt = new Date().toISOString();
    persistSession(ws, session);
    return { executionErrors: [] };
  }

  if (flowExecutionCoordinator.isActive(flowExecutionKey(ws, session))) {
    // The message is already in history, but it must not mutate the current
    // node or restart the trigger while another runner is sending the funnel.
    session.updatedAt = new Date().toISOString();
    persistSession(ws, session);
    return { executionErrors: [] };
  }

  // A message received while a durable delay is active must not restart the
  // funnel or skip the scheduled block. It is still recorded in the history.
  if (session.waitingKind === 'delay' || session.waitingKind === 'node_delay') {
    session.updatedAt = new Date().toISOString();
    persistSession(ws, session);
    return { executionErrors: [] };
  }

  const { flow: activeFlow } = getActiveFlowForSession(ws, session);
  const nodes = activeFlow?.nodes || [];
  const edges = activeFlow?.edges || [];

  if (session.waitingForInput && session.currentNodeId) {
    const currentNode = nodes.find((n: any) => n.id === session.currentNodeId);
    if (currentNode && currentNode.type === 'wait_reply') {
      const varName = session.waitingVariableName || currentNode.data.variableName || 'user_reply';
      session.variables[varName] = userMessageText;
      session.waitingForInput = false;
      session.waitingVariableName = undefined;
      clearDurableWait(session);

      const outgoingEdge = edges.find((e: any) => e.source === currentNode.id && e.sourceHandle === 'answered') ||
        edges.find((e: any) => e.source === currentNode.id && !e.sourceHandle);
      if (outgoingEdge) {
        if (scheduleNextNodeDelay(session, currentNode, outgoingEdge.target, isLiveWhatsApp)) {
          persistSession(ws, session);
          return { executionErrors: [] };
        }
        session.currentNodeId = outgoingEdge.target;
        return await runFlowStep(ws, session, isLiveWhatsApp, publicBaseUrl);
      } else {
        session.currentNodeId = null;
        session.flowCompleted = true;
        persistSession(ws, session);
        return { executionErrors: [] };
      }
    }
  }

  const triggerMatches = checkStartTriggerMatch(activeFlow, userMessageText);
  if (!triggerMatches) {
    const startNode = activeFlow?.nodes?.find((n: any) => n.type === 'start');
    const triggerType = startNode?.data?.triggerType || activeFlow?.triggerType || 'all';
    const keywords: string[] = startNode?.data?.triggerKeywords || activeFlow?.triggerKeywords || [];

    session.history.push({
      id: `sys_${Date.now()}`,
      sender: 'system',
      type: 'info',
      content: `O funil não foi disparado porque o gatilho está configurado para: ${
        triggerType === 'exact' ? 'mensagem exata' : 'palavras-chave'
      } (${keywords.map((k) => `"${k}"`).join(', ')}).`,
      timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
    });
    session.updatedAt = new Date().toISOString();
    persistSession(ws, session);
    return { executionErrors: [] };
  }

  session.currentNodeId = null;
  session.waitingForInput = false;
  session.flowCompleted = false;
  return await runFlowStep(ws, session, isLiveWhatsApp, publicBaseUrl);
}

const durableWaitResumeLocks = new Set<string>();

async function resumeDurableWait(ws: WorkspaceState, session: SessionData): Promise<void> {
  if (!session.waitingUntil || !session.waitingKind || !session.waitingNodeId) return;
  if (new Date(session.waitingUntil).getTime() > Date.now()) return;

  const lockKey = `${ws.slug}:${session.accountId || 'default'}:${session.phoneNumber}`;
  if (durableWaitResumeLocks.has(lockKey)) return;
  durableWaitResumeLocks.add(lockKey);
  try {
    const { flow: activeFlow } = getActiveFlowForSession(ws, session);
    const waitNodeId = session.waitingNodeId;
    const waitKind = session.waitingKind;
    const isLiveWhatsApp = session.waitingIsLiveWhatsApp ?? true;
    let nextNodeId = session.waitingNextNodeId;
    if (waitKind !== 'node_delay') {
      const sourceHandle = waitKind === 'reply_timeout' ? 'timeout' : 'completed';
      const edge = (activeFlow?.edges || []).find(
        (item: any) => item.source === waitNodeId && item.sourceHandle === sourceHandle
      ) || (waitKind === 'delay'
        ? (activeFlow?.edges || []).find((item: any) => item.source === waitNodeId && !item.sourceHandle)
        : undefined);
      nextNodeId = edge?.target;
    }

    if (waitKind === 'reply_timeout') {
      session.waitingForInput = false;
      session.waitingVariableName = undefined;
      session.history.push({
        id: `timeout_${Date.now()}`,
        sender: 'system',
        type: 'info',
        content: 'O prazo para resposta terminou; continuando pela saída Tempo esgotado.',
        timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
      });
    }
    clearDurableWait(session);
    session.currentNodeId = nextNodeId || null;
    session.flowCompleted = !nextNodeId;
    session.updatedAt = new Date().toISOString();
    persistSession(ws, session);
    if (nextNodeId) {
      await runFlowStep(ws, session, isLiveWhatsApp, process.env.PUBLIC_BASE_URL || '');
    }
  } catch (error) {
    console.error(`[Flow:${ws.slug}] Error resuming durable wait:`, error);
  } finally {
    durableWaitResumeLocks.delete(lockKey);
  }
}

function startDurableWaitScheduler() {
  const tick = async () => {
    for (const slug of workspaceManager.getAllKnownSlugs()) {
      const ws = workspaceManager.getWorkspace(slug);
      for (const session of ws.sessions.values()) {
        if (session.waitingUntil && session.waitingKind) {
          await resumeDurableWait(ws, session);
        }
      }
    }
  };
  const timer = setInterval(() => { void tick(); }, 5000);
  timer.unref?.();
  void tick();
}

async function processMetaWebhookPayload(
  body: any,
  forcedWorkspaceSlug: string | null,
  publicBaseUrl: string
) {
  if (body?.object !== 'whatsapp_business_account') return;

  for (const entry of body.entry || []) {
    for (const change of entry.changes || []) {
      const value = change.value;
      if (!value || !value.messages || value.messages.length === 0) continue;

      const msg = value.messages[0];
      const from = msg.from;
      const contactInfo = value.contacts?.[0];
      const contactName = contactInfo?.profile?.name;
      const destPhoneNumberId = value.metadata?.phone_number_id;

      // Smart multi-workspace routing!
      let ws: WorkspaceState;
      let matchedAccount: WhatsAppAccount | undefined;

      if (forcedWorkspaceSlug) {
        ws = workspaceManager.getWorkspace(forcedWorkspaceSlug);
        matchedAccount =
          ws.whatsappAccounts.find((a) => a.phoneNumberId === destPhoneNumberId) ||
          ws.whatsappAccounts.find((a) => a.isDefault) ||
          ws.whatsappAccounts[0];
      } else {
        const routed = workspaceManager.findWorkspaceByPhoneNumberId(destPhoneNumberId);
        if (routed) {
          ws = routed.workspace;
          matchedAccount = routed.account;
        } else {
          ws = workspaceManager.getWorkspace('default');
          matchedAccount =
            ws.whatsappAccounts.find((a) => a.phoneNumberId === destPhoneNumberId) ||
            ws.whatsappAccounts.find((a) => a.isDefault) ||
            ws.whatsappAccounts[0];
        }
      }

      addApiLog(ws, {
        type: 'incoming_webhook',
        direction: 'inbound',
        endpoint: forcedWorkspaceSlug
          ? `POST /api/webhook/${ws.slug}`
          : `POST /api/webhook (roteado -> ${ws.slug})`,
        sender: from,
        success: true,
        requestPayload: body,
      });

      const session = getOrCreateSession(ws, from, matchedAccount?.id);
      if (matchedAccount) {
        session.accountId = matchedAccount.id;
        session.accountPhoneNumberId = matchedAccount.phoneNumberId;
      }
      if (contactName && !session.name) {
        session.name = contactName;
      }

      const referral = msg.referral;
      if (referral) {
        const isAd = referral.source_type === 'ad';
        session.referral = {
          isFromAd: isAd,
          sourceType: referral.source_type,
          sourceId: referral.source_id,
          sourceUrl: referral.source_url,
          headline: referral.headline,
          body: referral.body,
          mediaType: referral.media_type,
          imageUrl: referral.image_url,
          receivedAt: new Date().toISOString(),
        };
        if (isAd) {
          session.windowType = '72h_ads';
          session.windowExpiresAt = new Date(Date.now() + 72 * 60 * 60 * 1000).toISOString();
        }
      }

      const activeAccessToken = matchedAccount?.accessToken || ws.metaConfig.accessToken;
      let textContent = '';

      if (msg.type === 'text') {
        textContent = msg.text.body;
        await handleIncomingUserMessage(ws, session, textContent, true, publicBaseUrl);
      } else if (msg.type === 'image') {
        textContent = msg.image?.caption || '[Foto Recebida]';
        let mediaUrl = '';
        if (msg.image?.id && activeAccessToken) {
          const saved = await r2StorageService.downloadAndSaveMetaMedia(
            msg.image.id,
            activeAccessToken,
            'foto.jpg',
            ws.slug
          );
          if (saved) mediaUrl = saved.url;
        }
        session.history.push({
          id: msg.id || `msg_${Date.now()}`,
          sender: 'user',
          type: 'image',
          content: textContent,
          mediaUrl: mediaUrl || undefined,
          caption: msg.image?.caption,
          timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
        });
        if (!session.botPaused) {
          await handleIncomingUserMessage(ws, session, textContent, true, publicBaseUrl);
        } else {
          persistSession(ws, session);
        }
      } else if (msg.type === 'audio' || msg.type === 'voice') {
        textContent = '[Áudio de Voz Recebido]';
        const mediaId = msg.audio?.id || msg.voice?.id;
        let mediaUrl = '';
        if (mediaId && activeAccessToken) {
          const saved = await r2StorageService.downloadAndSaveMetaMedia(
            mediaId,
            activeAccessToken,
            'audio.ogg',
            ws.slug
          );
          if (saved) mediaUrl = saved.url;
        }
        session.history.push({
          id: msg.id || `msg_${Date.now()}`,
          sender: 'user',
          type: 'audio',
          content: textContent,
          mediaUrl: mediaUrl || undefined,
          timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
        });
        if (!session.botPaused) {
          await handleIncomingUserMessage(ws, session, textContent, true, publicBaseUrl);
        } else {
          persistSession(ws, session);
        }
      } else if (msg.type === 'document') {
        textContent = msg.document?.caption || msg.document?.filename || '[Documento Recebido]';
        let mediaUrl = '';
        if (msg.document?.id && activeAccessToken) {
          const saved = await r2StorageService.downloadAndSaveMetaMedia(
            msg.document.id,
            activeAccessToken,
            msg.document?.filename || 'documento.pdf',
            ws.slug
          );
          if (saved) mediaUrl = saved.url;
        }
        session.history.push({
          id: msg.id || `msg_${Date.now()}`,
          sender: 'user',
          type: 'document',
          content: textContent,
          mediaUrl: mediaUrl || undefined,
          filename: msg.document?.filename,
          caption: msg.document?.caption,
          timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
        });
        if (!session.botPaused) {
          await handleIncomingUserMessage(ws, session, textContent, true, publicBaseUrl);
        } else {
          persistSession(ws, session);
        }
      } else if (msg.type === 'video') {
        textContent = msg.video?.caption || '[Vídeo Recebido]';
        let mediaUrl = '';
        if (msg.video?.id && activeAccessToken) {
          const saved = await r2StorageService.downloadAndSaveMetaMedia(
            msg.video.id,
            activeAccessToken,
            'video.mp4',
            ws.slug
          );
          if (saved) mediaUrl = saved.url;
        }
        session.history.push({
          id: msg.id || `msg_${Date.now()}`,
          sender: 'user',
          type: 'video',
          content: textContent,
          mediaUrl: mediaUrl || undefined,
          caption: msg.video?.caption,
          timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
        });
        if (!session.botPaused) {
          await handleIncomingUserMessage(ws, session, textContent, true, publicBaseUrl);
        } else {
          persistSession(ws, session);
        }
      } else if (msg.type === 'interactive') {
        textContent =
          msg.interactive?.button_reply?.title || msg.interactive?.list_reply?.title || '';
        await handleIncomingUserMessage(ws, session, textContent, true, publicBaseUrl);
      } else {
        textContent = `[Mensagem tipo ${msg.type}]`;
        await handleIncomingUserMessage(ws, session, textContent, true, publicBaseUrl);
      }
    }
  }
}

async function markPaymentPaidAndNotify(
  ws: WorkspaceState,
  paymentIndex: number,
  sourceLabel: string
) {
  const payment = ws.xpagPayments[paymentIndex];
  if (!payment) return null;

  payment.status = 'paid';
  payment.paidAt = new Date().toISOString();
  payment.updatedAt = new Date().toISOString();
  ws.saveXpagPaymentsFile();

  // Update lead session variables & send WhatsApp confirmation
  const session = ws.sessions.get(payment.phoneNumber);
  const confirmTpl =
    payment.paidConfirmationMessage ||
    ws.xpagConfig.paidConfirmationMessage ||
    '✅ *¡Pago confirmado!* Recibimos tu pago por *{{valor}} MXN* (Ref: {{referencia}}).';
  const confirmText = replaceVariables(confirmTpl, {
    ...(session?.variables || {}),
    valor: payment.amount.toFixed(2),
    referencia: payment.reference || payment.externalRef,
    clabe: payment.clabe || '',
    metodo: payment.method,
  });

  if (session) {
    session.variables.xpag_status = 'paid';
    session.history.push({
      id: `xpaid_${Date.now()}`,
      sender: 'bot',
      type: 'text',
      content: confirmText,
      timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
    });
    session.updatedAt = new Date().toISOString();
    persistSession(ws, session);
  }

  addApiLog(ws, {
    type: 'incoming_webhook',
    direction: 'inbound',
    endpoint: sourceLabel,
    recipient: payment.phoneNumber,
    messageType: `xpag_paid_${payment.method.toLowerCase()}`,
    success: true,
    responseBody: { paymentId: payment.id, status: 'paid', amount: payment.amount, method: payment.method },
  });

  // Notify live WhatsApp customer if enabled & not simulator
  if (
    ws.xpagConfig.autoNotifyWhatsapp &&
    payment.phoneNumber &&
    payment.phoneNumber !== 'simulator_user' &&
    (ws.metaConfig.accessToken || ws.whatsappAccounts.some((item) => item.uazapiToken))
  ) {
    const acc = ws.whatsappAccounts.find((a) => a.id === payment.accountId);
    await sendMetaWhatsAppMessage(
      ws,
      payment.phoneNumber,
      'text',
      { text: confirmText },
      acc ? { id: acc.id, name: acc.name, phoneNumberId: acc.phoneNumberId, accessToken: acc.accessToken, uazapiToken: acc.uazapiToken } : undefined
    );
  }

  return payment;
}

async function startServer() {
  const app = express();
  const PORT = Number(process.env.PORT) || 3000;

  app.use(express.json({
    limit: '25mb',
    verify: (req, _res, buffer) => {
      (req as any).rawBody = Buffer.from(buffer);
    },
  }));
  app.use(express.urlencoded({ extended: true, limit: '25mb' }));
  app.use('/uploads', express.static(UPLOADS_DIR));

  // Auto-connect default workspace to MongoDB Atlas if configured
  const defaultWs = workspaceManager.getWorkspace('default');
  await mongoService.autoConnect(
    {
      config: defaultWs.metaConfig,
      flow: defaultWs.currentFlow,
      sessions: Array.from(defaultWs.sessions.values()),
      logs: defaultWs.apiLogs,
    },
    'default'
  );

  // Sync default workspace data from MongoDB if connected
  if (mongoService.isConnected('default')) {
    try {
      const doc = await mongoService.getWhatsAppDocument('default');
      if (doc) {
        if (doc.flow?.nodes?.length > 0) defaultWs.currentFlow = doc.flow as any;
        if (doc.config?.phoneNumberId) {
          defaultWs.metaConfig = { ...defaultWs.metaConfig, ...doc.config };
        }
        if (doc.sessions?.length > 0) {
          for (const s of doc.sessions) defaultWs.sessions.set(s.phoneNumber, s as any);
        }
        if (doc.logs?.length > 0) defaultWs.apiLogs = doc.logs as any;
        if (doc.r2Config?.accountId) {
          r2StorageService.updateConfig(doc.r2Config as any, 'default');
        }
      }
    } catch (err) {
      console.error('[MongoDB:default] Error syncing initial data:', err);
    }
  }

  // Attach active workspace to all /api/* requests (except webhooks handled explicitly)
  app.use('/api', (req: Request, _res: Response, next: NextFunction) => {
    (req as WorkspaceRequest).workspace = getWorkspaceFromReq(req);
    next();
  });

  // =============================================
  // WORKSPACES / MULTI-URL ISOLATED DATABASES
  // =============================================
  app.get('/api/workspace/current', (req: Request, res: Response) => {
    const ws = (req as WorkspaceRequest).workspace;
    const base = getRequestBaseUrl(req);
    const entry = workspaceManager.getRegistryEntry(ws.slug);
    const urlPath = ws.slug === 'default' ? '/' : `/w/${ws.slug}`;
    res.json({
      slug: ws.slug,
      name: entry?.name || (ws.slug === 'default' ? 'Principal' : ws.slug),
      description: entry?.description || '',
      isDefault: ws.slug === 'default',
      isPrivate: Boolean(entry?.isPrivate),
      url: `${base}${urlPath}`,
      path: urlPath,
      webhookUrl: `${base}/api/webhook`,
      dedicatedWebhookUrl: `${base}/api/webhook/${ws.slug}`,
      xpagWebhookUrl: `${base}/api/xpag/webhook/${ws.slug}`,
      accountsCount: ws.whatsappAccounts.length,
      hasConnectedNumber: ws.whatsappAccounts.some((a) => Boolean(a.phoneNumberId)),
      createdAt: entry?.createdAt || new Date().toISOString(),
    });
  });

  app.get('/api/workspaces', (req: Request, res: Response) => {
    const ws = (req as WorkspaceRequest).workspace;
    const base = getRequestBaseUrl(req);
    const entry = workspaceManager.getRegistryEntry(ws.slug);
    const urlPath = ws.slug === 'default' ? '/' : `/w/${ws.slug}`;

    // Never expose or enumerate other isolated URLs from any endpoint
    res.json([
      {
        slug: ws.slug,
        name: entry?.name || (ws.slug === 'default' ? 'Principal' : ws.slug),
        description: entry?.description || '',
        isDefault: ws.slug === 'default',
        isPrivate: Boolean(entry?.isPrivate),
        url: `${base}${urlPath}`,
        webhookUrl: ws.slug === 'default' ? `${base}/api/webhook` : `${base}/api/webhook/${ws.slug}`,
        xpagWebhookUrl: `${base}/api/xpag/webhook/${ws.slug}`,
        createdAt: entry?.createdAt || new Date().toISOString(),
      },
    ]);
  });

  app.post('/api/workspaces', (req: Request, res: Response) => {
    const { slug, name, description, isPrivate } = req.body || {};
    const cleanSlug = String(slug || '').trim().toLowerCase();

    if (!isValidCustomSlug(cleanSlug)) {
      return res.status(400).json({
        success: false,
        error:
          'URL inválida. Use de 2 a 40 caracteres apenas com letras minúsculas, números, "-" ou "_" (ex: joao, vendas-mx, amigo1).',
      });
    }

    const existing = workspaceManager.getRegistryEntry(cleanSlug);
    if (existing) {
      return res.status(409).json({
        success: false,
        error: `A URL /w/${cleanSlug} já existe. Escolha outro nome para manter bancos de dados separados.`,
      });
    }

    const created = workspaceManager.registerWorkspace({
      slug: cleanSlug,
      name: name || cleanSlug,
      description: description || '',
      isPrivate: isPrivate !== undefined ? Boolean(isPrivate) : true,
    });

    const base = getRequestBaseUrl(req);
    res.json({
      success: true,
      message: `Ambiente isolado criado em /w/${created.slug} com banco de dados próprio!`,
      workspace: {
        ...created,
        url: `${base}/w/${created.slug}`,
        webhookUrl: `${base}/api/webhook/${created.slug}`,
        xpagWebhookUrl: `${base}/api/xpag/webhook/${created.slug}`,
      },
    });
  });

  // =============================================
  // CLOUDFLARE R2 (Per Workspace)
  // =============================================
  app.get('/api/r2/config', (req: Request, res: Response) => {
    const ws = (req as WorkspaceRequest).workspace;
    res.json(r2StorageService.getConfig(ws.slug));
  });

  app.post('/api/r2/config', async (req: Request, res: Response) => {
    const ws = (req as WorkspaceRequest).workspace;
    try {
      r2StorageService.updateConfig(req.body, ws.slug);
      if (mongoService.isConnected(ws.slug)) {
        await mongoService.saveR2Config(r2StorageService.getRawConfig(ws.slug), ws.slug);
      }
      res.json({
        success: true,
        message: 'Configurações do Cloudflare R2 salvas com sucesso!',
        config: r2StorageService.getConfig(ws.slug),
      });
    } catch (err: any) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  app.post('/api/r2/test', async (req: Request, res: Response) => {
    const ws = (req as WorkspaceRequest).workspace;
    const result = await r2StorageService.testConnection(ws.slug);
    res.json(result);
  });

  app.post('/api/upload', async (req: Request, res: Response) => {
    const ws = (req as WorkspaceRequest).workspace;
    try {
      const { filename, fileData, mimeType } = req.body;
      if (!fileData) {
        return res.status(400).json({ success: false, error: 'Arquivo não informado.' });
      }
      const base64Content = fileData.includes(';base64,') ? fileData.split(';base64,')[1] : fileData;
      const buffer = Buffer.from(base64Content, 'base64');
      const uploadResult = await r2StorageService.uploadFile(
        buffer,
        filename || 'upload.png',
        mimeType || 'application/octet-stream',
        ws.slug
      );
      res.json({ success: true, ...uploadResult });
    } catch (err: any) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // =============================================
  // MONGODB ATLAS (Per Workspace)
  // =============================================
  app.get('/api/mongodb/status', async (req: Request, res: Response) => {
    const ws = (req as WorkspaceRequest).workspace;
    res.json(await mongoService.getStatus(ws.slug));
  });

  app.post('/api/mongodb/connect', async (req: Request, res: Response) => {
    const ws = (req as WorkspaceRequest).workspace;
    const { uri } = req.body;
    const result = await mongoService.connect(uri, ws.slug);
    if (result.success) {
      await mongoService.ensureDefaultWhatsAppDocument(
        {
          config: ws.metaConfig,
          flow: ws.currentFlow,
          sessions: Array.from(ws.sessions.values()),
          logs: ws.apiLogs,
        },
        ws.slug
      );
    }
    res.json(result);
  });

  app.post('/api/mongodb/disconnect', async (req: Request, res: Response) => {
    const ws = (req as WorkspaceRequest).workspace;
    res.json(await mongoService.disconnect(ws.slug));
  });

  app.post('/api/mongodb/sync', async (req: Request, res: Response) => {
    const ws = (req as WorkspaceRequest).workspace;
    if (!mongoService.isConnected(ws.slug)) {
      return res.status(400).json({
        success: false,
        message: 'MongoDB Atlas não está conectado.',
      });
    }
    try {
      await mongoService.saveFlow(ws.currentFlow, ws.slug);
      await mongoService.saveMetaConfig(ws.metaConfig, ws.slug);
      await mongoService.saveR2Config(r2StorageService.getRawConfig(ws.slug), ws.slug);
      for (const s of ws.sessions.values()) {
        await mongoService.saveSession(s, ws.slug);
      }
      res.json({
        success: true,
        message: 'Dados sincronizados com o MongoDB Atlas!',
        status: await mongoService.getStatus(ws.slug),
      });
    } catch (err: any) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // =============================================
  // META CLOUD API CONFIG & REAL SYNC (Per Workspace)
  // =============================================
  app.get('/api/config', (req: Request, res: Response) => {
    const ws = (req as WorkspaceRequest).workspace;
    res.json({
      ...ws.metaConfig,
      accessToken: '',
      hasAccessToken: Boolean(ws.metaConfig.accessToken),
      maskedToken: ws.metaConfig.accessToken
        ? `${ws.metaConfig.accessToken.substring(0, 6)}...${ws.metaConfig.accessToken.slice(-4)}`
        : '',
    });
  });

  app.post('/api/config', async (req: Request, res: Response) => {
    const ws = (req as WorkspaceRequest).workspace;
    const { phoneNumberId, accessToken, wabaId, verifyToken, testPhoneNumber } = req.body;

    ws.metaConfig = {
      ...ws.metaConfig,
      phoneNumberId: phoneNumberId !== undefined ? String(phoneNumberId).trim() : ws.metaConfig.phoneNumberId,
      accessToken:
        accessToken && String(accessToken).trim() ? String(accessToken).trim() : ws.metaConfig.accessToken,
      wabaId: wabaId !== undefined ? String(wabaId).trim() : ws.metaConfig.wabaId,
      verifyToken: verifyToken !== undefined ? String(verifyToken).trim() : ws.metaConfig.verifyToken,
      testPhoneNumber:
        testPhoneNumber !== undefined ? String(testPhoneNumber).trim() : ws.metaConfig.testPhoneNumber,
    };

    let syncedAccount: WhatsAppAccount | null = null;
    let syncWarning: string | undefined;

    // Auto-fetch the REAL phone number from Meta Graph API if credentials are present!
    if (ws.metaConfig.phoneNumberId && ws.metaConfig.accessToken) {
      try {
        const metaRes = await fetchMetaPhoneDetails(ws.metaConfig.phoneNumberId, ws.metaConfig.accessToken);
        if (metaRes.ok && metaRes.data?.id) {
          ws.metaConfig.displayPhoneNumber = metaRes.data.display_phone_number || '';
          ws.metaConfig.verifiedName = metaRes.data.verified_name || '';
          ws.metaConfig.qualityRating = metaRes.data.quality_rating || '';
          ws.metaConfig.lastSyncedAt = new Date().toISOString();

          syncedAccount = workspaceManager.upsertMetaSyncedAccount(ws, {
            phoneNumberId: ws.metaConfig.phoneNumberId,
            wabaId: ws.metaConfig.wabaId,
            displayPhoneNumber: ws.metaConfig.displayPhoneNumber,
            verifiedName: ws.metaConfig.verifiedName,
            qualityRating: ws.metaConfig.qualityRating,
          });
        } else {
          // Even if sync failed (e.g. expired token), keep the exact Phone Number ID without fake phone number!
          syncedAccount = workspaceManager.upsertMetaSyncedAccount(ws, {
            phoneNumberId: ws.metaConfig.phoneNumberId,
            wabaId: ws.metaConfig.wabaId,
          });
          syncWarning = metaRes.data?.error?.message || 'Não foi possível buscar o número exibido na Meta agora.';
        }
      } catch (err: any) {
        syncWarning = err.message;
      }
    } else if (ws.metaConfig.phoneNumberId) {
      syncedAccount = workspaceManager.upsertMetaSyncedAccount(ws, {
        phoneNumberId: ws.metaConfig.phoneNumberId,
        wabaId: ws.metaConfig.wabaId,
      });
    }

    try {
      ws.saveMetaConfig();
      if (mongoService.isConnected(ws.slug)) {
        await mongoService.saveMetaConfig(ws.metaConfig, ws.slug);
      }
      res.json({
        success: true,
        message: syncedAccount?.phoneNumber
          ? `Configurações salvas e número real sincronizado da Meta: ${syncedAccount.phoneNumber}`
          : 'Configurações salvas com sucesso!',
        syncWarning,
        syncedAccount,
      });
    } catch (err: any) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  app.post('/api/config/test', async (req: Request, res: Response) => {
    const ws = (req as WorkspaceRequest).workspace;
    const { phoneNumberId, accessToken } = req.body;
    const pId = String(phoneNumberId || ws.metaConfig.phoneNumberId || '').trim();
    const token = String(accessToken || ws.metaConfig.accessToken || '').trim();

    if (!pId || !token) {
      addApiLog(ws, {
        type: 'error',
        direction: 'outbound',
        endpoint: 'GET /v21.0/{phoneNumberId}',
        success: false,
        metaErrorMessage: 'Parâmetros ausentes para teste de conexão.',
        diagnosticTip: 'Informe o Phone Number ID e o Access Token antes de testar.',
      });
      return res.status(400).json({
        success: false,
        error: 'É necessário informar Phone Number ID e Access Token.',
      });
    }

    try {
      const metaRes = await fetchMetaPhoneDetails(pId, token);
      if (!metaRes.ok) {
        const diag = analyzeMetaError(metaRes.status, metaRes.data);
        const log = addApiLog(ws, {
          type: 'connection_test',
          direction: 'outbound',
          endpoint: `GET /v21.0/${pId}`,
          httpStatus: metaRes.status,
          success: false,
          responseBody: metaRes.data,
          metaErrorCode: diag.code,
          metaErrorSubcode: diag.subcode,
          metaErrorMessage: diag.message,
          metaErrorType: diag.type,
          metaFbTraceId: diag.fbtrace_id,
          diagnosticTip: diag.tip,
        });
        return res.status(metaRes.status).json({
          success: false,
          error: `Meta API Erro (${metaRes.status} - Código ${diag.code || 'N/A'}): ${diag.message}`,
          diagnosticTip: diag.tip,
          rawError: metaRes.data,
          logEntry: log,
        });
      }

      const data = metaRes.data;
      // Save real Meta info into this workspace config and primary account
      ws.metaConfig.phoneNumberId = pId;
      ws.metaConfig.accessToken = token;
      ws.metaConfig.displayPhoneNumber = data.display_phone_number || '';
      ws.metaConfig.verifiedName = data.verified_name || '';
      ws.metaConfig.qualityRating = data.quality_rating || '';
      ws.metaConfig.lastSyncedAt = new Date().toISOString();
      ws.saveMetaConfig();

      const syncedAccount = workspaceManager.upsertMetaSyncedAccount(ws, {
        phoneNumberId: pId,
        wabaId: ws.metaConfig.wabaId,
        displayPhoneNumber: data.display_phone_number,
        verifiedName: data.verified_name,
        qualityRating: data.quality_rating,
      });

      const log = addApiLog(ws, {
        type: 'connection_test',
        direction: 'outbound',
        endpoint: `GET /v21.0/${pId}`,
        httpStatus: metaRes.status,
        success: true,
        responseBody: data,
      });

      return res.json({
        success: true,
        message: 'Conexão validada! Número real sincronizado diretamente da Meta API.',
        data: {
          verifiedName: data.verified_name || data.display_phone_number,
          displayPhoneNumber: data.display_phone_number,
          qualityRating: data.quality_rating,
          id: data.id,
        },
        syncedAccount,
        logEntry: log,
      });
    } catch (err: any) {
      const log = addApiLog(ws, {
        type: 'error',
        direction: 'outbound',
        endpoint: `GET /v21.0/${pId}`,
        success: false,
        metaErrorMessage: err.message,
        diagnosticTip: 'Falha de rede ao conectar com graph.facebook.com.',
      });
      return res.status(500).json({ success: false, error: err.message, logEntry: log });
    }
  });

  // =============================================
  // LOGS (Per Workspace)
  // =============================================
  app.get('/api/logs', (req: Request, res: Response) => {
    const ws = (req as WorkspaceRequest).workspace;
    const filter = req.query.filter as string;
    let filtered = ws.apiLogs;
    if (filter === 'errors') filtered = ws.apiLogs.filter((l) => !l.success);
    else if (filter === 'outbound') filtered = ws.apiLogs.filter((l) => l.direction === 'outbound');
    else if (filter === 'inbound') filtered = ws.apiLogs.filter((l) => l.direction === 'inbound');

    res.json({
      logs: filtered,
      total: ws.apiLogs.length,
      errorsCount: ws.apiLogs.filter((l) => !l.success).length,
    });
  });

  app.delete('/api/logs', async (req: Request, res: Response) => {
    const ws = (req as WorkspaceRequest).workspace;
    ws.apiLogs = [];
    ws.saveLogs();
    if (mongoService.isConnected(ws.slug)) {
      await mongoService.clearLogs(ws.slug);
    }
    res.json({ success: true, message: 'Logs limpos com sucesso.' });
  });

  // =============================================
  // WHATSAPP ACCOUNTS (Per Workspace, NO MOCKS)
  // =============================================
  app.get('/api/accounts', (req: Request, res: Response) => {
    const ws = (req as WorkspaceRequest).workspace;
    // Never expose provider credentials to the browser.
    const safe = ws.whatsappAccounts.map((a) => ({
      ...a,
      accessToken: '',
      uazapiToken: undefined,
      hasAccessToken: Boolean(a.accessToken || ws.metaConfig.accessToken),
      hasInstanceToken: Boolean(a.uazapiToken),
    }));
    res.json(safe);
  });

  app.get('/api/uazapi/config', (_req: Request, res: Response) => {
    res.json(uazapiService.getConfig());
  });

  app.post('/api/uazapi/config', async (req: Request, res: Response) => {
    try {
      uazapiService.updateConfig({ serverUrl: req.body?.serverUrl, adminToken: req.body?.adminToken });
      res.json({ success: true, message: 'Configuração da UazAPI salva.', config: uazapiService.getConfig() });
    } catch (err: any) {
      res.status(400).json({ success: false, error: err.message });
    }
  });

  app.post('/api/uazapi/test', async (_req: Request, res: Response) => {
    try {
      const result = await uazapiService.testAdminConnection();
      res.json({ success: true, result });
    } catch (err: any) {
      res.status(err.status || 500).json({ success: false, error: err.message, details: err.responseBody });
    }
  });

  app.get('/api/accounts/:id/status', async (req: Request, res: Response) => {
    const ws = (req as WorkspaceRequest).workspace;
    const account = ws.whatsappAccounts.find((item) => item.id === req.params.id);
    if (!account) return res.status(404).json({ success: false, error: 'Linha do WhatsApp não encontrada.' });
    if (!account.uazapiToken) return res.status(409).json({ success: false, error: 'Esta linha não possui uma instância UazAPI.' });
    try {
      const data = await uazapiService.getInstanceStatus(account.uazapiToken);
      const instance = data?.instance || {};
      account.connectionStatus = instance.status || ((data as any)?.status?.connected ? 'connected' : 'disconnected');
      if (instance.owner) account.phoneNumber = String(instance.owner).replace(/\D/g, '');
      account.verifiedName = instance.profileName || account.verifiedName;
      account.updatedAt = new Date().toISOString();
      ws.saveAccounts();
      res.json({ success: true, status: account.connectionStatus, data, instance, account: { ...account, uazapiToken: undefined } });
    } catch (err: any) {
      res.status(err.status || 500).json({ success: false, error: err.message, details: err.responseBody });
    }
  });

  app.post('/api/accounts/:id/connect', async (req: Request, res: Response) => {
    const ws = (req as WorkspaceRequest).workspace;
    const account = ws.whatsappAccounts.find((item) => item.id === req.params.id);
    if (!account) return res.status(404).json({ success: false, error: 'Linha do WhatsApp não encontrada.' });
    if (!account.uazapiToken) return res.status(409).json({ success: false, error: 'Esta linha não possui uma instância UazAPI.' });
    try {
      const data = await uazapiService.connectInstance(account.uazapiToken);
      account.connectionStatus = data?.instance?.status || 'connecting';
      account.updatedAt = new Date().toISOString();
      ws.saveAccounts();
      res.json({ success: true, data, account: { ...account, uazapiToken: undefined } });
    } catch (err: any) {
      res.status(err.status || 500).json({ success: false, error: err.message, details: err.responseBody });
    }
  });

  app.post('/api/accounts/:id/disconnect', async (req: Request, res: Response) => {
    const ws = (req as WorkspaceRequest).workspace;
    const account = ws.whatsappAccounts.find((item) => item.id === req.params.id);
    if (!account) return res.status(404).json({ success: false, error: 'Linha do WhatsApp não encontrada.' });
    if (!account.uazapiToken) return res.status(409).json({ success: false, error: 'Esta linha não possui uma instância UazAPI.' });
    try {
      const data = await uazapiService.disconnectInstance(account.uazapiToken);
      account.connectionStatus = 'disconnected';
      account.updatedAt = new Date().toISOString();
      ws.saveAccounts();
      res.json({ success: true, data, account: { ...account, uazapiToken: undefined } });
    } catch (err: any) {
      res.status(err.status || 500).json({ success: false, error: err.message, details: err.responseBody });
    }
  });

  app.post('/api/accounts/:id/configure-webhook', async (req: Request, res: Response) => {
    const ws = (req as WorkspaceRequest).workspace;
    const account = ws.whatsappAccounts.find((item) => item.id === req.params.id);
    if (!account) return res.status(404).json({ success: false, error: 'Linha do WhatsApp não encontrada.' });
    if (!account.uazapiToken) return res.status(409).json({ success: false, error: 'Esta linha não possui uma instância UazAPI.' });
    const origin = String(req.body?.publicOrigin || getRequestBaseUrl(req)).replace(/\/$/, '');
    if (!/^https:\/\//i.test(origin) || /localhost|127\.0\.0\.1/i.test(origin)) {
      return res.status(400).json({ success: false, error: 'Informe uma URL HTTPS pública para o webhook.' });
    }
    try {
      const webhookUrl = `${origin}/api/webhooks/uazapi`;
      const data = await uazapiService.configureWebhook(account.uazapiToken, webhookUrl);
      res.json({ success: true, webhookUrl, data });
    } catch (err: any) {
      res.status(err.status || 500).json({ success: false, error: err.message, details: err.responseBody });
    }
  });

  app.post('/api/accounts/sync-meta', async (req: Request, res: Response) => {
    const ws = (req as WorkspaceRequest).workspace;
    const { accountId } = req.body || {};

    const targets = accountId
      ? ws.whatsappAccounts.filter((a) => a.id === accountId)
      : ws.whatsappAccounts;

    if (targets.length === 0 && ws.metaConfig.phoneNumberId && ws.metaConfig.accessToken) {
      const metaRes = await fetchMetaPhoneDetails(ws.metaConfig.phoneNumberId, ws.metaConfig.accessToken);
      if (!metaRes.ok) {
        return res.status(metaRes.status).json({
          success: false,
          error: metaRes.data?.error?.message || 'Erro ao buscar dados do número na Meta.',
        });
      }
      const synced = workspaceManager.upsertMetaSyncedAccount(ws, {
        phoneNumberId: ws.metaConfig.phoneNumberId,
        wabaId: ws.metaConfig.wabaId,
        displayPhoneNumber: metaRes.data.display_phone_number,
        verifiedName: metaRes.data.verified_name,
        qualityRating: metaRes.data.quality_rating,
      });
      return res.json({ success: true, syncedCount: 1, account: synced });
    }

    let syncedCount = 0;
    const errors: string[] = [];
    for (const acc of targets) {
      const token = acc.accessToken || ws.metaConfig.accessToken;
      if (!acc.phoneNumberId || !token) {
        errors.push(`${acc.name}: Token ou Phone Number ID ausente.`);
        continue;
      }
      try {
        const metaRes = await fetchMetaPhoneDetails(acc.phoneNumberId, token);
        if (metaRes.ok && metaRes.data?.id) {
          acc.phoneNumber = metaRes.data.display_phone_number || acc.phoneNumber;
          acc.verifiedName = metaRes.data.verified_name || acc.verifiedName;
          acc.qualityRating = metaRes.data.quality_rating || acc.qualityRating;
          acc.isSyncedWithMeta = true;
          acc.lastSyncedAt = new Date().toISOString();
          acc.updatedAt = new Date().toISOString();
          syncedCount++;
        } else {
          errors.push(`${acc.name}: ${metaRes.data?.error?.message || 'Falha Meta API'}`);
        }
      } catch (err: any) {
        errors.push(`${acc.name}: ${err.message}`);
      }
    }
    ws.saveAccounts();
    res.json({
      success: syncedCount > 0,
      syncedCount,
      errors,
      message:
        syncedCount > 0
          ? `${syncedCount} número(s) sincronizado(s) diretamente da Meta!`
          : errors[0] || 'Nenhum número configurado para sincronizar.',
    });
  });

  app.post('/api/accounts', async (req: Request, res: Response) => {
    const ws = (req as WorkspaceRequest).workspace;
    try {
      const { name, phoneNumber, phoneNumberId, wabaId, accessToken, color, isDefault } = req.body;

      // UazAPI lines are created as isolated instances. The instance token is
      // stored only in this workspace's account file and never returned to UI.
      if (!phoneNumberId || req.body?.provider === 'uazapi') {
        if (!name) return res.status(400).json({ success: false, error: 'Informe um nome para a linha.' });
        if (!uazapiService.getConfig().isConfigured) {
          return res.status(400).json({ success: false, error: 'Configure a Server URL e o Admin Token da UazAPI antes de criar uma linha.' });
        }
        const created = await uazapiService.createInstance(String(name).trim());
        const instance = created.instance || {};
        if (!instance.id || !instance.token) {
          return res.status(502).json({ success: false, error: 'A UazAPI criou a instância sem retornar ID e token.' });
        }
        if (isDefault || ws.whatsappAccounts.length === 0) ws.whatsappAccounts.forEach((a) => (a.isDefault = false));
        const now = new Date().toISOString();
        const account: WhatsAppAccount = {
          id: `acc_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          name: String(name).trim(), phoneNumber: '', phoneNumberId: String(instance.id),
          provider: 'uazapi', uazapiInstanceId: String(instance.id), uazapiToken: String(instance.token),
          connectionStatus: instance.status || 'disconnected', isDefault: Boolean(isDefault) || ws.whatsappAccounts.length === 0,
          color: color || 'blue', flow: JSON.parse(JSON.stringify(ws.currentFlow)), createdAt: now, updatedAt: now,
        };
        ws.whatsappAccounts.push(account); ws.saveAccounts();
        const instanceToken = account.uazapiToken!;
        let connection: any;
        let warning: string | undefined;
        try {
          connection = await uazapiService.connectInstance(instanceToken);
          account.connectionStatus = connection?.instance?.status || 'connecting';
          const origin = getRequestBaseUrl(req).replace(/\/$/, '');
          if (/^https:\/\//i.test(origin) && !/localhost|127\.0\.0\.1/i.test(origin)) {
            await uazapiService.configureWebhook(instanceToken, `${origin}/api/webhooks/uazapi`);
          } else {
            warning = 'A instância foi criada. Configure o webhook quando o FluxoZap estiver em uma URL HTTPS pública.';
          }
          ws.saveAccounts();
        } catch (err: any) {
          warning = err.message || 'A instância foi criada, mas a conexão ainda não pôde ser iniciada.';
        }
        return res.json({
          success: true, message: `Instância ${account.name} criada na UazAPI. Escaneie o QR Code para conectar o número.`,
          account: { ...account, uazapiToken: undefined, hasInstanceToken: true }, connection, warning,
        });
      }

      if (!name || !phoneNumberId) {
        return res.status(400).json({ success: false, error: 'Nome e Phone Number ID são obrigatórios.' });
      }

      const cleanId = String(phoneNumberId).trim();
      const tokenToUse = (accessToken || '').trim() || ws.metaConfig.accessToken;
      let realDisplayPhone = (phoneNumber || '').trim();
      let verifiedName: string | undefined;
      let qualityRating: string | undefined;
      let isSyncedWithMeta = false;

      // Try fetching the exact real number straight from Meta API!
      if (tokenToUse) {
        try {
          const metaRes = await fetchMetaPhoneDetails(cleanId, tokenToUse);
          if (metaRes.ok && metaRes.data?.id) {
            realDisplayPhone = metaRes.data.display_phone_number || realDisplayPhone;
            verifiedName = metaRes.data.verified_name;
            qualityRating = metaRes.data.quality_rating;
            isSyncedWithMeta = true;
          }
        } catch {
          // keep provided data
        }
      }

      const newId = `acc_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`;
      if (isDefault || ws.whatsappAccounts.length === 0) {
        ws.whatsappAccounts.forEach((a) => (a.isDefault = false));
      }

      const newAccount: WhatsAppAccount = {
        id: newId,
        name: String(name).trim(),
        phoneNumber: realDisplayPhone,
        verifiedName,
        qualityRating,
        phoneNumberId: cleanId,
        wabaId: (wabaId || '').trim(),
        accessToken: (accessToken || '').trim(),
        verifyToken: ws.metaConfig.verifyToken,
        isDefault: Boolean(isDefault) || ws.whatsappAccounts.length === 0,
        isSyncedWithMeta,
        lastSyncedAt: isSyncedWithMeta ? new Date().toISOString() : undefined,
        color: color || 'blue',
        flow: JSON.parse(JSON.stringify(ws.currentFlow)),
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };

      ws.whatsappAccounts.push(newAccount);
      ws.saveAccounts();

      res.json({
        success: true,
        message: isSyncedWithMeta
          ? `Número ${newAccount.phoneNumber || newAccount.name} adicionado e sincronizado com a Meta!`
          : `Número ${newAccount.name} adicionado com sucesso!`,
        account: { ...newAccount, accessToken: '' },
      });
    } catch (err: any) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  app.put('/api/accounts/:id', (req: Request, res: Response) => {
    const ws = (req as WorkspaceRequest).workspace;
    const { id } = req.params;
    const account = ws.whatsappAccounts.find((a) => a.id === id);
    if (!account) {
      return res.status(404).json({ success: false, error: 'Número não encontrado.' });
    }
    const { name, phoneNumber, phoneNumberId, wabaId, accessToken, color, isDefault } = req.body;
    if (isDefault) {
      ws.whatsappAccounts.forEach((a) => (a.isDefault = false));
      account.isDefault = true;
    }
    if (name !== undefined) account.name = String(name).trim();
    if (phoneNumber !== undefined) account.phoneNumber = String(phoneNumber).trim();
    if (phoneNumberId !== undefined) account.phoneNumberId = String(phoneNumberId).trim();
    if (wabaId !== undefined) account.wabaId = String(wabaId).trim();
    if (accessToken && String(accessToken).trim()) account.accessToken = String(accessToken).trim();
    if (color !== undefined) account.color = color;
    account.updatedAt = new Date().toISOString();
    ws.saveAccounts();
    res.json({ success: true, message: 'Dados atualizados.', account: { ...account, accessToken: '', uazapiToken: undefined, hasInstanceToken: Boolean(account.uazapiToken) } });
  });

  app.delete('/api/accounts/:id', (req: Request, res: Response) => {
    const ws = (req as WorkspaceRequest).workspace;
    const { id } = req.params;
    const idx = ws.whatsappAccounts.findIndex((a) => a.id === id);
    if (idx === -1) {
      return res.status(404).json({ success: false, error: 'Número não encontrado.' });
    }
    const wasDefault = ws.whatsappAccounts[idx].isDefault;
    ws.whatsappAccounts.splice(idx, 1);
    if (wasDefault && ws.whatsappAccounts.length > 0) {
      ws.whatsappAccounts[0].isDefault = true;
    }
    ws.saveAccounts();
    res.json({ success: true, message: 'Número removido com sucesso.' });
  });

  // =============================================
  // FLOWS (Per Workspace & Account)
  // =============================================
  app.get('/api/flow', (req: Request, res: Response) => {
    const ws = (req as WorkspaceRequest).workspace;
    const accountId = req.query.accountId as string;
    if (accountId) {
      const account = ws.whatsappAccounts.find((a) => a.id === accountId);
      if (account?.flow) return res.json(account.flow);
    }
    res.json(ws.currentFlow);
  });

  app.post('/api/flow', async (req: Request, res: Response) => {
    const ws = (req as WorkspaceRequest).workspace;
    try {
      const accountId = (req.query.accountId as string) || req.body.accountId;
      const updatedFlowData = { ...req.body, updatedAt: new Date().toISOString() };

      if (accountId) {
        const account = ws.whatsappAccounts.find((a) => a.id === accountId);
        if (account) {
          account.flow = updatedFlowData;
          account.updatedAt = new Date().toISOString();
          ws.saveAccounts();
        }
      }

      ws.currentFlow = updatedFlowData;
      ws.saveFlow();

      if (mongoService.isConnected(ws.slug)) {
        await mongoService.saveFlow(ws.currentFlow, ws.slug);
      }
      res.json({ success: true, message: 'Fluxo salvo com sucesso!' });
    } catch (err: any) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // =============================================
  // API COSTS (Per Workspace)
  // =============================================
  app.get('/api/costs', (req: Request, res: Response) => {
    const ws = (req as WorkspaceRequest).workspace;
    const exchangeRate = parseFloat(req.query.exchangeRate as string) || 5.65;
    const RATES = { marketing: 0.0625, utility: 0.035, authentication: 0.0315, service: 0.03 };

    const sessionsList = Array.from(ws.sessions.values()).filter((s) => s.phoneNumber !== 'simulator_user');
    let marketingCount = 0;
    let utilityCount = 0;
    let authCount = 0;
    let serviceCount = 0;
    let ads72hCount = 0;
    let freeTierUsed = 0;

    const accountStatsMap = new Map<string, { conversations: number; messages: number; costUsd: number }>();
    ws.whatsappAccounts.forEach((acc) => {
      accountStatsMap.set(acc.id, { conversations: 0, messages: 0, costUsd: 0 });
    });

    const recentBilledConversations: any[] = [];
    sessionsList.forEach((s) => {
      const accId = s.accountId || '';
      const accStat = accountStatsMap.get(accId) || { conversations: 0, messages: 0, costUsd: 0 };
      accStat.conversations += 1;
      accStat.messages += s.history?.length || 0;

      const accObj = ws.whatsappAccounts.find((a) => a.id === accId);
      const accName = accObj?.name || 'Sem linha vinculada';
      const isAd = Boolean(s.referral?.isFromAd) || s.windowType === '72h_ads';

      if (isAd) {
        ads72hCount += 1;
        recentBilledConversations.push({
          id: `conv_${s.phoneNumber}`,
          phoneNumber: s.phoneNumber,
          accountName: accName,
          category: 'free_ads',
          costUsd: 0,
          costBrl: 0,
          windowType: '72h_ads',
          openedAt: s.lastCustomerMessageAt || s.createdAt,
          expiresAt: s.windowExpiresAt || '',
          isAd: true,
        });
      } else if (freeTierUsed < 1000) {
        freeTierUsed += 1;
        recentBilledConversations.push({
          id: `conv_${s.phoneNumber}`,
          phoneNumber: s.phoneNumber,
          accountName: accName,
          category: 'free_tier',
          costUsd: 0,
          costBrl: 0,
          windowType: '24h_standard',
          openedAt: s.lastCustomerMessageAt || s.createdAt,
          expiresAt: s.windowExpiresAt || '',
          isAd: false,
        });
      } else {
        serviceCount += 1;
        accStat.costUsd += RATES.service;
        recentBilledConversations.push({
          id: `conv_${s.phoneNumber}`,
          phoneNumber: s.phoneNumber,
          accountName: accName,
          category: 'service',
          costUsd: RATES.service,
          costBrl: RATES.service * exchangeRate,
          windowType: '24h_standard',
          openedAt: s.lastCustomerMessageAt || s.createdAt,
          expiresAt: s.windowExpiresAt || '',
          isAd: false,
        });
      }
      if (accId) accountStatsMap.set(accId, accStat);
    });

    const totalSpendUsd =
      serviceCount * RATES.service + marketingCount * RATES.marketing + utilityCount * RATES.utility;
    const adsFreeSavingsUsd = ads72hCount * RATES.service;

    const byAccount = ws.whatsappAccounts.map((acc) => {
      const st = accountStatsMap.get(acc.id) || { conversations: 0, messages: 0, costUsd: 0 };
      return {
        accountId: acc.id,
        accountName: acc.name,
        phoneNumber: acc.phoneNumber || acc.phoneNumberId,
        conversationsCount: st.conversations,
        messagesCount: st.messages,
        estimatedCostUsd: st.costUsd,
        estimatedCostBrl: st.costUsd * exchangeRate,
      };
    });

    res.json({
      totalSpendUsd,
      totalSpendBrl: totalSpendUsd * exchangeRate,
      exchangeRateBrl: exchangeRate,
      totalConversations: sessionsList.length,
      freeTierLimit: 1000,
      freeTierUsed,
      freeTierRemaining: Math.max(0, 1000 - freeTierUsed),
      adsFreeWindowsCount: ads72hCount,
      adsFreeSavingsUsd,
      adsFreeSavingsBrl: adsFreeSavingsUsd * exchangeRate,
      breakdown: {
        marketing: { count: marketingCount, costUsd: 0, costBrl: 0, unitPriceUsd: RATES.marketing },
        utility: { count: utilityCount, costUsd: 0, costBrl: 0, unitPriceUsd: RATES.utility },
        authentication: { count: authCount, costUsd: 0, costBrl: 0, unitPriceUsd: RATES.authentication },
        service: {
          count: serviceCount,
          costUsd: serviceCount * RATES.service,
          costBrl: serviceCount * RATES.service * exchangeRate,
          unitPriceUsd: RATES.service,
        },
        freeTier: { count: freeTierUsed, costUsd: 0, costBrl: 0 },
        ads72h: { count: ads72hCount, costUsd: 0, costBrl: 0 },
      },
      byAccount,
      recentBilledConversations: recentBilledConversations.slice(0, 50),
    });
  });

  // =============================================
  // XPAG GLOBAL MEXICO (SPEI & OXXO) - Per Workspace
  // =============================================
  app.get('/api/xpag/config', (req: Request, res: Response) => {
    const ws = (req as WorkspaceRequest).workspace;
    const base = getRequestBaseUrl(req);
    res.json({
      ...getPublicXpagConfig(ws.xpagConfig),
      webhookUrl: `${base}/api/xpag/webhook/${ws.slug}`,
      globalWebhookUrl: `${base}/api/xpag/webhook`,
    });
  });

  app.post('/api/xpag/config', (req: Request, res: Response) => {
    const ws = (req as WorkspaceRequest).workspace;
    const body = req.body || {};

    ws.xpagConfig = normalizeXpagConfig({
      ...ws.xpagConfig,
      environment: body.environment === 'production' ? 'production' : 'sandbox',
      enabled: body.enabled !== undefined ? Boolean(body.enabled) : ws.xpagConfig.enabled,
      baseUrl: body.baseUrl !== undefined ? String(body.baseUrl).trim() : ws.xpagConfig.baseUrl,
      chargeEndpoint:
        body.chargeEndpoint !== undefined ? String(body.chargeEndpoint).trim() : (ws.xpagConfig.chargeEndpoint || '/cashin'),
      clientId:
        body.clientId && String(body.clientId).trim()
          ? String(body.clientId).trim()
          : (ws.xpagConfig.clientId || ws.xpagConfig.apiKey || ''),
      clientSecret:
        body.clientSecret && String(body.clientSecret).trim()
          ? String(body.clientSecret).trim()
          : (ws.xpagConfig.clientSecret || ws.xpagConfig.secretKey || ''),
      apiKey: body.apiKey && String(body.apiKey).trim() ? String(body.apiKey).trim() : ws.xpagConfig.apiKey,
      secretKey:
        body.secretKey && String(body.secretKey).trim()
          ? String(body.secretKey).trim()
          : ws.xpagConfig.secretKey,
      webhookSecret:
        body.webhookSecret !== undefined && String(body.webhookSecret).trim()
          ? String(body.webhookSecret).trim()
          : ws.xpagConfig.webhookSecret,
      defaultCurrency: 'MXN',
      speiExpirationHours: Number(body.speiExpirationHours) || ws.xpagConfig.speiExpirationHours || 24,
      oxxoExpirationHours: Number(body.oxxoExpirationHours) || ws.xpagConfig.oxxoExpirationHours || 72,
      autoNotifyWhatsapp:
        body.autoNotifyWhatsapp !== undefined
          ? Boolean(body.autoNotifyWhatsapp)
          : ws.xpagConfig.autoNotifyWhatsapp,
      paidConfirmationMessage:
        body.paidConfirmationMessage !== undefined
          ? String(body.paidConfirmationMessage)
          : ws.xpagConfig.paidConfirmationMessage,
    });

    ws.saveXpagConfigFile();
    const base = getRequestBaseUrl(req);
    res.json({
      success: true,
      message: 'Configurações da XPag Global salvas com sucesso!',
      config: {
        ...getPublicXpagConfig(ws.xpagConfig),
        webhookUrl: `${base}/api/xpag/webhook/${ws.slug}`,
        globalWebhookUrl: `${base}/api/xpag/webhook`,
      },
    });
  });

  app.post('/api/xpag/test', async (req: Request, res: Response) => {
    const ws = (req as WorkspaceRequest).workspace;
    const result = await testXpagConnection(ws.xpagConfig);
    res.status(result.success ? 200 : 400).json({
      success: result.success,
      message: result.success ? 'Credenciais XPag validadas com sucesso.' : result.error,
      error: result.error,
      data: result.data,
    });
  });

  app.get('/api/xpag/payments', (req: Request, res: Response) => {
    const ws = (req as WorkspaceRequest).workspace;
    ws.xpagPayments = loadXpagPayments(ws.dir);
    res.json(ws.xpagPayments);
  });

  app.post('/api/xpag/test-charge', async (req: Request, res: Response) => {
    const ws = (req as WorkspaceRequest).workspace;
    const {
      method = 'SPEI',
      amount = 150,
      description = 'Prueba de cobro Xpag Global',
      phoneNumber = 'simulator_user',
      customerName = 'Cliente Prueba MX',
      customerEmail,
    } = req.body || {};

    const base = getRequestBaseUrl(req);
    const result = await createXpagCharge(
      ws.dir,
      ws.xpagConfig,
      {
        workspaceSlug: ws.slug,
        phoneNumber,
        method: method === 'OXXO' ? 'OXXO' : 'SPEI',
        amount: Number(amount),
        description,
        customerName,
        customerEmail,
      },
      `${base}/api/xpag/webhook/${ws.slug}`
    );

    ws.xpagPayments = loadXpagPayments(ws.dir);
    if (!result.success) {
      return res.status(400).json(result);
    }
    res.json(result);
  });

  app.post('/api/xpag/payments/:id/simulate-paid', async (req: Request, res: Response) => {
    const ws = (req as WorkspaceRequest).workspace;
    ws.xpagPayments = loadXpagPayments(ws.dir);
    const idx = ws.xpagPayments.findIndex((p) => p.id === req.params.id || p.externalRef === req.params.id);
    if (idx === -1) {
      return res.status(404).json({ success: false, error: 'Pagamento não encontrado.' });
    }
    const payment = await markPaymentPaidAndNotify(
      ws,
      idx,
      `POST /api/xpag/payments/${req.params.id}/simulate-paid (sandbox)`
    );
    res.json({ success: true, message: 'Pagamento confirmado (simulação)!', payment });
  });

  // Xpag Global Webhooks (global & workspace-dedicated)
  const handleXpagWebhook = async (req: Request, res: Response, forcedSlug: string | null) => {
    try {
      const payload = req.body || {};
      const data = payload.data || payload;
      const paymentId = String(
        data.id || data.charge_id || data.transaction_id || payload.payment_id || ''
      );
      const externalRef = String(
        data.external_id || data.external_reference || payload.external_id || payload.external_reference || payload.reference || ''
      );
      const rawStatus = String(data.status || payload.event || payload.status || '').toLowerCase();

      let ws: WorkspaceState | null = null;
      let idx = -1;

      if (forcedSlug) {
        ws = workspaceManager.getWorkspace(forcedSlug);
        ws.xpagPayments = loadXpagPayments(ws.dir);
        idx = ws.xpagPayments.findIndex(
          (p) => (paymentId && p.id === paymentId) || (externalRef && p.externalRef === externalRef)
        );
      } else {
        const found =
          workspaceManager.findWorkspaceByXpagPayment(paymentId) ||
          workspaceManager.findWorkspaceByXpagPayment(externalRef);
        if (found) {
          ws = found.workspace;
          idx = found.paymentIndex;
        }
      }

      if (ws?.xpagConfig.webhookSecret) {
        const providedSecret =
          req.headers['x-webhook-secret'] ||
          req.headers['x-xpag-signature'] ||
          req.query.secret;
        if (providedSecret !== ws.xpagConfig.webhookSecret) {
          return res.status(403).json({ success: false, error: 'Webhook secret inválido.' });
        }
      }

      const signatureHeader = req.headers['x-webhook-signature'];
      const clientSecret = ws?.xpagConfig.clientSecret || ws?.xpagConfig.secretKey;
      if (ws && typeof signatureHeader === 'string' && clientSecret) {
        const rawBody = (req as any).rawBody || Buffer.from(JSON.stringify(payload));
        const expected = createHmac('sha256', clientSecret).update(rawBody).digest('hex');
        const received = Buffer.from(signatureHeader.trim().toLowerCase(), 'utf8');
        const expectedBuffer = Buffer.from(expected, 'utf8');
        if (received.length !== expectedBuffer.length || !timingSafeEqual(received, expectedBuffer)) {
          return res.status(403).json({ success: false, error: 'Assinatura do webhook XPag inválida.' });
        }
      }

      if (!ws || idx === -1) {
        return res.status(200).json({ received: true, matched: false });
      }

      if (
        rawStatus.includes('paid') ||
        rawStatus.includes('approved') ||
        rawStatus.includes('confirmed') ||
        rawStatus.includes('completed') ||
        rawStatus.includes('settled')
      ) {
        await markPaymentPaidAndNotify(
          ws,
          idx,
          forcedSlug ? `POST /api/xpag/webhook/${ws.slug}` : 'POST /api/xpag/webhook'
        );
      } else if (rawStatus.includes('expired')) {
        ws.xpagPayments[idx].status = 'expired';
        ws.xpagPayments[idx].updatedAt = new Date().toISOString();
        ws.saveXpagPaymentsFile();
      } else if (rawStatus.includes('failed') || rawStatus.includes('cancel')) {
        ws.xpagPayments[idx].status = 'failed';
        ws.xpagPayments[idx].updatedAt = new Date().toISOString();
        ws.saveXpagPaymentsFile();
      }

      return res.status(200).json({ received: true, matched: true, workspace: ws.slug });
    } catch (err: any) {
      return res.status(500).json({ received: false, error: err.message });
    }
  };

  app.post('/api/xpag/webhook', (req, res) => handleXpagWebhook(req, res, null));
  app.post('/api/xpag/webhook/:slug', (req, res) => handleXpagWebhook(req, res, req.params.slug));

  // UazAPI sends the instance token in the event envelope. Resolve it across
  // isolated workspaces so one line can never receive another workspace's event.
  app.post('/api/webhooks/uazapi', (req: Request, res: Response) => {
    res.sendStatus(200);
    void (async () => {
      const body = req.body || {};
      let owner: { ws: WorkspaceState; account: WhatsAppAccount } | undefined;
      for (const slug of workspaceManager.getAllKnownSlugs()) {
        const candidateWs = workspaceManager.getWorkspace(slug);
        const candidate = candidateWs.whatsappAccounts.find(
          (item) => item.uazapiToken && item.uazapiToken === String(body.token || '')
        );
        if (candidate) { owner = { ws: candidateWs, account: candidate }; break; }
      }
      if (!owner) return;
      const { ws, account } = owner;
      const safeBody = { ...body, token: '[redacted]' };
      addApiLog(ws, {
        type: 'incoming_webhook', direction: 'inbound', endpoint: 'POST /api/webhooks/uazapi',
        accountId: account.id, sender: account.phoneNumber, messageType: body.EventType,
        success: true, requestPayload: safeBody,
      });

      if (body.EventType === 'connection') {
        const instance = body.instance || {};
        account.connectionStatus = instance.status || body.status || account.connectionStatus || 'disconnected';
        const connectedOwner = String(body.owner || instance.owner || '').replace(/\D/g, '');
        if (connectedOwner) account.phoneNumber = connectedOwner;
        account.verifiedName = instance.profileName || account.verifiedName;
        account.updatedAt = new Date().toISOString();
        ws.saveAccounts();
        return;
      }
      if (body.EventType !== 'messages') return;
      const message = body.message || {};
      if (message.fromMe || message.wasSentByApi || message.isGroup) return;
      const senderJid = String(message.sender_pn || message.sender || message.chatid || '').split('@')[0];
      const cleanPhone = senderJid.replace(/\D/g, '');
      if (!cleanPhone) return;
      const session = getOrCreateSession(ws, cleanPhone, account.id);
      session.accountId = account.id;
      session.accountPhoneNumberId = account.uazapiInstanceId || account.phoneNumberId;
      if (message.senderName && !session.name) session.name = String(message.senderName);
      const messageId = String(message.messageid || message.id || `uaz_${Date.now()}`);
      if (session.history.some((entry) => entry.id === messageId)) return;
      let content: any = message.content || {};
      if (typeof content === 'string') { try { content = JSON.parse(content); } catch { content = {}; } }
      const text = String(message.text || content?.text || '').trim();
      const typeName = String(message.messageType || '').toLowerCase();
      const mediaType = typeName.includes('image') ? 'image' : typeName.includes('audio') || typeName.includes('ptt') ? 'audio' : typeName.includes('video') ? 'video' : typeName.includes('document') ? 'document' : 'text';
      if (mediaType === 'text' && text) {
        await handleIncomingUserMessage(ws, session, text, true, getRequestBaseUrl(req));
        return;
      }
      const fallback = mediaType === 'image' ? '[Foto Recebida]' : mediaType === 'audio' ? '[Áudio Recebido]' : mediaType === 'video' ? '[Vídeo Recebido]' : mediaType === 'document' ? '[Documento Recebido]' : '[Mensagem Recebida]';
      const mediaUrl = message.fileURL || content?.fileURL || content?.url || content?.URL;
      session.history.push({
        id: messageId, sender: 'user', type: mediaType as any, content: text || fallback,
        mediaUrl: mediaUrl || undefined, filename: content?.fileName || content?.filename || content?.docName,
        timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
      });
      session.updatedAt = new Date().toISOString();
      persistSession(ws, session);
      if (!session.botPaused) await handleIncomingUserMessage(ws, session, text || fallback, true, getRequestBaseUrl(req));
    })().catch((err) => console.error('[UazAPI webhook] Falha ao processar evento:', err));
  });

  // =============================================
  // META WHATSAPP WEBHOOKS (Smart Global & Per-Workspace)
  // =============================================
  app.get('/api/webhook', (req: Request, res: Response) => {
    const mode = req.query['hub.mode'];
    const token = req.query['hub.verify_token'] as string;
    const challenge = req.query['hub.challenge'];

    const matchedWs = workspaceManager.findWorkspaceByVerifyToken(token);
    if (mode === 'subscribe' && matchedWs) {
      addApiLog(matchedWs, {
        type: 'incoming_webhook',
        direction: 'inbound',
        endpoint: `GET /api/webhook (Handshake -> ${matchedWs.slug})`,
        success: true,
        requestPayload: req.query,
      });
      return res.status(200).send(challenge);
    }

    return res.status(403).send('Forbidden verify token mismatch');
  });

  app.get('/api/webhook/:slug', (req: Request, res: Response) => {
    const ws = workspaceManager.getWorkspace(req.params.slug);
    const mode = req.query['hub.mode'];
    const token = req.query['hub.verify_token'];
    const challenge = req.query['hub.challenge'];

    if (mode === 'subscribe' && token === ws.metaConfig.verifyToken) {
      addApiLog(ws, {
        type: 'incoming_webhook',
        direction: 'inbound',
        endpoint: `GET /api/webhook/${ws.slug} (Handshake)`,
        success: true,
        requestPayload: req.query,
      });
      return res.status(200).send(challenge);
    }
    return res.status(403).send('Forbidden verify token mismatch');
  });

  app.post('/api/webhook', async (req: Request, res: Response) => {
    res.sendStatus(200);
    try {
      await processMetaWebhookPayload(req.body, null, getRequestBaseUrl(req));
    } catch (err: any) {
      console.error('Error handling global webhook:', err);
    }
  });

  app.post('/api/webhook/:slug', async (req: Request, res: Response) => {
    res.sendStatus(200);
    try {
      await processMetaWebhookPayload(req.body, req.params.slug, getRequestBaseUrl(req));
    } catch (err: any) {
      console.error(`Error handling webhook for ${req.params.slug}:`, err);
    }
  });

  // =============================================
  // LIVE SEND & CONVERSATIONS / SESSIONS (Per Workspace)
  // =============================================
  app.post('/api/send-live', async (req: Request, res: Response) => {
    const ws = (req as WorkspaceRequest).workspace;
    const { phoneNumber, accountId } = req.body;
    if (!phoneNumber) {
      return res.status(400).json({ success: false, error: 'Número de telefone é obrigatório.' });
    }
    const cleanPhone = String(phoneNumber).replace(/\D/g, '');
    const session = getOrCreateSession(ws, cleanPhone, accountId);
    session.currentNodeId = null;
    session.waitingForInput = false;

    try {
      const { executionErrors, lastLog } = await runFlowStep(ws, session, true, getRequestBaseUrl(req));
      if (executionErrors.length > 0) {
        return res.status(400).json({
          success: false,
          error: executionErrors[0],
          allErrors: executionErrors,
          diagnosticTip: lastLog?.diagnosticTip,
          metaResponse: lastLog?.responseBody,
          logEntry: lastLog,
        });
      }
      res.json({
        success: true,
        message: `Fluxo iniciado para ${cleanPhone} via UazAPI.`,
        logEntry: lastLog,
      });
    } catch (err: any) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  app.post('/api/sessions/:phoneNumber/send-agent-message', async (req: Request, res: Response) => {
    const ws = (req as WorkspaceRequest).workspace;
    const { phoneNumber } = req.params;
    const { text, type = 'text', mediaUrl, caption, filename, pauseBot = false, accountId } = req.body;
    const cleanPhone = phoneNumber.replace(/\D/g, '');
    const session = getOrCreateSession(ws, cleanPhone, accountId);
    if (pauseBot) session.botPaused = true;

    const acc = ws.whatsappAccounts.find((a) => a.id === session.accountId);
    const creds = acc ? { id: acc.id, name: acc.name, phoneNumberId: acc.phoneNumberId, accessToken: acc.accessToken, uazapiToken: acc.uazapiToken } : undefined;

    try {
      let sendResult: any = { success: true };
      if (type === 'text') sendResult = await sendMetaWhatsAppMessage(ws, cleanPhone, 'text', { text }, creds);
      else if (type === 'image')
        sendResult = await sendMetaWhatsAppMessage(ws, cleanPhone, 'image', { mediaUrl, caption }, creds);
      else if (type === 'document')
        sendResult = await sendMetaWhatsAppMessage(
          ws,
          cleanPhone,
          'document',
          { mediaUrl, caption, filename },
          creds
        );
      else if (type === 'audio')
        sendResult = await sendMetaWhatsAppMessage(ws, cleanPhone, 'audio', { mediaUrl }, creds);
      else if (type === 'video')
        sendResult = await sendMetaWhatsAppMessage(ws, cleanPhone, 'video', { mediaUrl, caption }, creds);

      session.history.push({
        id: `agent_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
        sender: 'agent',
        type: type as any,
        content: text || caption || (type === 'image' ? '[Imagem enviada]' : '[Arquivo enviado]'),
        mediaUrl,
        filename,
        caption,
        timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
        status: sendResult.success ? 'delivered' : 'failed',
      });
      session.updatedAt = new Date().toISOString();
      persistSession(ws, session);

      if (!sendResult.success) {
        return res.status(400).json({
          success: false,
          error: sendResult.error,
          diagnosticTip: sendResult.logEntry?.diagnosticTip,
          session,
        });
      }
      res.json({ success: true, session });
    } catch (err: any) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  app.post('/api/sessions/:phoneNumber/restart-flow', async (req: Request, res: Response) => {
    const ws = (req as WorkspaceRequest).workspace;
    const cleanPhone = req.params.phoneNumber.replace(/\D/g, '');
    const session = getOrCreateSession(ws, cleanPhone, req.body?.accountId);
    const resetNow = new Date();
    const autoDeleteAt = new Date(resetNow.getTime() + (session.autoDeleteDays || 7) * 24 * 60 * 60 * 1000);
    const activeAccount = ws.whatsappAccounts.find((item) => item.id === session.accountId);
    // Replaying a funnel starts a clean contact run: previous messages,
    // variables, waits and ad attribution must not influence the new run.
    session.history = [];
    session.variables = { phone: cleanPhone };
    session.name = undefined;
    session.referral = undefined;
    session.activeFlowId = activeAccount?.flow?.id || ws.currentFlow.id;
    session.currentNodeId = null;
    session.waitingForInput = false;
    session.waitingVariableName = undefined;
    session.flowCompleted = false;
    session.botPaused = false;
    session.lastCustomerMessageAt = resetNow.toISOString();
    session.windowExpiresAt = new Date(resetNow.getTime() + 24 * 60 * 60 * 1000).toISOString();
    session.windowType = '24h_standard';
    session.isWindowOpen = true;
    session.autoDeleteAt = autoDeleteAt.toISOString();
    session.updatedAt = new Date().toISOString();
    if (req.body?.triggerNow) {
      await runFlowStep(ws, session, true, getRequestBaseUrl(req));
    }
    persistSession(ws, session);
    res.json({
      success: true,
      message: `Funil restaurado para ${cleanPhone}!`,
      session,
    });
  });

  app.post('/api/sessions/:phoneNumber/toggle-bot', (req: Request, res: Response) => {
    const ws = (req as WorkspaceRequest).workspace;
    const cleanPhone = req.params.phoneNumber.replace(/\D/g, '');
    const session = getOrCreateSession(ws, cleanPhone, req.body?.accountId);
    session.botPaused = !session.botPaused;
    session.updatedAt = new Date().toISOString();
    persistSession(ws, session);
    res.json({
      success: true,
      botPaused: session.botPaused,
      message: session.botPaused ? 'Robô pausado.' : 'Robô reativado.',
      session,
    });
  });

  app.delete('/api/sessions/:phoneNumber', async (req: Request, res: Response) => {
    const ws = (req as WorkspaceRequest).workspace;
    const cleanPhone = req.params.phoneNumber.replace(/\D/g, '');
    ws.sessions.delete(cleanPhone);
    ws.saveSessions();
    if (mongoService.isConnected(ws.slug)) {
      await mongoService.deleteSession(cleanPhone, ws.slug);
    }
    res.json({ success: true, message: `Conversa de ${cleanPhone} excluída.` });
  });

  app.post('/api/sessions/:phoneNumber/clear-history', (req: Request, res: Response) => {
    const ws = (req as WorkspaceRequest).workspace;
    const cleanPhone = req.params.phoneNumber.replace(/\D/g, '');
    const session = getOrCreateSession(ws, cleanPhone, req.body?.accountId);
    session.history = [];
    session.updatedAt = new Date().toISOString();
    persistSession(ws, session);
    res.json({ success: true, message: 'Histórico limpo.', session });
  });

  app.post('/api/sessions/cleanup-expired', (req: Request, res: Response) => {
    const ws = (req as WorkspaceRequest).workspace;
    cleanupExpiredSessions(ws);
    res.json({ success: true, message: 'Limpeza concluída.' });
  });

  // Conversation list/detail APIs return the paginated shape expected by the
  // workspace-aware UI. Older builds returned the raw array, which made the
  // messages tab silently render an empty list even though sessions existed.
  app.get('/api/sessions/:phoneNumber', (req: Request, res: Response, next: NextFunction) => {
    if (req.params.phoneNumber === 'cleanup-expired') return next();
    const ws = (req as WorkspaceRequest).workspace;
    const cleanPhone = req.params.phoneNumber.replace(/\D/g, '');
    const accountId = String(req.query.accountId || '').trim();
    const session = Array.from(ws.sessions.values()).find((item) =>
      item.phoneNumber === cleanPhone && (!accountId || item.accountId === accountId)
    );
    if (!session) return res.status(404).json({ error: 'Conversa não encontrada.' });
    const requestedLimit = Number(req.query.messageLimit || 50);
    const limit = Math.min(Math.max(Number.isFinite(requestedLimit) ? requestedLimit : 50, 1), 500);
    const total = session.history.length;
    const history = total > limit ? session.history.slice(total - limit) : session.history;
    res.json({
      session: { ...updateWindowState(session), history },
      pagination: { total, loaded: history.length, hasMore: total > history.length, nextLimit: Math.min(total, history.length + 50) },
    });
  });

  app.get('/api/sessions', (req: Request, res: Response) => {
    const ws = (req as WorkspaceRequest).workspace;
    const accountId = req.query.accountId as string;
    const rawOffset = Number(req.query.offset || 0);
    const rawLimit = Number(req.query.limit || 30);
    const offset = Math.max(Number.isFinite(rawOffset) ? rawOffset : 0, 0);
    const limit = Math.min(Math.max(Number.isFinite(rawLimit) ? rawLimit : 30, 1), 100);
    let list = Array.from(ws.sessions.values())
      .filter((s) => s.phoneNumber !== 'simulator_user')
      .map(updateWindowState)
      .sort((a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime());
    if (accountId && accountId !== 'all') {
      list = list.filter((s) => s.accountId === accountId);
    }
    const page = list.slice(offset, offset + limit);
    res.json({
      sessions: page,
      pagination: { total: list.length, hasMore: offset + page.length < list.length, nextOffset: offset + page.length, nextCursor: null },
    });
  });

  // =============================================
  // SIMULATOR (Per Workspace)
  // =============================================
  app.get('/api/simulator/session', (req: Request, res: Response) => {
    const ws = (req as WorkspaceRequest).workspace;
    res.json(getOrCreateSession(ws, 'simulator_user'));
  });

  app.post('/api/simulator/send', async (req: Request, res: Response) => {
    const ws = (req as WorkspaceRequest).workspace;
    const session = getOrCreateSession(ws, 'simulator_user');
    await handleIncomingUserMessage(ws, session, req.body?.message || 'oi', false, getRequestBaseUrl(req));
    res.json(session);
  });

  app.post('/api/simulator/reset', async (req: Request, res: Response) => {
    const ws = (req as WorkspaceRequest).workspace;
    const now = new Date();
    const session: SessionData = {
      phoneNumber: 'simulator_user',
      name: 'Simulador WhatsApp',
      activeFlowId: ws.currentFlow.id,
      currentNodeId: null,
      waitingForInput: false,
      variables: { phone: '5215500000000', nome: '' },
      history: [],
      isWindowOpen: true,
      windowType: '24h_standard',
      windowExpiresAt: new Date(now.getTime() + 24 * 60 * 60 * 1000).toISOString(),
      botPaused: false,
      flowCompleted: false,
      autoDeleteDays: 7,
      createdAt: now.toISOString(),
      updatedAt: now.toISOString(),
    };
    ws.sessions.set('simulator_user', session);
    await runFlowStep(ws, session, false, getRequestBaseUrl(req));
    persistSession(ws, session);
    res.json(session);
  });

  app.post('/api/simulator/simulate-ad-lead', (req: Request, res: Response) => {
    const ws = (req as WorkspaceRequest).workspace;
    const {
      phoneNumber = '5215500000001',
      headline = 'Campanha Facebook Ads - 50% OFF',
      adId = 'ad_meta_demo',
    } = req.body || {};
    const cleanPhone = String(phoneNumber).replace(/\D/g, '') || '5215500000001';
    const session = getOrCreateSession(ws, cleanPhone);
    const now = new Date();

    session.referral = {
      isFromAd: true,
      sourceType: 'ad',
      sourceId: adId,
      sourceUrl: 'https://fb.me/ad_fluxozap',
      headline,
      body: 'Lead originado de anúncio Click-to-WhatsApp',
      mediaType: 'image',
      imageUrl: 'https://images.unsplash.com/photo-1460925895917-afdab827c52f?w=600&auto=format&fit=crop',
      receivedAt: now.toISOString(),
    };
    session.windowType = '72h_ads';
    session.windowExpiresAt = new Date(now.getTime() + 72 * 60 * 60 * 1000).toISOString();
    session.isWindowOpen = true;
    session.name = 'Lead Facebook Ads (Teste)';
    session.variables = { ...session.variables, phone: cleanPhone, origem: 'Meta Ads' };
    session.history.push({
      id: `ad_${Date.now()}`,
      sender: 'user',
      type: 'text',
      content: 'Hola, vi el anuncio y quiero más información.',
      timestamp: now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
    });
    session.updatedAt = now.toISOString();
    persistSession(ws, session);

    res.json({
      success: true,
      message: `Lead de anúncio simulado para ${cleanPhone} com janela de 72h!`,
      session,
    });
  });

  // Vite middleware in dev or static files in production
  if (process.env.NODE_ENV === 'production') {
    app.use(express.static(path.resolve(__dirname, 'dist')));
    app.get('*', (_req, res) => {
      res.sendFile(path.resolve(__dirname, 'dist', 'index.html'));
    });
  } else {
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        watch: {
          ignored: ['**/data/**', '**/uploads/**', '**/*.json', '**/data/**/*', '**/uploads/**/*'],
        },
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  startDurableWaitScheduler();

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Server running at http://0.0.0.0:${PORT}`);
  });
}

startServer();
