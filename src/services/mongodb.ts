import mongoose, { Connection, Model } from 'mongoose';
import path from 'path';
import fs from 'fs';
import { fileURLToPath } from 'url';
import {
  ProjectConfig,
  FlowModel,
  SessionModel,
  WhatsAppAccountModel,
  ApiLogModel,
  XPagPaymentModel,
  FLUXOZAP_COLLECTIONS,
} from '../models/FluxoZap';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const DATA_DIR = path.resolve(__dirname, '../../data');
if (!fs.existsSync(DATA_DIR)) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}

const WORKSPACES_DIR = path.join(DATA_DIR, 'workspaces');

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

export interface WorkspaceSnapshotDocument {
  config: any;
  r2Config: any;
  flow: any;
  sessions: any[];
  logs: any[];
}

interface WorkspaceModels {
  projectConfig: Model<any>;
  flow: Model<any>;
  session: Model<any>;
  account: Model<any>;
  apiLog: Model<any>;
  xpagPayment: Model<any>;
}

interface WorkspaceMongoState {
  slug: string;
  uri: string;
  connection: Connection | null;
  models: WorkspaceModels | null;
  status: 'connected' | 'connecting' | 'disconnected' | 'error';
  lastError: string | null;
  lastConnectedAt: string | null;
  isInitializing: boolean;
}

function registerWorkspaceModels(conn: Connection): WorkspaceModels {
  return {
    projectConfig:
      (conn.models.FluxoZapProjectConfig as Model<any>) ||
      conn.model('FluxoZapProjectConfig', ProjectConfig.schema),
    flow:
      (conn.models.FluxoZapFlow as Model<any>) ||
      conn.model('FluxoZapFlow', FlowModel.schema),
    session:
      (conn.models.FluxoZapSession as Model<any>) ||
      conn.model('FluxoZapSession', SessionModel.schema),
    account:
      (conn.models.FluxoZapWhatsAppAccount as Model<any>) ||
      conn.model('FluxoZapWhatsAppAccount', WhatsAppAccountModel.schema),
    apiLog:
      (conn.models.FluxoZapApiLog as Model<any>) ||
      conn.model('FluxoZapApiLog', ApiLogModel.schema),
    xpagPayment:
      (conn.models.FluxoZapXPagPayment as Model<any>) ||
      conn.model('FluxoZapXPagPayment', XPagPaymentModel.schema),
  };
}

class MongoService {
  private states: Map<string, WorkspaceMongoState> = new Map();

  private getConfigFile(slug: string): string {
    const dir = path.join(WORKSPACES_DIR, slug);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    return path.join(dir, 'mongo_config.json');
  }

  private getState(slug: string = 'default'): WorkspaceMongoState {
    const safeSlug = slug || 'default';
    let state = this.states.get(safeSlug);
    if (!state) {
      state = {
        slug: safeSlug,
        uri: safeSlug === 'default' ? process.env.MONGODB_URI || '' : '',
        connection: null,
        models: null,
        status: 'disconnected',
        lastError: null,
        lastConnectedAt: null,
        isInitializing: false,
      };
      this.loadSavedConfig(state);
      this.states.set(safeSlug, state);
    }
    return state;
  }

  private loadSavedConfig(state: WorkspaceMongoState) {
    const cfgFile = this.getConfigFile(state.slug);
    const legacyFile = path.join(DATA_DIR, 'mongo_config.json');
    const source = fs.existsSync(cfgFile)
      ? cfgFile
      : state.slug === 'default' && fs.existsSync(legacyFile)
      ? legacyFile
      : null;

    if (source) {
      try {
        const saved = JSON.parse(fs.readFileSync(source, 'utf-8'));
        if (saved.uri && !state.uri) {
          state.uri = saved.uri;
        }
      } catch (err) {
        console.error(`[MongoDB:${state.slug}] Error reading mongo config file:`, err);
      }
    }
  }

  private saveMongoConfigFile(state: WorkspaceMongoState) {
    try {
      fs.writeFileSync(this.getConfigFile(state.slug), JSON.stringify({ uri: state.uri }, null, 2));
    } catch (err) {
      console.error(`[MongoDB:${state.slug}] Error saving mongo config:`, err);
    }
  }

