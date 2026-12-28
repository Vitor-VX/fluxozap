export type NodeType =
  | 'start'
  | 'send_text'
  | 'send_image'
  | 'send_document'
  | 'send_audio'
  | 'send_video'
  | 'wait_reply'
  | 'condition'
  | 'delay'
  | 'xpag_payment'
  | 'end';

export interface WorkspaceInfo {
  slug: string;
  name: string;
  description?: string;
  isDefault?: boolean;
  isPrivate?: boolean;
  url: string;
  webhookUrl: string;
  xpagWebhookUrl: string;
  createdAt: string;
}

export interface XpagConfig {
  environment: 'sandbox' | 'production';
  baseUrl: string;
  chargeEndpoint?: string;
  // XPag's native credential pair. The apiKey/secretKey fields remain optional
  // for reading old workspace files created by the previous adapter.
  clientId?: string;
  clientSecret?: string;
  enabled?: boolean;
  apiKey?: string;
  secretKey?: string;
  webhookSecret?: string;
  defaultCurrency: 'MXN';
  speiExpirationHours: number;
  oxxoExpirationHours: number;
  autoNotifyWhatsapp: boolean;
  paidConfirmationMessage: string;
}

export interface XpagPayment {
  id: string;
  externalRef: string;
  workspaceSlug: string;
  phoneNumber: string;
  accountId?: string;
  method: 'SPEI' | 'OXXO';
  amount: number;
  currency: 'MXN';
  description: string;
  customerName?: string;
  customerEmail?: string;
  status: 'pending' | 'paid' | 'expired' | 'failed';
  environment: 'sandbox' | 'production';
  // SPEI details
  clabe?: string;
  bankName?: string;
  beneficiary?: string;
  // OXXO details
  reference?: string;
  barcode?: string;
  barcodeUrl?: string;
  voucherUrl?: string;
  expiresAt?: string;
  paidAt?: string;
  createdAt: string;
  updatedAt: string;
  nodeId?: string;
  paidConfirmationMessage?: string;
  rawResponse?: any;
}

export interface WhatsAppAccount {
  id: string; // ex: "acc_principal", "acc_vendas_2"
  name: string; // ex: "Comercial / Vendas"
  phoneNumber: string; // Obtido diretamente da Meta API (display_phone_number)
  verifiedName?: string; // Nome verificado na Meta
  qualityRating?: string; // GREEN, YELLOW, RED
  phoneNumberId: string; // Legacy Meta ID or UazAPI instance ID
  wabaId?: string; // WhatsApp Business Account ID
  accessToken?: string; // Token específico (ou usa o global do workspace)
  provider?: 'uazapi' | 'meta';
  uazapiInstanceId?: string;
  uazapiToken?: string;
  connectionStatus?: string;
  hasInstanceToken?: boolean;
  verifyToken?: string;
  isDefault?: boolean;
  isSyncedWithMeta?: boolean;
  lastSyncedAt?: string;
  color?: string; // Cor temática para crachá (emerald, blue, purple, amber, indigo, etc.)
  flow?: FlowDefinition; // Fluxo exclusivo deste número de WhatsApp
  createdAt: string;
  updatedAt: string;
}

export interface ApiCostAnalytics {
  totalSpendUsd: number;
  totalSpendBrl: number;
  exchangeRateBrl: number; // ex: 5.65
  totalConversations: number;
  freeTierLimit: number; // 1000 free per month
  freeTierUsed: number;
  freeTierRemaining: number;
  adsFreeWindowsCount: number; // 72h free windows from Meta Ads
  adsFreeSavingsUsd: number; // money saved by 72h Meta Ads window
  adsFreeSavingsBrl: number;
  breakdown: {
    marketing: { count: number; costUsd: number; costBrl: number; unitPriceUsd: number };
    utility: { count: number; costUsd: number; costBrl: number; unitPriceUsd: number };
    authentication: { count: number; costUsd: number; costBrl: number; unitPriceUsd: number };
    service: { count: number; costUsd: number; costBrl: number; unitPriceUsd: number };
    freeTier: { count: number; costUsd: number; costBrl: number };
    ads72h: { count: number; costUsd: number; costBrl: number };
  };
  byAccount: Array<{
    accountId: string;
    accountName: string;
    phoneNumber: string;
    conversationsCount: number;
    messagesCount: number;
    estimatedCostUsd: number;
    estimatedCostBrl: number;
  }>;
  recentBilledConversations: Array<{
    id: string;
    phoneNumber: string;
    accountName: string;
    category: 'marketing' | 'utility' | 'authentication' | 'service' | 'free_ads' | 'free_tier';
    costUsd: number;
    costBrl: number;
    windowType: '24h_standard' | '72h_ads';
    openedAt: string;
    expiresAt: string;
    isAd: boolean;
  }>;
}

export interface FlowNodeData {
  label: string;
  type: NodeType;

