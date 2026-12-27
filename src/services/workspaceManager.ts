import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { XpagConfig, XpagPayment } from '../types/flow';
import {
  loadXpagConfig,
  saveXpagConfig,
  loadXpagPayments,
  saveXpagPayments,
} from './xpag';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const DATA_DIR = path.resolve(__dirname, '../../data');
export const WORKSPACES_DIR = path.join(DATA_DIR, 'workspaces');
export const REGISTRY_FILE = path.join(DATA_DIR, 'workspaces.json');

if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
if (!fs.existsSync(WORKSPACES_DIR)) fs.mkdirSync(WORKSPACES_DIR, { recursive: true });

export const RESERVED_SLUGS = new Set([
  'api',
  'uploads',
  'assets',
  'favicon',
  'static',
  'public',
  'w',
  'index',
  'admin',
  'musica',
]);

export function sanitizeSlug(raw?: string): string {
  if (!raw) return 'default';
  const cleaned = String(raw)
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9_-]/g, '-')
    .replace(/-+/g, '-')
    .replace(/^[-_]+|[-_]+$/g, '')
    .slice(0, 40);

  if (!cleaned || cleaned === 'default' || RESERVED_SLUGS.has(cleaned)) {
    return 'default';
  }
  if (!/^[a-z0-9][a-z0-9_-]*$/.test(cleaned)) {
    return 'default';
  }
  return cleaned;
}

export function isValidCustomSlug(raw: string): boolean {
  const cleaned = String(raw || '').trim().toLowerCase();
  if (cleaned.length < 2 || cleaned.length > 40) return false;
  if (cleaned === 'default' || RESERVED_SLUGS.has(cleaned)) return false;
  return /^[a-z0-9][a-z0-9_-]*$/.test(cleaned);
}

export interface ApiLogEntry {
  id: string;
  timestamp: string;
  type: 'outgoing_message' | 'incoming_webhook' | 'connection_test' | 'error';
  direction: 'outbound' | 'inbound';
  endpoint: string;
  recipient?: string;
  sender?: string;
  accountId?: string;
  accountName?: string;
  phoneNumberId?: string;
  messageType?: string;
  httpStatus?: number;
  success: boolean;
  requestPayload?: any;
  responseBody?: any;
  metaErrorCode?: number;
  metaErrorSubcode?: number;
  metaErrorMessage?: string;
  metaErrorType?: string;
  metaFbTraceId?: string;
  diagnosticTip?: string;
}

export interface WhatsAppAccount {
  id: string;
  name: string;
  phoneNumber: string;
  verifiedName?: string;
  qualityRating?: string;
  phoneNumberId: string;
  wabaId?: string;
  accessToken?: string;
  provider?: 'uazapi' | 'meta';
  uazapiInstanceId?: string;
  uazapiToken?: string;
  connectionStatus?: string;
  verifyToken?: string;
  isDefault?: boolean;
  isSyncedWithMeta?: boolean;
  lastSyncedAt?: string;
  color?: string;
  flow?: any;
  createdAt: string;
  updatedAt: string;
}

export interface SessionData {
  phoneNumber: string;
  name?: string;
  accountId?: string;
  accountPhoneNumberId?: string;
  activeFlowId: string;
  currentNodeId: string | null;
  waitingForInput: boolean;
  waitingVariableName?: string;
  waitingUntil?: string;
  waitingNodeId?: string;
  waitingNextNodeId?: string;
  waitingKind?: 'delay' | 'reply_timeout' | 'node_delay';
  waitingIsLiveWhatsApp?: boolean;
  variables: Record<string, string>;
  history: Array<{
    id: string;
    sender: 'bot' | 'user' | 'agent' | 'system';
    type: 'text' | 'image' | 'audio' | 'video' | 'document' | 'info';
    content: string;
    mediaUrl?: string;
    mediaId?: string;
    mediaMimeType?: string;
    mediaSize?: number;
    filename?: string;
    caption?: string;
    timestamp: string;
    status?: string;
  }>;
  lastCustomerMessageAt?: string;
  windowExpiresAt?: string;
  windowType?: '24h_standard' | '72h_ads';
  isWindowOpen?: boolean;
  referral?: {
    isFromAd: boolean;
    sourceType?: string;
    sourceId?: string;
    sourceUrl?: string;
    headline?: string;
    body?: string;
    mediaType?: string;
    imageUrl?: string;
    receivedAt: string;
  };
  botPaused?: boolean;
  flowCompleted?: boolean;
  autoDeleteDays?: number;
  autoDeleteAt?: string;
  updatedAt: string;
  createdAt: string;
}

