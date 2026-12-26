import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { S3Client, PutObjectCommand, HeadBucketCommand } from '@aws-sdk/client-s3';
import { R2Config } from '../types/flow';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const DATA_DIR = path.resolve(__dirname, '../../data');
const WORKSPACES_DIR = path.join(DATA_DIR, 'workspaces');
const UPLOADS_DIR = path.resolve(__dirname, '../../uploads');

if (!fs.existsSync(UPLOADS_DIR)) {
  fs.mkdirSync(UPLOADS_DIR, { recursive: true });
}

interface WorkspaceR2State {
  slug: string;
  config: R2Config;
  s3Client: S3Client | null;
}

class R2StorageService {
  private states: Map<string, WorkspaceR2State> = new Map();

  private getConfigFile(slug: string): string {
    const dir = path.join(WORKSPACES_DIR, slug);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    return path.join(dir, 'r2_config.json');
  }

  private getState(slug: string = 'default'): WorkspaceR2State {
    const safeSlug = slug || 'default';
    let state = this.states.get(safeSlug);
    if (!state) {
      state = {
        slug: safeSlug,
        config: {
          accountId: safeSlug === 'default' ? process.env.R2_ACCOUNT_ID || '' : '',
          accessKeyId: safeSlug === 'default' ? process.env.R2_ACCESS_KEY_ID || '' : '',
          secretAccessKey: safeSlug === 'default' ? process.env.R2_SECRET_ACCESS_KEY || '' : '',
          bucketName: safeSlug === 'default' ? process.env.R2_BUCKET_NAME || '' : '',
          publicUrl: safeSlug === 'default' ? process.env.R2_PUBLIC_URL || '' : '',
        },
        s3Client: null,
      };
      this.loadConfig(state);
      this.initS3ClientForState(state);
      this.states.set(safeSlug, state);
    }
    return state;
  }

  private loadConfig(state: WorkspaceR2State) {
    const cfgFile = this.getConfigFile(state.slug);
    const legacyFile = path.join(DATA_DIR, 'r2_config.json');
    const source = fs.existsSync(cfgFile)
      ? cfgFile
      : state.slug === 'default' && fs.existsSync(legacyFile)
      ? legacyFile
      : null;

    if (source) {
      try {
        const saved = JSON.parse(fs.readFileSync(source, 'utf-8'));
        state.config = { ...state.config, ...saved };
      } catch (err) {
        console.error(`[R2:${state.slug}] Error reading R2 config file:`, err);
      }
    }
  }

  private saveConfig(state: WorkspaceR2State) {
    try {
      fs.writeFileSync(this.getConfigFile(state.slug), JSON.stringify(state.config, null, 2));
    } catch (err) {
      console.error(`[R2:${state.slug}] Error saving R2 config file:`, err);
    }
  }

  private initS3ClientForState(state: WorkspaceR2State) {
    if (
      state.config.accountId &&
      state.config.accessKeyId &&
      state.config.secretAccessKey &&
      state.config.bucketName
    ) {
      try {
        state.s3Client = new S3Client({
          region: 'auto',
          endpoint: `https://${state.config.accountId}.r2.cloudflarestorage.com`,
          credentials: {
            accessKeyId: state.config.accessKeyId,
            secretAccessKey: state.config.secretAccessKey,
          },
        });
        console.log(`[Cloudflare R2:${state.slug}] Bucket configurado:`, state.config.bucketName);
      } catch (err) {
        console.error(`[Cloudflare R2:${state.slug}] Erro ao instanciar S3Client:`, err);
        state.s3Client = null;
      }
    } else {
      state.s3Client = null;
    }
  }

  public initS3Client(slug: string = 'default') {
    this.initS3ClientForState(this.getState(slug));
  }

  public getConfig(slug: string = 'default'): R2Config & { isConfigured: boolean; maskedSecret: string } {
    const state = this.getState(slug);
    return {
      ...state.config,
      secretAccessKey: '',
      isConfigured: Boolean(state.s3Client),
      maskedSecret: state.config.secretAccessKey
        ? `${state.config.secretAccessKey.substring(0, 4)}••••••••${state.config.secretAccessKey.slice(-4)}`
        : '',
    };
  }

  public getRawConfig(slug: string = 'default'): R2Config {
    return { ...this.getState(slug).config };
  }

  public updateConfig(newConfig: Partial<R2Config>, slug: string = 'default') {
    const state = this.getState(slug);
    state.config = {
      accountId: newConfig.accountId !== undefined ? newConfig.accountId.trim() : state.config.accountId,
      accessKeyId: newConfig.accessKeyId !== undefined ? newConfig.accessKeyId.trim() : state.config.accessKeyId,
      secretAccessKey:
        newConfig.secretAccessKey && newConfig.secretAccessKey.trim()
          ? newConfig.secretAccessKey.trim()
          : state.config.secretAccessKey,
      bucketName: newConfig.bucketName !== undefined ? newConfig.bucketName.trim() : state.config.bucketName,
      publicUrl: newConfig.publicUrl !== undefined ? newConfig.publicUrl.trim() : state.config.publicUrl,
    };
    this.saveConfig(state);
    this.initS3ClientForState(state);
  }