  // Start node trigger configuration
  triggerType?: 'all' | 'exact' | 'contains';
  triggerKeywords?: string[]; // ex: ["Olá, quero saber mais informações"]
  triggerDescription?: string;

  // Text node properties
  text?: string;
  
  // Media node properties
  mediaUrl?: string;
  caption?: string;
  filename?: string;

  // Wait reply node properties
  variableName?: string;
  expectedType?: 'text' | 'number' | 'email';
  placeholder?: string;
  waitReplyTimeoutEnabled?: boolean;
  waitReplyTimeoutValue?: number;
  waitReplyTimeoutUnit?: 'seconds' | 'minutes' | 'hours' | 'days' | 'months';

  // Condition node properties
  conditionVariable?: string;
  conditionOperator?: 'equals' | 'contains' | 'starts_with' | 'not_empty';
  conditionValue?: string;

  // Delay node properties
  delaySeconds?: number;
  delayMode?: 'duration' | 'until';
  delayValue?: number;
  delayUnit?: 'seconds' | 'minutes' | 'hours' | 'days' | 'months';
  delayUntil?: string;

  // Durable delay before the next block (available on message/media/condition/payment blocks)
  nextDelayEnabled?: boolean;
  nextDelayValue?: number;
  nextDelayUnit?: 'seconds' | 'minutes' | 'hours' | 'days' | 'months';

  // Xpag Global Mexico payment properties
  xpagMethod?: 'SPEI' | 'OXXO' | 'variable';
  xpagMethodVariable?: string;
  xpagAmount?: string; // ex: "499.00" or "{{valor}}"
  xpagDescription?: string;
  xpagSpeiMessage?: string;
  xpagOxxoMessage?: string;
  xpagPaidMessage?: string;
  xpagEmailVariable?: string;

  // Index signature for React Flow compatibility
  [key: string]: any;
}

export interface MetaConfig {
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

export interface UazapiConfig {
  serverUrl: string;
  adminToken?: string;
  hasAdminToken?: boolean;
  maskedAdminToken?: string;
  isConfigured?: boolean;
}

export interface R2Config {
  accountId: string;
  accessKeyId: string;
  secretAccessKey: string;
  bucketName: string;
  publicUrl: string; // ex: https://pub-xxx.r2.dev or custom domain
}

export interface ReferralData {
  isFromAd: boolean;
  sourceType?: 'ad' | 'post';
  sourceId?: string; // ad_id / post_id
  sourceUrl?: string;
  headline?: string;
  body?: string;
  mediaType?: string;
  imageUrl?: string;
  videoUrl?: string;
  receivedAt: string;
}

export interface ChatMessage {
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
  status?: 'sent' | 'delivered' | 'read' | 'failed';
  replyTo?: {
    id?: string;
    sender: 'bot' | 'user' | 'agent' | 'system';
    type: string;
    content: string;
  };
}

export interface UserSession {
  phoneNumber: string;
  name?: string;
  accountId?: string; // ID da instância/número WhatsApp (ex: acc_vendas)
  accountPhoneNumberId?: string; // Phone Number ID da Meta
  activeFlowId: string;
  currentNodeId: string | null;
  waitingForInput: boolean;
  waitingVariableName?: string;
  variables: Record<string, string>;
  history: ChatMessage[];
  updatedAt: string;
  createdAt: string;

  // 24h vs 72h WhatsApp Customer Service Window Logic
  lastCustomerMessageAt?: string;
  windowExpiresAt?: string;
  windowType?: '24h_standard' | '72h_ads';
  isWindowOpen?: boolean;

  // Meta / Facebook Ads Referral Tracking
  referral?: ReferralData;

  // Bot management
  botPaused?: boolean; // Human agent paused the automated bot
  isBlocked?: boolean;
  flowCompleted?: boolean;
  status?: 'active' | 'paused' | 'completed' | 'archived';

  // Auto deletion rule (in days, e.g. 7 days)
  autoDeleteDays?: number;
  autoDeleteAt?: string;
}

export interface FlowDefinition {
  id: string;
  name: string;
  description: string;
  triggerType?: 'all' | 'exact' | 'contains';
  triggerKeywords?: string[];
  nodes: any[];
  edges: any[];
  updatedAt: string;
}

export interface ApiLogEntry {
  id: string;
  timestamp: string;
  type: 'outgoing_message' | 'incoming_webhook' | 'connection_test' | 'error';
  direction: 'outbound' | 'inbound';
  endpoint: string;
  recipient?: string;
  sender?: string;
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

export interface MongoStatus {
  status: 'connected' | 'connecting' | 'disconnected' | 'error';
  uriConfigured: boolean;
  maskedUri: string;
  databaseName?: string;
  host?: string;
  pingMs?: number;
  documentsCount?: number;
  collections?: string[];
  collectionCounts?: Record<string, number>;
  modelName: string;
  workspaceSlug?: string;
  error?: string;
  lastConnectedAt?: string;
}