export interface MetaConfigData {
  phoneNumberId: string;
  accessToken: string;
  wabaId: string;
  verifyToken: string;
  testPhoneNumber: string;
  displayPhoneNumber?: string;
  verifiedName?: string;
  qualityRating?: string;
  lastSyncedAt?: string;
}

export interface WorkspaceRegistryEntry {
  slug: string;
  name: string;
  description?: string;
  isDefault?: boolean;
  isPrivate?: boolean;
  createdAt: string;
}

export interface WorkspaceState {
  slug: string;
  dir: string;
  metaConfig: MetaConfigData;
  currentFlow: any;
  whatsappAccounts: WhatsAppAccount[];
  sessions: Map<string, SessionData>;
  apiLogs: ApiLogEntry[];
  xpagConfig: XpagConfig;
  xpagPayments: XpagPayment[];
  saveMetaConfig: () => void;
  saveFlow: () => void;
  saveAccounts: () => void;
  saveSessions: () => void;
  saveLogs: () => void;
  saveXpagConfigFile: () => void;
  saveXpagPaymentsFile: () => void;
}

export function createDefaultFlow() {
  return {
    id: 'flow_welcome',
    name: 'Fluxo de Atendimento e Apresentação',
    description: 'Boas-vindas automáticas, envio de mídia e coleta de dados.',
    triggerType: 'all',
    triggerKeywords: ['oi', 'olá', 'menu'],
    updatedAt: new Date().toISOString(),
    nodes: [
      {
        id: 'node_start',
        type: 'start',
        position: { x: 100, y: 150 },
        data: {
          label: 'Gatilho de Início',
          type: 'start',
          triggerType: 'all',
          triggerKeywords: ['oi', 'olá', 'menu'],
          text: 'Qualquer mensagem recebida (ou palavras-chave configuradas)',
        },
      },
      {
        id: 'node_welcome_msg',
        type: 'send_text',
        position: { x: 380, y: 150 },
        data: {
          label: 'Mensagem de Boas-Vindas',
          type: 'send_text',
          text: 'Olá! 👋 Seja muito bem-vindo ao nosso atendimento oficial no WhatsApp.\n\nComo posso chamar você?',
        },
      },
      {
        id: 'node_wait_name',
        type: 'wait_reply',
        position: { x: 680, y: 150 },
        data: {
          label: 'Aguardar Nome',
          type: 'wait_reply',
          variableName: 'nome',
          expectedType: 'text',
          placeholder: 'Aguardando o cliente digitar o nome...',
        },
      },
      {
        id: 'node_nice_meet',
        type: 'send_text',
        position: { x: 980, y: 150 },
        data: {
          label: 'Saudação Personalizada',
          type: 'send_text',
          text: 'Prazer em falar com você, *{{nome}}*! 😊\n\nEm breve um de nossos especialistas dará continuidade ao atendimento.',
        },
      },
    ],
    edges: [
      { id: 'e1', source: 'node_start', target: 'node_welcome_msg' },
      { id: 'e2', source: 'node_welcome_msg', target: 'node_wait_name' },
      { id: 'e3', source: 'node_wait_name', target: 'node_nice_meet' },
    ],
  };
}