  public getMaskedUri(uriToMask?: string, slug: string = 'default'): string {
    const target = uriToMask !== undefined ? uriToMask : this.getState(slug).uri;
    if (!target) return '';
    try {
      return target.replace(/:([^@/]+)@/, ':••••••••@');
    } catch {
      return 'mongodb+srv://••••••••';
    }
  }

  public async connect(
    customUri?: string,
    slug: string = 'default'
  ): Promise<{ success: boolean; message: string; status: MongoStatus }> {
    const state = this.getState(slug);
    const targetUri = customUri ? customUri.trim() : state.uri.trim();

    if (!targetUri) {
      state.status = 'disconnected';
      state.lastError = 'Nenhuma URI de conexão do MongoDB Atlas informada para este ambiente.';
      return {
        success: false,
        message: state.lastError,
        status: await this.getStatus(slug),
      };
    }

    state.uri = targetUri;
    this.saveMongoConfigFile(state);
    state.status = 'connecting';
    state.lastError = null;

    try {
      if (state.connection && state.connection.readyState !== 0) {
        await state.connection.close();
      }

      console.log(`[MongoDB Atlas:${state.slug}] Conectando ao cluster exclusivo...`);
      const startTime = Date.now();

      const conn = mongoose.createConnection(state.uri, {
        serverSelectionTimeoutMS: 8000,
        connectTimeoutMS: 10000,
      });

      await conn.asPromise();

      state.connection = conn;
      state.models = registerWorkspaceModels(conn);
      state.status = 'connected';
      state.lastConnectedAt = new Date().toISOString();

      const pingTime = Date.now() - startTime;
      console.log(`[MongoDB Atlas:${state.slug}] Conectado com sucesso em ${pingTime}ms!`);

      await this.ensureDefaultWhatsAppDocument(undefined, slug);

      return {
        success: true,
        message: `Conectado com sucesso ao MongoDB Atlas exclusivo deste ambiente (${state.slug})!`,
        status: await this.getStatus(slug),
      };
    } catch (err: any) {
      state.status = 'error';
      state.lastError = err.message || 'Falha ao conectar no cluster MongoDB Atlas.';
      console.error(`[MongoDB Atlas:${state.slug} Error]:`, err);

      return {
        success: false,
        message: state.lastError || 'Erro na conexão com MongoDB.',
        status: await this.getStatus(slug),
      };
    }
  }

  public async disconnect(
    slug: string = 'default'
  ): Promise<{ success: boolean; message: string; status: MongoStatus }> {
    const state = this.getState(slug);
    try {
      if (state.connection && state.connection.readyState !== 0) {
        await state.connection.close();
      }
      state.connection = null;
      state.models = null;
      state.status = 'disconnected';
      state.lastError = null;
      return {
        success: true,
        message: `Desconectado do MongoDB Atlas (${state.slug}).`,
        status: await this.getStatus(slug),
      };
    } catch (err: any) {
      return {
        success: false,
        message: err.message,
        status: await this.getStatus(slug),
      };
    }
  }

  public async getStatus(slug: string = 'default'): Promise<MongoStatus> {
    const state = this.getState(slug);
    const isConn = Boolean(state.connection && state.connection.readyState === 1 && state.models);
    let pingMs: number | undefined;
    let docCount: number | undefined;
    let collectionCounts: Record<string, number> | undefined;

    if (isConn && state.connection?.db && state.models) {
      try {
        const pingStart = Date.now();
        await state.connection.db.admin().ping();
        pingMs = Date.now() - pingStart;

        const [configs, flows, sessions, accounts, logs, payments] = await Promise.all([
          state.models.projectConfig.countDocuments(),
          state.models.flow.countDocuments(),
          state.models.session.countDocuments(),
          state.models.account.countDocuments(),
          state.models.apiLog.countDocuments(),
          state.models.xpagPayment.countDocuments(),
        ]);

        collectionCounts = {
          project_configs: configs,
          flows,
          sessions,
          whatsapp_accounts: accounts,
          api_logs: logs,
          xpag_payments: payments,
        };
        docCount = configs + flows + sessions + accounts + logs + payments;
      } catch (err) {
        console.error(`[MongoDB:${state.slug}] Error pinging Mongo:`, err);
      }
    }

    return {
      status: isConn ? 'connected' : state.status,
      uriConfigured: Boolean(state.uri),
      maskedUri: this.getMaskedUri(state.uri, slug),
      databaseName: state.connection?.db?.databaseName,
      host: state.connection?.host,
      pingMs,
      documentsCount: docCount,
      collections: FLUXOZAP_COLLECTIONS,
      collectionCounts,
      modelName: 'FluxoZap',
      workspaceSlug: state.slug,
      error: state.lastError || undefined,
      lastConnectedAt: state.lastConnectedAt || undefined,
    };
  }