  public async testConnection(slug: string = 'default'): Promise<{ success: boolean; message: string }> {
    const state = this.getState(slug);
    if (!state.s3Client || !state.config.bucketName) {
      return {
        success: false,
        message: 'Preencha Account ID, Access Key ID, Secret Access Key e Bucket Name do Cloudflare R2.',
      };
    }

    try {
      const command = new HeadBucketCommand({ Bucket: state.config.bucketName });
      await state.s3Client.send(command);
      return {
        success: true,
        message: `Conexão com Cloudflare R2 estabelecida com sucesso! Bucket "${state.config.bucketName}" acessível.`,
      };
    } catch (err: any) {
      return {
        success: false,
        message: `Falha ao conectar no bucket R2: ${err.message || 'Erro de autenticação ou bucket inexistente'}`,
      };
    }
  }

  public async uploadFile(
    fileBuffer: Buffer,
    filename: string,
    mimeType: string,
    slug: string = 'default'
  ): Promise<{ url: string; storageType: 'r2' | 'local'; storage: 'r2' | 'local'; filename: string }> {
    const state = this.getState(slug);
    const cleanFilename = `${Date.now()}_${filename.replace(/[^a-zA-Z0-9._-]/g, '_')}`;

    if (state.s3Client && state.config.bucketName) {
      try {
        const key = `${state.slug}/whatsapp-media/${cleanFilename}`;
        const command = new PutObjectCommand({
          Bucket: state.config.bucketName,
          Key: key,
          Body: fileBuffer,
          ContentType: mimeType,
        });

        await state.s3Client.send(command);

        let publicUrl = '';
        if (state.config.publicUrl) {
          const base = state.config.publicUrl.replace(/\/+$/, '');
          publicUrl = `${base}/${key}`;
        } else {
          publicUrl = `https://${state.config.bucketName}.${state.config.accountId}.r2.cloudflarestorage.com/${key}`;
        }

        console.log(`[Cloudflare R2:${state.slug}] Enviado: ${cleanFilename} -> ${publicUrl}`);
        return { url: publicUrl, storageType: 'r2', storage: 'r2', filename: cleanFilename };
      } catch (err) {
        console.error(`[Cloudflare R2:${state.slug}] Erro no upload, usando fallback local:`, err);
      }
    }

    const wsUploadDir = path.join(UPLOADS_DIR, state.slug);
    if (!fs.existsSync(wsUploadDir)) {
      fs.mkdirSync(wsUploadDir, { recursive: true });
    }
    const localPath = path.join(wsUploadDir, cleanFilename);
    fs.writeFileSync(localPath, fileBuffer);
    const localUrl = `/uploads/${state.slug}/${cleanFilename}`;
    console.log(`[Local Storage:${state.slug}] Salvo localmente: ${localUrl}`);
    return { url: localUrl, storageType: 'local', storage: 'local', filename: cleanFilename };
  }

  public async downloadAndSaveMetaMedia(
    mediaId: string,
    accessToken: string,
    suggestedFilename?: string,
    slug: string = 'default'
  ): Promise<{ url: string; mimeType: string; filename: string; size: number } | null> {
    if (!mediaId || !accessToken) return null;

    try {
      const metaInfoRes = await fetch(`https://graph.facebook.com/v21.0/${mediaId}`, {
        headers: { Authorization: `Bearer ${accessToken}` },
      });

      if (!metaInfoRes.ok) {
        console.error('[Meta Media Info Error]:', await metaInfoRes.text());
        return null;
      }

      const mediaInfo = await metaInfoRes.json();
      const downloadUrl = mediaInfo.url;
      const mimeType = mediaInfo.mime_type || 'application/octet-stream';

      if (!downloadUrl) return null;

      const binaryRes = await fetch(downloadUrl, {
        headers: { Authorization: `Bearer ${accessToken}` },
      });

      if (!binaryRes.ok) {
        console.error('[Meta Media Download Error]:', binaryRes.status);
        return null;
      }

      const arrayBuffer = await binaryRes.arrayBuffer();
      const buffer = Buffer.from(arrayBuffer);

      let ext = 'bin';
      if (mimeType.includes('image/jpeg')) ext = 'jpg';
      else if (mimeType.includes('image/png')) ext = 'png';
      else if (mimeType.includes('image/webp')) ext = 'webp';
      else if (mimeType.includes('audio/ogg') || mimeType.includes('audio/opus')) ext = 'ogg';
      else if (mimeType.includes('audio/mp3') || mimeType.includes('audio/mpeg')) ext = 'mp3';
      else if (mimeType.includes('audio/mp4')) ext = 'm4a';
      else if (mimeType.includes('video/mp4')) ext = 'mp4';
      else if (mimeType.includes('pdf')) ext = 'pdf';

      const filename = suggestedFilename || `media_${mediaId}.${ext}`;
      const uploadResult = await this.uploadFile(buffer, filename, mimeType, slug);

      return {
        url: uploadResult.url,
        mimeType,
        filename: uploadResult.filename,
        size: buffer.length,
      };
    } catch (err) {
      console.error('[Meta Media Download Exception]:', err);
      return null;
    }
  }
}

export const r2StorageService = new R2StorageService();
export default r2StorageService;
