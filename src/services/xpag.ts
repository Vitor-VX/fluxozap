import fs from 'fs';
import path from 'path';
import { XpagConfig, XpagPayment } from '../types/flow';

export const DEFAULT_XPAG_CONFIG: XpagConfig = {
  environment: 'sandbox',
  baseUrl: 'https://api.xpag.global',
  chargeEndpoint: '/v1/charges',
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

export function loadXpagConfig(dir: string): XpagConfig {
  const file = path.join(dir, 'xpag_config.json');
  if (fs.existsSync(file)) {
    try {
      const saved = JSON.parse(fs.readFileSync(file, 'utf-8'));
      return { ...DEFAULT_XPAG_CONFIG, ...saved };
    } catch (err) {
      console.error('Error loading xpag_config.json:', err);
    }
  }
  return { ...DEFAULT_XPAG_CONFIG };
}

export function saveXpagConfig(dir: string, config: XpagConfig): void {
  const file = path.join(dir, 'xpag_config.json');
  fs.writeFileSync(file, JSON.stringify(config, null, 2));
}

export function getPublicXpagConfig(config: XpagConfig) {
  const mask = (v?: string) => {
    if (!v) return '';
    if (v.length <= 8) return '••••••••';
    return `${v.substring(0, 4)}••••••••${v.slice(-4)}`;
  };
  return {
    ...config,
    apiKey: '',
    secretKey: '',
    webhookSecret: '',
    hasApiKey: Boolean(config.apiKey),
    hasSecretKey: Boolean(config.secretKey),
    hasWebhookSecret: Boolean(config.webhookSecret),
    maskedApiKey: mask(config.apiKey),
    maskedSecretKey: mask(config.secretKey),
    maskedWebhookSecret: mask(config.webhookSecret),
    isConfigured: Boolean(config.apiKey && config.baseUrl),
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

  // Sandbox / Simulator mode (clearly flagged, no real money charge)
  const useSandbox = config.environment === 'sandbox' || Boolean(input.isSimulator) || !config.apiKey;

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
      expiresAt,
      createdAt: now.toISOString(),
      updatedAt: now.toISOString(),
      nodeId: input.nodeId,
      paidConfirmationMessage: input.paidConfirmationMessage || config.paidConfirmationMessage,
      rawResponse: {
        sandbox: true,
        note: !config.apiKey
          ? 'Modo simulação ativo pois a API Key da Xpag Global ainda não foi configurada.'
          : 'Modo Sandbox selecionado nas configurações da Xpag Global.',
      },
    };

    const existing = loadXpagPayments(workspaceDir);
    existing.unshift(payment);
    saveXpagPayments(workspaceDir, existing);
    return { success: true, payment, rawResponse: payment.rawResponse };
  }

  // Real Xpag Global API call
  try {
    const base = config.baseUrl.replace(/\/+$/, '');
    const ep = config.chargeEndpoint.startsWith('/') ? config.chargeEndpoint : `/${config.chargeEndpoint}`;
    const url = `${base}${ep}`;

    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${config.apiKey}`,
      'X-API-Key': config.apiKey,
    };
    if (config.secretKey) {
      headers['X-Secret-Key'] = config.secretKey;
    }

    const payload = {
      external_reference: externalRef,
      amount: Number(amount.toFixed(2)),
      currency: config.defaultCurrency || 'MXN',
      payment_method: input.method.toLowerCase(),
      description: input.description || 'Pago vía WhatsApp',
      expires_at: expiresAt,
      notification_url: webhookCallbackUrl,
      customer: {
        name: input.customerName || 'Cliente WhatsApp',
        email: input.customerEmail || undefined,
        phone: input.phoneNumber,
      },
    };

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
    const payment: XpagPayment = {
      id: String(body?.id || body?.charge_id || body?.transaction_id || externalRef),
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
        body?.reference ||
        body?.oxxo?.reference ||
        body?.spei?.reference ||
        body?.payment_details?.reference ||
        body?.barcode ||
        externalRef,
      barcode: body?.barcode || body?.oxxo?.barcode || undefined,
      barcodeUrl: body?.barcode_url || body?.oxxo?.barcode_url || undefined,
      voucherUrl:
        body?.voucher_url ||
        body?.ticket_url ||
        body?.payment_url ||
        body?.oxxo?.voucher_url ||
        body?.checkout_url ||
        undefined,
      expiresAt: body?.expires_at || expiresAt,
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