  public isConnected(slug: string = 'default'): boolean {
    const state = this.getState(slug);
    return Boolean(state.connection && state.connection.readyState === 1 && state.models);
  }

  public async ensureDefaultWhatsAppDocument(
    initialData?: {
      config?: any;
      flow?: any;
      sessions?: any[];
      logs?: any[];
    },
    slug: string = 'default'
  ): Promise<WorkspaceSnapshotDocument | null> {
    if (!this.isConnected(slug)) return null;
    const state = this.getState(slug);
    const models = state.models!;

    try {
      await models.projectConfig.updateOne(
        { identifier: state.slug },
        {
          $setOnInsert: {
            identifier: state.slug,
            meta: initialData?.config || {},
            uazapi: {},
            r2: {},
            xpag: {},
            metaCapi: {},
            saleMusic: {},
            migrations: {},
          },
        },
        { upsert: true }
      );

      if (initialData?.flow && initialData.flow.nodes?.length > 0) {
        const flowId = String(initialData.flow.id || `flow_${state.slug}`);
        await models.flow.updateOne(
          { flowId },
          { $setOnInsert: { flowId, data: initialData.flow } },
          { upsert: true }
        );
      }

      if (initialData?.sessions?.length) {
        for (const s of initialData.sessions) {
          if (!s?.phoneNumber) continue;
          const accountId = String(s.accountId || 'default');
          await models.session.updateOne(
            { accountId, phoneNumber: String(s.phoneNumber) },
            {
              $setOnInsert: {
                accountId,
                phoneNumber: String(s.phoneNumber),
                data: s,
              },
            },
            { upsert: true }
          );
        }
      }

      if (initialData?.logs?.length) {
        for (const entry of initialData.logs.slice(0, 200)) {
          const logId = String(entry?.id || `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`);
          await models.apiLog.updateOne(
            { logId },
            {
              $setOnInsert: {
                logId,
                timestamp: String(entry?.timestamp || new Date().toISOString()),
                data: entry,
              },
            },
            { upsert: true }
          );
        }
      }

      return await this.getWhatsAppDocument(slug);
    } catch (err) {
      console.error(`[MongoDB Atlas:${state.slug}] Erro ao garantir documentos FluxoZap:`, err);
      return null;
    }
  }

  public async getWhatsAppDocument(slug: string = 'default'): Promise<WorkspaceSnapshotDocument | null> {
    if (!this.isConnected(slug)) return null;
    const state = this.getState(slug);
    const models = state.models!;
    try {
      const [cfgDoc, flowDoc, sessionDocs, logDocs] = await Promise.all([
        models.projectConfig.findOne({ identifier: state.slug }).lean(),
        models.flow.findOne().sort({ updatedAt: -1 }).lean(),
        models.session.find().lean(),
        models.apiLog.find().sort({ timestamp: -1 }).limit(200).lean(),
      ]);

      return {
        config: (cfgDoc as any)?.meta || {},
        r2Config: (cfgDoc as any)?.r2 || {},
        flow: (flowDoc as any)?.data || {},
        sessions: sessionDocs.map((d: any) => d.data).filter(Boolean),
        logs: logDocs.map((d: any) => d.data).filter(Boolean),
      };
    } catch (err) {
      console.error(`[MongoDB:${state.slug}] Error fetching FluxoZap snapshot:`, err);
      return null;
    }
  }

  public async saveFlow(flowData: any, slug: string = 'default'): Promise<boolean> {
    if (!this.isConnected(slug)) return false;
    const state = this.getState(slug);
    try {
      const flowId = String(flowData?.id || `flow_${state.slug}`);
      await state.models!.flow.updateOne(
        { flowId },
        {
          $set: {
            flowId,
            data: {
              ...flowData,
              updatedAt: new Date().toISOString(),
            },
          },
        },
        { upsert: true }
      );
      return true;
    } catch (err) {
      console.error(`[MongoDB Atlas:${state.slug}] Erro ao salvar fluxo:`, err);
      return false;
    }
  }