function isFakeMockAccount(acc: any): boolean {
  if (!acc) return true;
  if (acc.phoneNumberId === '10394857281920') return true;
  if (
    acc.id === 'acc_default' &&
    (!acc.phoneNumberId || acc.phoneNumberId === '10394857281920') &&
    (!acc.accessToken || acc.phoneNumber === '+55 11 98765-4321')
  ) {
    return true;
  }
  return false;
}

class WorkspaceManager {
  private states: Map<string, WorkspaceState> = new Map();
  private registry: WorkspaceRegistryEntry[] = [];

  constructor() {
    this.loadRegistry();
    // Migrate legacy root data files to workspaces/default on first boot
    this.migrateLegacyDefaultIfNeeded();
    // Preload default workspace
    this.getWorkspace('default');
  }

  private loadRegistry() {
    if (fs.existsSync(REGISTRY_FILE)) {
      try {
        this.registry = JSON.parse(fs.readFileSync(REGISTRY_FILE, 'utf-8'));
      } catch (err) {
        console.error('Error reading workspaces.json:', err);
        this.registry = [];
      }
    }
    if (!this.registry.some((r) => r.slug === 'default')) {
      this.registry.unshift({
        slug: 'default',
        name: 'Principal',
        description: 'Ambiente principal (URL /)',
        isDefault: true,
        isPrivate: false,
        createdAt: new Date().toISOString(),
      });
      this.saveRegistry();
    }
  }

  private saveRegistry() {
    try {
      fs.writeFileSync(REGISTRY_FILE, JSON.stringify(this.registry, null, 2));
    } catch (err) {
      console.error('Error saving workspaces.json:', err);
    }
  }

  private migrateLegacyDefaultIfNeeded() {
    const defaultDir = path.join(WORKSPACES_DIR, 'default');
    if (!fs.existsSync(defaultDir)) {
      fs.mkdirSync(defaultDir, { recursive: true });
    }

    const files = [
      'meta_config.json',
      'flow.json',
      'sessions.json',
      'api_logs.json',
      'whatsapp_accounts.json',
      'mongo_config.json',
      'r2_config.json',
    ];

    for (const f of files) {
      const legacy = path.join(DATA_DIR, f);
      const target = path.join(defaultDir, f);
      if (fs.existsSync(legacy) && !fs.existsSync(target)) {
        try {
          fs.copyFileSync(legacy, target);
        } catch (err) {
          console.error(`Error migrating ${f}:`, err);
        }
      }
    }
  }

  public getRegistry(): WorkspaceRegistryEntry[] {
    return this.registry;
  }

  public getRegistryEntry(slug: string): WorkspaceRegistryEntry | undefined {
    const safe = sanitizeSlug(slug);
    return this.registry.find((r) => r.slug === safe);
  }

  public registerWorkspace(entry: {
    slug: string;
    name: string;
    description?: string;
    isPrivate?: boolean;
  }): WorkspaceRegistryEntry {
    const existing = this.registry.find((r) => r.slug === entry.slug);
    if (existing) {
      existing.name = entry.name || existing.name;
      if (entry.description !== undefined) existing.description = entry.description;
      if (entry.isPrivate !== undefined) existing.isPrivate = entry.isPrivate;
      this.saveRegistry();
      return existing;
    }

    const created: WorkspaceRegistryEntry = {
      slug: entry.slug,
      name: entry.name.trim() || entry.slug,
      description: entry.description?.trim() || '',
      isDefault: false,
      isPrivate: Boolean(entry.isPrivate),
      createdAt: new Date().toISOString(),
    };
    this.registry.push(created);
    this.saveRegistry();
    // Ensure its isolated directory and files are initialized
    this.getWorkspace(created.slug);
    return created;
  }

  public getAllKnownSlugs(): string[] {
    const set = new Set<string>(['default']);
    for (const r of this.registry) set.add(r.slug);
    if (fs.existsSync(WORKSPACES_DIR)) {
      for (const entry of fs.readdirSync(WORKSPACES_DIR, { withFileTypes: true })) {
        if (entry.isDirectory()) {
          set.add(sanitizeSlug(entry.name));
        }
      }
    }
    return Array.from(set);
  }

