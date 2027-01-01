import fs from 'fs';
import path from 'path';
import { XpagConfig, XpagPayment } from '../types/flow';

export const DEFAULT_XPAG_CONFIG: XpagConfig = {
  environment: process.env.XPAG_ENVIRONMENT === 'production' ? 'production' : 'sandbox',
  baseUrl: process.env.XPAG_BASE_URL || 'https://api.xpag.global',
  chargeEndpoint: '/cashin',
  clientId: process.env.XPAG_CLIENT_ID || '',
  clientSecret: process.env.XPAG_CLIENT_SECRET || '',
  enabled: process.env.XPAG_ENABLED === 'true',
  apiKey: '',
  secretKey: '',
  webhookSecret: '',
  defaultCurrency: 'MXN',
  speiExpirationHours: 24,
  oxxoExpirationHours: 72,
  autoNotifyWhatsapp: true,
  paidConfirmationMessage:
    '✅ *¡Pago confirmado!* Recibimos tu pago por *{{valor}} MXN* (Ref: {{referencia}}). ¡Gracias por tu compra! En breve continuamos con tu atención.',
};

export interface CreateChargeInput {
  workspaceSlug: string;
  phoneNumber: string;
  accountId?: string;
  method: 'SPEI' | 'OXXO';
  amount: number;
  description: string;
  customerName?: string;
  customerEmail?: string;
  nodeId?: string;
  paidConfirmationMessage?: string;
  isSimulator?: boolean;
}

/**
 * The previous adapter persisted /v1/charges, but XPag's native contract is
 * POST /cashin. Normalize old workspace files at load time so an upgrade does
 * not keep sending payments to the removed legacy route.
 */
export function normalizeXpagConfig(config: Partial<XpagConfig> = {}): XpagConfig {
  const configuredEndpoint = String(config.chargeEndpoint || '').trim();
  const chargeEndpoint =
    !configuredEndpoint || configuredEndpoint.replace(/^\/+/, '') === 'v1/charges'
      ? '/cashin'
      : (configuredEndpoint.startsWith('/') ? configuredEndpoint : `/${configuredEndpoint}`);

  return {
    ...DEFAULT_XPAG_CONFIG,
    ...config,
    chargeEndpoint,
  };
}

export function loadXpagConfig(dir: string): XpagConfig {
  const file = path.join(dir, 'xpag_config.json');
  if (fs.existsSync(file)) {
    try {
      const saved = JSON.parse(fs.readFileSync(file, 'utf-8'));
      return normalizeXpagConfig(saved);
    } catch (err) {
      console.error('Error loading xpag_config.json:', err);
    }
  }
  return normalizeXpagConfig();
}

export function saveXpagConfig(dir: string, config: XpagConfig): void {
  const file = path.join(dir, 'xpag_config.json');
  fs.writeFileSync(file, JSON.stringify(normalizeXpagConfig(config), null, 2));
}

export function getPublicXpagConfig(config: XpagConfig) {
  const mask = (v?: string) => {
    if (!v) return '';
    if (v.length <= 8) return '••••••••';
    return `${v.substring(0, 4)}••••••••${v.slice(-4)}`;
  };
  return {
    ...config,
    clientId: config.clientId || config.apiKey || '',
    clientSecret: '',
    apiKey: '',
    secretKey: '',
    webhookSecret: '',
    hasApiKey: Boolean(config.apiKey),
    hasSecretKey: Boolean(config.secretKey),
    hasClientSecret: Boolean(config.clientSecret || config.secretKey),
    maskedClientSecret: mask(config.clientSecret || config.secretKey),
    hasWebhookSecret: Boolean(config.webhookSecret),
    maskedApiKey: mask(config.apiKey),
    maskedSecretKey: mask(config.secretKey),
    maskedWebhookSecret: mask(config.webhookSecret),
    isConfigured: Boolean((config.clientId || config.apiKey) && (config.clientSecret || config.secretKey) && config.baseUrl),
  };
}