  public async saveMetaConfig(configData: any, slug: string = 'default'): Promise<boolean> {
    if (!this.isConnected(slug)) return false;
    const state = this.getState(slug);
    try {
      await state.models!.projectConfig.updateOne(
        { identifier: state.slug },
        { $set: { meta: configData } },
        { upsert: true }
      );
      return true;
    } catch (err) {
      console.error(`[MongoDB Atlas:${state.slug}] Erro ao salvar config:`, err);
      return false;
    }
  }

  public async saveSession(sessionData: any, slug: string = 'default'): Promise<boolean> {
    if (!this.isConnected(slug)) return false;
    const state = this.getState(slug);
    if (!sessionData?.phoneNumber) return false;
    try {
      const accountId = String(sessionData.accountId || 'default');
      const phoneNumber = String(sessionData.phoneNumber);
      await state.models!.session.updateOne(
        { accountId, phoneNumber },
        {
          $set: {
            accountId,
            phoneNumber,
            data: sessionData,
          },
        },
        { upsert: true }
      );
      return true;
    } catch (err) {
      console.error(`[MongoDB Atlas:${state.slug}] Erro ao salvar sessão:`, err);
      return false;
    }
  }

  public async deleteSession(phoneNumber: string, slug: string = 'default'): Promise<boolean> {
    if (!this.isConnected(slug)) return false;
    const state = this.getState(slug);
    try {
      await state.models!.session.deleteMany({ phoneNumber: String(phoneNumber) });
      return true;
    } catch (err) {
      console.error(`[MongoDB Atlas:${state.slug}] Erro ao deletar sessão:`, err);
      return false;
    }
  }

  public async saveR2Config(r2Data: any, slug: string = 'default'): Promise<boolean> {
    if (!this.isConnected(slug)) return false;
    const state = this.getState(slug);
    try {
      await state.models!.projectConfig.updateOne(
        { identifier: state.slug },
        { $set: { r2: r2Data } },
        { upsert: true }
      );
      return true;
    } catch (err) {
      console.error(`[MongoDB Atlas:${state.slug}] Erro ao salvar R2 config:`, err);
      return false;
    }
  }

  public async addLog(logEntry: any, slug: string = 'default'): Promise<boolean> {
    if (!this.isConnected(slug)) return false;
    const state = this.getState(slug);
    try {
      const logId = String(logEntry?.id || `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`);
      await state.models!.apiLog.updateOne(
        { logId },
        {
          $set: {
            logId,
            timestamp: String(logEntry?.timestamp || new Date().toISOString()),
            data: logEntry,
          },
        },
        { upsert: true }
      );

      // Keep only the latest 200 log documents
      const extraDocs = await state.models!.apiLog
        .find({}, { _id: 1 })
        .sort({ timestamp: -1 })
        .skip(200)
        .lean();
      if (extraDocs.length > 0) {
        await state.models!.apiLog.deleteMany({
          _id: { $in: extraDocs.map((d: any) => d._id) },
        });
      }
      return true;
    } catch (err) {
      console.error(`[MongoDB Atlas:${state.slug}] Erro ao salvar log:`, err);
      return false;
    }
  }

  public async clearLogs(slug: string = 'default'): Promise<boolean> {
    if (!this.isConnected(slug)) return false;
    const state = this.getState(slug);
    try {
      await state.models!.apiLog.deleteMany({});
      return true;
    } catch (err) {
      console.error(`[MongoDB Atlas:${state.slug}] Erro ao limpar logs:`, err);
      return false;
    }
  }

  public async autoConnect(
    initialData?: {
      config?: any;
      flow?: any;
      sessions?: any[];
      logs?: any[];
    },
    slug: string = 'default'
  ) {
    const state = this.getState(slug);
    if (state.uri && !state.isInitializing) {
      state.isInitializing = true;
      try {
        await this.connect(undefined, slug);
        if (this.isConnected(slug)) {
          await this.ensureDefaultWhatsAppDocument(initialData, slug);
        }
      } catch (err) {
        console.error(`[MongoDB Atlas AutoConnect:${slug}]:`, err);
      } finally {
        state.isInitializing = false;
      }
    }
  }
}

export const mongoService = new MongoService();
export default mongoService;