  public getWorkspace(rawSlug?: string): WorkspaceState {
    const slug = sanitizeSlug(rawSlug);
    const existing = this.states.get(slug);
    if (existing) return existing;

    const dir = path.join(WORKSPACES_DIR, slug);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }

    const configFile = path.join(dir, 'meta_config.json');
    const flowFile = path.join(dir, 'flow.json');
    const sessionsFile = path.join(dir, 'sessions.json');
    const logsFile = path.join(dir, 'api_logs.json');
    const accountsFile = path.join(dir, 'whatsapp_accounts.json');

    // Only default workspace reads process.env fallbacks
    let metaConfig: MetaConfigData = {
      phoneNumberId: slug === 'default' ? process.env.WHATSAPP_PHONE_NUMBER_ID || '' : '',
      accessToken: slug === 'default' ? process.env.WHATSAPP_ACCESS_TOKEN || '' : '',
      wabaId: slug === 'default' ? process.env.WHATSAPP_WABA_ID || '' : '',
      verifyToken:
        slug === 'default'
          ? process.env.WHATSAPP_VERIFY_TOKEN || 'fluxozap_webhook_secret_2026'
          : `fluxozap_${slug}_${Math.random().toString(36).substring(2, 8)}`,
      testPhoneNumber: '',
    };

    if (fs.existsSync(configFile)) {
      try {
        metaConfig = { ...metaConfig, ...JSON.parse(fs.readFileSync(configFile, 'utf-8')) };
      } catch (err) {
        console.error(`[WS:${slug}] Error reading meta_config.json:`, err);
      }
    } else {
      fs.writeFileSync(configFile, JSON.stringify(metaConfig, null, 2));
    }

    let currentFlow: any = createDefaultFlow();
    if (fs.existsSync(flowFile)) {
      try {
        currentFlow = JSON.parse(fs.readFileSync(flowFile, 'utf-8'));
      } catch (err) {
        console.error(`[WS:${slug}] Error reading flow.json:`, err);
      }
    }