export function loadXpagPayments(dir: string): XpagPayment[] {
  const file = path.join(dir, 'xpag_payments.json');
  if (fs.existsSync(file)) {
    try {
      return JSON.parse(fs.readFileSync(file, 'utf-8'));
    } catch (err) {
      console.error('Error loading xpag_payments.json:', err);
    }
  }
  return [];
}

export function saveXpagPayments(dir: string, payments: XpagPayment[]): void {
  const file = path.join(dir, 'xpag_payments.json');
  fs.writeFileSync(file, JSON.stringify(payments.slice(0, 500), null, 2));
}

export async function testXpagConnection(config: XpagConfig): Promise<{ success: boolean; data?: any; error?: string }> {
  const clientId = String(config.clientId || config.apiKey || '').trim();
  const clientSecret = String(config.clientSecret || config.secretKey || '').trim();
  if (!clientId || !clientSecret) {
    return { success: false, error: 'Informe Client ID e Client Secret da XPag.' };
  }
  try {
    const base = String(config.baseUrl || 'https://api.xpag.global').replace(/\/+$/, '');
    const response = await fetch(`${base}/balance`, {
      method: 'GET',
      headers: {
        'Content-Type': 'application/json',
        'X-Client-Id': clientId,
        'X-Client-Secret': clientSecret,
      },
      signal: AbortSignal.timeout(20000),
    });
    const raw = await response.text();
    let data: any;
    try { data = JSON.parse(raw); } catch { data = { raw }; }
    if (!response.ok || data?.ok === false) {
      return { success: false, error: data?.error || data?.message || `XPag respondeu HTTP ${response.status}`, data } as any;
    }
    return { success: true, data };
  } catch (error: any) {
    return { success: false, error: error?.message || 'Falha ao conectar à XPag.' };
  }
}

function generateMockClabe(): string {
  // 18-digit clearly labeled sandbox SPEI CLABE starting with 646 (STP sandbox pattern)
  let digits = '646180';
  for (let i = 0; i < 12; i++) {
    digits += Math.floor(Math.random() * 10).toString();
  }
  return digits;
}

function generateMockOxxoReference(): string {
  let digits = '9300';
  for (let i = 0; i < 10; i++) {
    digits += Math.floor(Math.random() * 10).toString();
  }
  return digits;
}