    // Load WhatsApp accounts and strip out any legacy mock/fake 8765 account!
    let whatsappAccounts: WhatsAppAccount[] = [];
    if (fs.existsSync(accountsFile)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(accountsFile, 'utf-8'));
        if (Array.isArray(parsed)) {
          whatsappAccounts = parsed.filter((a) => !isFakeMockAccount(a));
          if (whatsappAccounts.length !== parsed.length) {
            fs.writeFileSync(accountsFile, JSON.stringify(whatsappAccounts, null, 2));
          }
        }
      } catch (err) {
        console.error(`[WS:${slug}] Error reading whatsapp_accounts.json:`, err);
      }
    }

    // If user HAS a real Meta Phone Number ID saved in metaConfig, ensure a real primary entry exists for it
    if (
      whatsappAccounts.length === 0 &&
      metaConfig.phoneNumberId &&
      metaConfig.phoneNumberId.trim() &&
      metaConfig.phoneNumberId.trim() !== '10394857281920'
    ) {
      whatsappAccounts = [
        {
          id: 'acc_meta_primary',
          name: metaConfig.verifiedName || 'Linha Meta Configurada',
          phoneNumber: metaConfig.displayPhoneNumber || '',
          verifiedName: metaConfig.verifiedName,
          qualityRating: metaConfig.qualityRating,
          phoneNumberId: metaConfig.phoneNumberId.trim(),
          wabaId: metaConfig.wabaId || '',
          accessToken: '',
          verifyToken: metaConfig.verifyToken,
          isDefault: true,
          isSyncedWithMeta: Boolean(metaConfig.displayPhoneNumber),
          lastSyncedAt: metaConfig.lastSyncedAt,
          color: 'emerald',
          flow: currentFlow,
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        },
      ];
      fs.writeFileSync(accountsFile, JSON.stringify(whatsappAccounts, null, 2));
    }

    const sessions = new Map<string, SessionData>();
    if (fs.existsSync(sessionsFile)) {
      try {
        const saved = JSON.parse(fs.readFileSync(sessionsFile, 'utf-8'));
        for (const [k, v] of Object.entries(saved)) {
          sessions.set(k, v as SessionData);
        }
      } catch (err) {
        console.error(`[WS:${slug}] Error reading sessions.json:`, err);
      }
    }

    let apiLogs: ApiLogEntry[] = [];
    if (fs.existsSync(logsFile)) {
      try {
        apiLogs = JSON.parse(fs.readFileSync(logsFile, 'utf-8'));
      } catch (err) {
        console.error(`[WS:${slug}] Error reading api_logs.json:`, err);
      }
    }

    const xpagConfig = loadXpagConfig(dir);
    const xpagPayments = loadXpagPayments(dir);

    const state: WorkspaceState = {
      slug,
      dir,
      metaConfig,
      currentFlow,
      whatsappAccounts,
      sessions,
      apiLogs,
      xpagConfig,
      xpagPayments,
      saveMetaConfig: () => {
        try {
          fs.writeFileSync(configFile, JSON.stringify(state.metaConfig, null, 2));
        } catch (err) {
          console.error(`[WS:${slug}] Error saving meta_config.json:`, err);
        }
      },
      saveFlow: () => {
        try {
          fs.writeFileSync(flowFile, JSON.stringify(state.currentFlow, null, 2));
        } catch (err) {
          console.error(`[WS:${slug}] Error saving flow.json:`, err);
        }
      },
      saveAccounts: () => {
        try {
          fs.writeFileSync(accountsFile, JSON.stringify(state.whatsappAccounts, null, 2));
        } catch (err) {
          console.error(`[WS:${slug}] Error saving whatsapp_accounts.json:`, err);
        }
      },
      saveSessions: () => {
        try {
          const obj = Object.fromEntries(state.sessions);
          fs.writeFileSync(sessionsFile, JSON.stringify(obj, null, 2));
        } catch (err) {
          console.error(`[WS:${slug}] Error saving sessions.json:`, err);
        }
      },
      saveLogs: () => {
        try {
          fs.writeFileSync(logsFile, JSON.stringify(state.apiLogs.slice(0, 200), null, 2));
        } catch (err) {
          console.error(`[WS:${slug}] Error saving api_logs.json:`, err);
        }
      },
      saveXpagConfigFile: () => saveXpagConfig(dir, state.xpagConfig),
      saveXpagPaymentsFile: () => saveXpagPayments(dir, state.xpagPayments),
    };

    // Ensure registry tracks auto-created workspaces from direct URL access
    if (slug !== 'default' && !this.registry.some((r) => r.slug === slug)) {
      this.registry.push({
        slug,
        name: slug,
        description: 'Workspace isolado criado pela URL',
        isDefault: false,
        isPrivate: true,
        createdAt: new Date().toISOString(),
      });
      this.saveRegistry();
    }

    this.states.set(slug, state);
    return state;
  }

  public findWorkspaceByPhoneNumberId(
    phoneNumberId?: string
  ): { workspace: WorkspaceState; account?: WhatsAppAccount } | null {
    if (!phoneNumberId) return null;
    const target = String(phoneNumberId).trim();
    if (!target) return null;

    for (const slug of this.getAllKnownSlugs()) {
      const ws = this.getWorkspace(slug);
      const matchedAcc = ws.whatsappAccounts.find((a) => a.phoneNumberId === target);
      if (matchedAcc) {
        return { workspace: ws, account: matchedAcc };
      }
      if (ws.metaConfig.phoneNumberId === target) {
        return { workspace: ws, account: ws.whatsappAccounts.find((a) => a.isDefault) || ws.whatsappAccounts[0] };
      }
    }
    return null;
  }

  public findWorkspaceByVerifyToken(token?: string): WorkspaceState | null {
    if (!token) return null;
    for (const slug of this.getAllKnownSlugs()) {
      const ws = this.getWorkspace(slug);
      if (ws.metaConfig.verifyToken === token) return ws;
      if (ws.whatsappAccounts.some((a) => a.verifyToken === token)) return ws;
    }
    return null;
  }

  public findWorkspaceByXpagPayment(
    paymentIdOrRef?: string
  ): { workspace: WorkspaceState; paymentIndex: number } | null {
    if (!paymentIdOrRef) return null;
    for (const slug of this.getAllKnownSlugs()) {
      const ws = this.getWorkspace(slug);
      ws.xpagPayments = loadXpagPayments(ws.dir);
      const idx = ws.xpagPayments.findIndex(
        (p) => p.id === paymentIdOrRef || p.externalRef === paymentIdOrRef
      );
      if (idx >= 0) {
        return { workspace: ws, paymentIndex: idx };
      }
    }
    return null;
  }

  public upsertMetaSyncedAccount(
    ws: WorkspaceState,
    info: {
      phoneNumberId: string;
      wabaId?: string;
      accessToken?: string;
      displayPhoneNumber?: string;
      verifiedName?: string;
      qualityRating?: string;
    }
  ): WhatsAppAccount {
    const cleanId = info.phoneNumberId.trim();
    const now = new Date().toISOString();

    let existing = ws.whatsappAccounts.find((a) => a.phoneNumberId === cleanId);
    if (!existing) {
      // Remove any old auto-synced primary account if user replaced the Phone Number ID in Meta settings
      const oldPrimaryIdx = ws.whatsappAccounts.findIndex((a) => a.id === 'acc_meta_primary');
      if (oldPrimaryIdx >= 0) {
        existing = ws.whatsappAccounts[oldPrimaryIdx];
        existing.phoneNumberId = cleanId;
      }
    }

    if (existing) {
      existing.phoneNumberId = cleanId;
      if (info.displayPhoneNumber) existing.phoneNumber = info.displayPhoneNumber;
      if (info.verifiedName) {
        existing.verifiedName = info.verifiedName;
        if (!existing.name || existing.name === 'Linha Meta Configurada') {
          existing.name = info.verifiedName;
        }
      }
      if (info.qualityRating) existing.qualityRating = info.qualityRating;
      if (info.wabaId !== undefined) existing.wabaId = info.wabaId;
      if (info.accessToken) existing.accessToken = info.accessToken;
      existing.isSyncedWithMeta = Boolean(info.displayPhoneNumber);
      existing.lastSyncedAt = info.displayPhoneNumber ? now : existing.lastSyncedAt;
      existing.updatedAt = now;
      ws.saveAccounts();
      return existing;
    }

    const newAcc: WhatsAppAccount = {
      id: ws.whatsappAccounts.length === 0 ? 'acc_meta_primary' : `acc_${Date.now()}`,
      name: info.verifiedName || info.displayPhoneNumber || `Número ${cleanId.slice(-4)}`,
      phoneNumber: info.displayPhoneNumber || '',
      verifiedName: info.verifiedName,
      qualityRating: info.qualityRating,
      phoneNumberId: cleanId,
      wabaId: info.wabaId || ws.metaConfig.wabaId || '',
      accessToken: info.accessToken || '',
      verifyToken: ws.metaConfig.verifyToken,
      isDefault: ws.whatsappAccounts.length === 0,
      isSyncedWithMeta: Boolean(info.displayPhoneNumber),
      lastSyncedAt: info.displayPhoneNumber ? now : undefined,
      color: 'emerald',
      flow: JSON.parse(JSON.stringify(ws.currentFlow)),
      createdAt: now,
      updatedAt: now,
    };

    ws.whatsappAccounts.push(newAcc);
    ws.saveAccounts();
    return newAcc;
  }
}

export const workspaceManager = new WorkspaceManager();
export default workspaceManager;