export function formatExpirationDate(iso?: string): string {
  if (!iso) return '';
  try {
    return new Date(iso).toLocaleString('es-MX', {
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return iso;
  }
}

export async function createXpagCharge(
  workspaceDir: string,
  config: XpagConfig,
  input: CreateChargeInput,
  webhookCallbackUrl: string
): Promise<{ success: boolean; payment?: XpagPayment; error?: string; rawResponse?: any }> {
  const now = new Date();
  const amount = Number(input.amount);
  if (!Number.isFinite(amount) || amount <= 0) {
    return { success: false, error: 'Valor inválido para cobrança Xpag Global (informe um valor maior que 0 em MXN).' };
  }

  const externalRef = `xp_${input.workspaceSlug}_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`;
  const expHours =
    input.method === 'SPEI' ? config.speiExpirationHours || 24 : config.oxxoExpirationHours || 72;
  const expiresAt = new Date(now.getTime() + expHours * 60 * 60 * 1000).toISOString();

  if (input.method === 'OXXO' && (amount < 10 || amount > 10000)) {
    return { success: false, error: 'OXXO aceita cobranças entre 10 e 10.000 MXN.' };
  }

  // Sandbox / Simulator mode (clearly flagged, no real money charge)
  // Sandbox credentials call the same /cashin contract. Only simulator
  // requests are local mocks; live funnel executions must reach XPag.
  const useSandbox = Boolean(input.isSimulator);

  if (useSandbox) {
    const payment: XpagPayment = {
      id: `sim_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
      externalRef,
      workspaceSlug: input.workspaceSlug,
      phoneNumber: input.phoneNumber,
      accountId: input.accountId,
      method: input.method,
      amount: Number(amount.toFixed(2)),
      currency: 'MXN',
      description: input.description || 'Pago vía WhatsApp',
      customerName: input.customerName,
      customerEmail: input.customerEmail,
      status: 'pending',
      environment: 'sandbox',
      clabe: input.method === 'SPEI' ? generateMockClabe() : undefined,
      bankName: input.method === 'SPEI' ? 'STP (SANDBOX)' : undefined,
      beneficiary: input.method === 'SPEI' ? 'Xpag Global Demo MX' : undefined,
      reference: generateMockOxxoReference(),
      voucherUrl:
        input.method === 'OXXO'
          ? `https://sandbox.xpag.global/oxxo/voucher/${externalRef}`
          : undefined,
      barcodeUrl:
        input.method === 'OXXO'
          ? `https://sandbox.xpag.global/oxxo/barcode/${externalRef}.png`
          : undefined,
      expiresAt,
      createdAt: now.toISOString(),
      updatedAt: now.toISOString(),
      nodeId: input.nodeId,
      paidConfirmationMessage: input.paidConfirmationMessage || config.paidConfirmationMessage,
      rawResponse: {
        sandbox: true,
        note: !(config.clientId || config.apiKey)
          ? 'Modo simulação ativo pois o Client ID da XPag ainda não foi configurado.'
          : 'Modo Sandbox selecionado nas configurações da Xpag Global.',
      },
    };

    const existing = loadXpagPayments(workspaceDir);
    existing.unshift(payment);
    saveXpagPayments(workspaceDir, existing);
    return { success: true, payment, rawResponse: payment.rawResponse };
  }

  // XPag Global native API call (/cashin + Client ID/Client Secret headers)
  try {
    const base = config.baseUrl.replace(/\/+$/, '');
    const endpoint = normalizeXpagConfig(config).chargeEndpoint || '/cashin';
    const ep = endpoint.startsWith('/') ? endpoint : `/${endpoint}`;
    const url = `${base}${ep}`;

    const clientId = String(config.clientId || config.apiKey || '').trim();
    const clientSecret = String(config.clientSecret || config.secretKey || '').trim();
    if (!clientId || !clientSecret) {
      return { success: false, error: 'Credenciais XPag ausentes. Informe Client ID e Client Secret.' };
    }

    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      'X-Client-Id': clientId,
      'X-Client-Secret': clientSecret,
    };

    const payload: Record<string, any> = {
      external_id: externalRef,
      amount: Number(amount.toFixed(2)),
      currency: input.method === 'SPEI' ? 'MXN' : config.defaultCurrency || 'MXN',
      webhook_url: webhookCallbackUrl,
    };
    if (input.method === 'OXXO') {
      payload.method = 'OXXO';
      payload.generateCheckout = false;
      if (input.customerName || input.customerEmail) {
        payload.payerData = {
          ...(input.customerName ? { name: input.customerName } : {}),
          ...(input.customerEmail ? { email: input.customerEmail } : {}),
        };
      }
      if (input.description) payload.description = input.description;
    } else {
      if (input.description) payload.description = input.description;
      if (input.customerName) payload.name = input.customerName;
      if (input.customerEmail) payload.email = input.customerEmail;
    }

    const response = await fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
    });

    const rawText = await response.text();
    let data: any;
    try {
      data = JSON.parse(rawText);
    } catch {
      data = { raw: rawText };
    }

    if (!response.ok) {
      const errMsg =
        data?.message || data?.error?.message || data?.error || `Xpag Global retornou HTTP ${response.status}`;
      return { success: false, error: errMsg, rawResponse: data };
    }

    // Flexibly normalize common Xpag / LatAm gateway response fields
    const body = data?.data || data;
    const payeeData = body?.payee_data || body?.payeeData || {};
    const oxxoData = body?.oxxo || {};
    const isHttpUrl = (value: unknown): value is string =>
      typeof value === 'string' && /^https?:\/\//i.test(value.trim());
    const oxxoReferenceCandidates = [
      payeeData?.reference,
      payeeData?.payment_reference,
      body?.reference,
      body?.payment_reference,
      oxxoData?.reference,
      body?.voucher_reference,
      body?.qr,
      body?.copy_paste,
      body?.copyPaste,
      body?.code,
      body?.barcode,
      payeeData?.barcode,
      oxxoData?.barcode,
    ];
    const numericOrTextReference = oxxoReferenceCandidates.find(
      (value) => value !== undefined && value !== null && String(value).trim() && !isHttpUrl(String(value))
    );
    // Some Spark/Muwe responses place the barcode image URL in `reference`,
    // even though XPag's public contract says it belongs in `barcode`.
    // Preserve that URL as the image field, never as the cashier code.
    const referenceUrl = oxxoReferenceCandidates.find((value) => isHttpUrl(String(value || '')));
    const barcodeValue =
      body?.barcode ||
      payeeData?.barcode ||
      payeeData?.barcode_url ||
      oxxoData?.barcode ||
      undefined;
    // For OXXO, `payee_data.reference` is the number the customer presents
    // at the cashier. `request_number` (usually pr_/oxxo_) is only XPag's
    // internal request identifier and must not be shown as the payment code.
    const customerReference = input.method === 'OXXO'
      ? numericOrTextReference
      : body?.reference || body?.request_number || payeeData?.reference || payeeData?.payment_reference;
    const payment: XpagPayment = {
      id: String(body?.id || body?.charge_id || body?.transaction_id || body?.external_id || externalRef),
      externalRef,
      workspaceSlug: input.workspaceSlug,
      phoneNumber: input.phoneNumber,
      accountId: input.accountId,
      method: input.method,
      amount: Number(amount.toFixed(2)),
      currency: 'MXN',
      description: input.description || 'Pago vía WhatsApp',
      customerName: input.customerName,
      customerEmail: input.customerEmail,
      status: 'pending',
      environment: 'production',
      clabe:
        body?.clabe ||
        body?.spei?.clabe ||
        body?.payment_details?.clabe ||
        body?.bank_account?.clabe ||
        undefined,
      bankName:
        body?.bank_name ||
        body?.spei?.bank_name ||
        body?.payment_details?.bank_name ||
        (input.method === 'SPEI' ? 'SPEI' : undefined),
      beneficiary: body?.beneficiary || body?.spei?.beneficiary || undefined,
      reference:
        input.method === 'OXXO'
          ? (customerReference || '')
          : (customerReference || body?.payment_reference || body?.request_number || body?.spei?.reference || body?.payment_details?.reference || barcodeValue || externalRef),
      barcode: barcodeValue,
      barcodeUrl:
        body?.barcode_url ||
        payeeData?.barcode_url ||
        (typeof barcodeValue === 'string' && /^https?:\/\//i.test(barcodeValue) ? barcodeValue : undefined) ||
        oxxoData?.barcode_url ||
        (input.method === 'OXXO' && isHttpUrl(String(referenceUrl || '')) ? String(referenceUrl) : undefined) ||
        body?.qr_url ||
        undefined,
      voucherUrl:
        body?.voucher_url ||
        body?.ticket_url ||
        body?.payment_url ||
        body?.checkout_url ||
        payeeData?.voucher_url ||
        payeeData?.ticket_url ||
        payeeData?.checkout_url ||
        oxxoData?.voucher_url ||
        body?.checkout_url ||
        undefined,
      expiresAt:
        body?.expires_at ||
        body?.expiresAt ||
        payeeData?.expires_at ||
        payeeData?.expiration_date ||
        expiresAt,
      createdAt: now.toISOString(),
      updatedAt: now.toISOString(),
      nodeId: input.nodeId,
      paidConfirmationMessage: input.paidConfirmationMessage || config.paidConfirmationMessage,
      rawResponse: data,
    };

    const existing = loadXpagPayments(workspaceDir);
    existing.unshift(payment);
    saveXpagPayments(workspaceDir, existing);

    return { success: true, payment, rawResponse: data };
  } catch (err: any) {
    return {
      success: false,
      error: `Falha ao conectar na API da Xpag Global: ${err.message || 'erro de rede'}`,
    };
  }
}
