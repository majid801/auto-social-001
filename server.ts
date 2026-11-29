import express, { Request, Response } from 'express';
import path from 'path';
import fs from 'fs';
import { fileURLToPath } from 'url';
import multer from 'multer';
import cron from 'node-cron';
import dotenv from 'dotenv';
import {
  AuthenticatedRequest,
  MEDIA_SESSION_COOKIE_NAME,
  authenticateRequest,
  canUserAccessMedia,
  createRequireAuthMiddleware,
  createSignedMediaCookie,
  deleteMediaManifestEntry,
  ensureServerSessionSecret,
  getMediaManifestEntry,
  recordMediaOwnership,
  renameMediaManifestEntry,
  validateMediaMagicBytes,
  verifyFirebaseIdToken,
} from './server/authMediaSecurity';
import { collectSystemDiagnostics } from './server/providers/systemDiagnostics';
import {
  OllamaProviderError,
  RECOMMENDED_8GB_OLLAMA_MODELS,
  generateTextWithOllama,
  getOllamaStatus,
  pullOllamaModel,
} from './server/providers/textProvider';
import {
  ComfyUiProviderError,
  generateImageWithComfyUi,
  getComfyUiStatus,
} from './server/providers/imageProvider';
import {
  ShortVideoSceneInput,
  getVideoEngineStatus,
  renderShortVideoWithFfmpeg,
} from './server/providers/videoProvider';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const projectRoot = process.env.NODE_ENV === 'production' ? path.resolve(__dirname, '..') : __dirname;

const app = express();
const PORT = Number(process.env.PORT || 3000);

app.use(express.json({ limit: '50mb' }));
app.use(express.urlencoded({ extended: true, limit: '50mb' }));

// Ensure upload & data directories exist
const uploadsDir = path.resolve(
  process.env.UPLOADS_DIR || path.join(projectRoot, 'public', 'uploads')
);
if (!fs.existsSync(uploadsDir)) {
  fs.mkdirSync(uploadsDir, { recursive: true });
}

const dataDir = path.resolve(process.env.DATA_DIR || path.join(projectRoot, 'data'));
if (!fs.existsSync(dataDir)) {
  fs.mkdirSync(dataDir, { recursive: true });
}
ensureServerSessionSecret(dataDir);
const schedulerStorePath = path.join(dataDir, 'scheduler-store.json');
const requireAuth = createRequireAuthMiddleware(dataDir);

app.get('/api/health', async (_req: Request, res: Response) => {
  try {
    fs.accessSync(dataDir, fs.constants.R_OK | fs.constants.W_OK);
    fs.accessSync(uploadsDir, fs.constants.R_OK | fs.constants.W_OK);
    const videoEngine = await getVideoEngineStatus();
    const healthy = process.env.NODE_ENV !== 'production' || videoEngine.available;
    return res.status(healthy ? 200 : 503).json({
      status: healthy ? 'ok' : 'degraded',
      service: 'autosocial-ai',
      port: PORT,
      storage: { dataDir, uploadsDir },
      videoEngine: videoEngine.available ? videoEngine.engine : 'unavailable',
      checkedAt: new Date().toISOString(),
    });
  } catch (error: any) {
    return res.status(503).json({
      status: 'unhealthy',
      service: 'autosocial-ai',
      error: error?.message || 'Storage health check failed.',
      checkedAt: new Date().toISOString(),
    });
  }
});

// Session endpoints so <img> / <video> tags authorize via signed HttpOnly cookie
app.post('/api/auth/session', async (req: Request, res: Response) => {
  try {
    const authHeader = req.headers.authorization || '';
    const token = authHeader.startsWith('Bearer ')
      ? authHeader.slice(7).trim()
      : String(req.body?.idToken || '').trim();
    if (!token) {
      return res.status(400).json({ success: false, error: 'Firebase ID token is required.' });
    }
    const user = await verifyFirebaseIdToken(token);
    const cookieValue = createSignedMediaCookie(user, dataDir);
    res.cookie(MEDIA_SESSION_COOKIE_NAME, cookieValue, {
      httpOnly: true,
      sameSite: 'lax',
      secure: process.env.NODE_ENV === 'production',
      maxAge: 12 * 60 * 60 * 1000,
      path: '/',
    });
    return res.json({ success: true, uid: user.uid });
  } catch (err: any) {
    return res.status(401).json({ success: false, error: err?.message || 'Invalid Firebase token.' });
  }
});

app.post('/api/auth/logout', (_req: Request, res: Response) => {
  res.clearCookie(MEDIA_SESSION_COOKIE_NAME, { path: '/' });
  return res.json({ success: true });
});

// Serve user media ONLY after verifying auth and asset ownership
app.get('/uploads/:filename', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const user = await authenticateRequest(req, dataDir);
    if (!user) {
      return res.status(401).json({ success: false, error: 'Authentication required to access media.' });
    }
    const safeFilename = path.basename(req.params.filename);
    if (!safeFilename || safeFilename.startsWith('.')) {
      return res.status(404).json({ success: false, error: 'File not found.' });
    }
    if (!canUserAccessMedia(dataDir, safeFilename, user.uid)) {
      return res.status(403).json({ success: false, error: 'Access denied to another user’s media asset.' });
    }
    const fullPath = path.join(uploadsDir, safeFilename);
    if (!fs.existsSync(fullPath)) {
      return res.status(404).json({ success: false, error: 'File not found.' });
    }
    res.setHeader('Cache-Control', 'private, max-age=300');
    return res.sendFile(fullPath);
  } catch (err: any) {
    return res.status(401).json({ success: false, error: err?.message || 'Unauthorized.' });
  }
});

// Multer storage config
const storage = multer.diskStorage({
  destination: (_req, _file, cb) => {
    cb(null, uploadsDir);
  },
  filename: (_req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase();
    const cleanName = path.basename(file.originalname, ext).replace(/[^a-zA-Z0-9_-]/g, '_');
    const uniqueSuffix = `${Date.now()}-${Math.round(Math.random() * 1e9)}`;
    cb(null, `${cleanName}-${uniqueSuffix}${ext}`);
  },
});

const upload = multer({
  storage,
  limits: { fileSize: 50 * 1024 * 1024 }, // 50MB
  fileFilter: (_req, file, cb) => {
    const allowedMime = [
      'image/jpeg',
      'image/png',
      'image/webp',
      'image/gif',
      'video/mp4',
      'video/quicktime',
      'video/webm',
      'audio/mpeg',
      'audio/mp3',
      'audio/wav',
      'audio/x-wav',
      'audio/mp4',
      'audio/x-m4a',
    ];
    if (allowedMime.includes(file.mimetype)) {
      cb(null, true);
    } else {
      cb(
        new Error(
          `Unsupported file type: ${file.mimetype}. Allowed types: JPEG, PNG, WEBP, GIF, MP4, MOV, WEBM, MP3, WAV, M4A`
        )
      );
    }
  },
});

// ----------------------------------------------------
// LOCAL OPEN-SOURCE PROVIDER ERROR HANDLER
// ----------------------------------------------------
function formatProviderError(error: any) {
  if (error instanceof OllamaProviderError) {
    return {
      httpStatus: error.httpStatus,
      errorCode: error.errorCode,
      error: error.message,
      suggestion: error.suggestion,
      setupInstructions: error.setupInstructions,
    };
  }
  if (error instanceof ComfyUiProviderError) {
    return {
      httpStatus: error.httpStatus,
      errorCode: error.errorCode,
      error: error.message,
      suggestion: error.suggestion,
      setupInstructions: error.setupInstructions,
    };
  }
  const msg = error?.message || String(error || 'Local provider execution error');
  return {
    httpStatus: error?.status || 500,
    errorCode: 'PROVIDER_ERROR',
    error: msg,
    suggestion: 'Verify your local open-source provider (Ollama / ComfyUI / FFmpeg) is running.',
  };
}

// ----------------------------------------------------
// PERSISTENT SCHEDULER STORE
// ----------------------------------------------------
interface ScheduledJobRecord {
  id: string;
  userId: string;
  title: string;
  format: string;
  caption: string;
  hashtags: string;
  mediaUrl?: string;
  mediaUrls?: string[];
  mediaType?: 'image' | 'video';
  scheduledTime: string;
  approved: boolean;
  autoPublishApproved: boolean;
  status: string;
  publoraPostId?: string;
  publishedTime?: string;
  failureReason?: string;
  inProgress?: boolean;
  updatedAt: string;
}

interface StoredAutomationRule {
  id: string;
  userId: string;
  name: string;
  description: string;
  triggerType: string;
  frequency: string;
  category?: string;
  timeOfDay?: string;
  timezone?: string;
  isEnabled: boolean;
  lastRunDate?: string;
  lastExecutionTime?: string;
  lastResult?: string;
  executionCount: number;
}

interface SchedulerStore {
  posts: ScheduledJobRecord[];
  automations: StoredAutomationRule[];
  generatedDrafts: any[];
  logs: any[];
  lastTickAt: string | null;
}

function loadSchedulerStore(): SchedulerStore {
  try {
    if (fs.existsSync(schedulerStorePath)) {
      const parsed = JSON.parse(fs.readFileSync(schedulerStorePath, 'utf-8'));
      return {
        posts: Array.isArray(parsed.posts) ? parsed.posts : [],
        automations: Array.isArray(parsed.automations) ? parsed.automations : [],
        generatedDrafts: Array.isArray(parsed.generatedDrafts) ? parsed.generatedDrafts : [],
        logs: Array.isArray(parsed.logs) ? parsed.logs : [],
        lastTickAt: parsed.lastTickAt || null,
      };
    }
  } catch (err) {
    console.error('Failed to read scheduler-store.json:', err);
  }
  return { posts: [], automations: [], generatedDrafts: [], logs: [], lastTickAt: null };
}

function saveSchedulerStore(store: SchedulerStore) {
  try {
    fs.writeFileSync(schedulerStorePath, JSON.stringify(store, null, 2), 'utf-8');
  } catch (err) {
    console.error('Failed to save scheduler-store.json:', err);
  }
}

// ----------------------------------------------------
// PUBLORA API HELPERS
// ----------------------------------------------------
const PUBLORA_BASE_URL = 'https://api.publora.com/api/v1';

function getPubloraHeaders(): Record<string, string> | null {
  const apiKey = process.env.PUBLORA_API_KEY;
  if (!apiKey || apiKey.trim().length === 0) return null;
  return {
    'Content-Type': 'application/json',
    'x-publora-key': apiKey,
  };
}

function getMimeFromFilename(fileName: string): string {
  const ext = path.extname(fileName).toLowerCase();
  if (ext === '.jpg' || ext === '.jpeg') return 'image/jpeg';
  if (ext === '.png') return 'image/png';
  if (ext === '.webp') return 'image/webp';
  if (ext === '.gif') return 'image/gif';
  if (ext === '.mp4') return 'video/mp4';
  if (ext === '.mov') return 'video/quicktime';
  if (ext === '.webm') return 'video/webm';
  return 'application/octet-stream';
}

async function resolveInstagramPlatformId(headers: Record<string, string>): Promise<string | null> {
  const connRes = await fetch(`${PUBLORA_BASE_URL}/platform-connections`, {
    method: 'GET',
    headers,
  });
  const connData = await connRes.json().catch(() => null);
  const connections = Array.isArray(connData)
    ? connData
    : connData?.connections || connData?.data || [];
  const activeInstagram = connections.find(
    (c: any) =>
      (c.platformId || c.platform || '').toLowerCase().includes('instagram') &&
      (c.connectionStatus === 'active' || !c.connectionStatus)
  );
  return activeInstagram?.platformId || activeInstagram?.connectionId || null;
}

async function submitPostToPublora(params: {
  content: string;
  platformId?: string;
  format?: string;
  mediaUrl?: string;
  mediaUrls?: string[];
  coverUrl?: string;
  scheduledTime?: string;
  publishNow?: boolean;
  idempotencyKey?: string;
}) {
  const headers = getPubloraHeaders();
  if (!headers) {
    return {
      ok: false,
      status: 401,
      error: 'PUBLORA_API_KEY missing on server.',
    };
  }

  const allMedia = [
    ...(Array.isArray(params.mediaUrls) ? params.mediaUrls : []),
    ...(params.mediaUrl ? [params.mediaUrl] : []),
  ]
    .map((u) => (u || '').trim())
    .filter((u, idx, arr) => Boolean(u) && arr.indexOf(u) === idx);

  if (allMedia.length === 0) {
    return {
      ok: false,
      status: 400,
      error:
        'Instagram requires at least one image or video file before publishing or scheduling via Publora.',
      code: 'MEDIA_REQUIRED',
    };
  }

  const format = (params.format || 'post').toLowerCase();
  if (format === 'carousel' && allMedia.length < 2) {
    return {
      ok: false,
      status: 400,
      error: 'Instagram Carousels require between 2 and 10 images.',
    };
  }

  const targetPlatform = params.platformId || (await resolveInstagramPlatformId(headers));
  if (!targetPlatform) {
    return {
      ok: false,
      status: 400,
      error: 'No active Instagram connection found in Publora.',
    };
  }

  const platformSettings: any = {};
  if (format === 'reel' || format === 'video') {
    platformSettings.instagram = {
      videoType: 'REELS',
      ...(params.coverUrl && params.coverUrl.startsWith('http') ? { coverUrl: params.coverUrl } : {}),
    };
  } else if (format === 'story') {
    platformSettings.instagram = {
      videoType: 'STORIES',
    };
  }

  const localFiles: string[] = [];
  const externalUrls: string[] = [];
  for (const item of allMedia) {
    if (item.startsWith('/uploads/')) {
      localFiles.push(item);
    } else if (item.startsWith('http://') || item.startsWith('https://')) {
      // Check if it points back to our own /uploads/
      try {
        const parsed = new URL(item);
        if (parsed.pathname.startsWith('/uploads/')) {
          localFiles.push(parsed.pathname);
        } else {
          externalUrls.push(item);
        }
      } catch {
        externalUrls.push(item);
      }
    }
  }

  // Validate all local files actually exist on disk before touching Publora
  for (const lf of localFiles) {
    const safeName = path.basename(lf);
    const fullPath = path.join(uploadsDir, safeName);
    if (!fs.existsSync(fullPath)) {
      return {
        ok: false,
        status: 404,
        error: `Attached local media file "${safeName}" was not found on server storage.`,
      };
    }
  }

  const idemKey =
    params.idempotencyKey || `pub-${Date.now()}-${Math.random().toString(36).substring(2, 9)}`;

  // Case A: All media are already external public HTTPS URLs
  if (localFiles.length === 0 && externalUrls.length > 0) {
    const payload: any = {
      content: params.content,
      platforms: [targetPlatform],
      mediaUrls: externalUrls,
    };
    if (Object.keys(platformSettings).length > 0) {
      payload.platformSettings = platformSettings;
    }
    if (params.scheduledTime) {
      payload.scheduledTime = new Date(params.scheduledTime).toISOString();
    } else if (params.publishNow) {
      payload.publishNow = true;
    }

    const res = await fetch(`${PUBLORA_BASE_URL}/create-post`, {
      method: 'POST',
      headers: { ...headers, 'Idempotency-Key': idemKey },
      body: JSON.stringify(payload),
    });
    const data = await res.json().catch(() => null);
    if (!res.ok) {
      return {
        ok: false,
        status: res.status,
        error: data?.message || data?.error || `Publora rejected post (HTTP ${res.status})`,
        details: data,
      };
    }
    return {
      ok: true,
      status: res.status,
      data,
      postGroupId: data?.postGroupId || data?.id || data?.post?.postGroupId,
      idempotencyKey: idemKey,
    };
  }

  // Case B: Upload local files to Publora pre-signed S3 storage via 3-step official flow
  // Step 1: Create draft post group first
  const draftPayload: any = {
    content: params.content,
    platforms: [targetPlatform],
  };
  if (Object.keys(platformSettings).length > 0) {
    draftPayload.platformSettings = platformSettings;
  }

  const createRes = await fetch(`${PUBLORA_BASE_URL}/create-post`, {
    method: 'POST',
    headers: { ...headers, 'Idempotency-Key': idemKey },
    body: JSON.stringify(draftPayload),
  });
  const createData = await createRes.json().catch(() => null);
  if (!createRes.ok) {
    return {
      ok: false,
      status: createRes.status,
      error:
        createData?.message ||
        createData?.error ||
        `Publora draft initialization failed (HTTP ${createRes.status})`,
      details: createData,
    };
  }

  const postGroupId =
    createData?.postGroupId || createData?.id || createData?.post?.postGroupId;
  if (!postGroupId) {
    return {
      ok: false,
      status: 500,
      error: 'Publora did not return a postGroupId for media upload.',
      details: createData,
    };
  }

  // Step 2: Upload each local media file to Publora S3 via /get-upload-url
  const uploadedFileUrls: string[] = [...externalUrls];
  for (const lf of localFiles) {
    const safeName = path.basename(lf);
    const fullPath = path.join(uploadsDir, safeName);
    const fileBuffer = fs.readFileSync(fullPath);
    const contentType = getMimeFromFilename(safeName);
    const mediaType = contentType.startsWith('video/') ? 'video' : 'image';

    const urlRes = await fetch(`${PUBLORA_BASE_URL}/get-upload-url`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        fileName: safeName,
        contentType,
        postGroupId,
        type: mediaType,
      }),
    });
    const urlData = await urlRes.json().catch(() => null);
    if (!urlRes.ok || !urlData?.uploadUrl) {
      return {
        ok: false,
        status: urlRes.status || 500,
        error:
          urlData?.message ||
          urlData?.error ||
          `Failed to obtain Publora S3 upload URL for ${safeName}`,
        details: urlData,
        postGroupId,
      };
    }

    const putRes = await fetch(urlData.uploadUrl, {
      method: 'PUT',
      headers: {
        'Content-Type': contentType,
      },
      body: fileBuffer,
    });
    if (!putRes.ok) {
      return {
        ok: false,
        status: putRes.status,
        error: `Failed uploading media binary (${safeName}) to Publora S3 (HTTP ${putRes.status})`,
        postGroupId,
      };
    }

    if (urlData.fileUrl) {
      uploadedFileUrls.push(urlData.fileUrl);
    }
  }

  // Step 3: Transition postGroupId to scheduled or publishNow (or leave as draft if neither requested)
  if (params.scheduledTime || params.publishNow) {
    const updateBody: any = {
      content: params.content,
    };
    if (Object.keys(platformSettings).length > 0) {
      updateBody.platformSettings = platformSettings;
    }
    if (params.scheduledTime) {
      updateBody.status = 'scheduled';
      updateBody.scheduledTime = new Date(params.scheduledTime).toISOString();
    } else if (params.publishNow) {
      updateBody.publishNow = true;
    }

    const updateRes = await fetch(
      `${PUBLORA_BASE_URL}/update-post/${encodeURIComponent(postGroupId)}`,
      {
        method: 'PUT',
        headers,
        body: JSON.stringify(updateBody),
      }
    );
    const updateData = await updateRes.json().catch(() => null);
    if (!updateRes.ok) {
      return {
        ok: false,
        status: updateRes.status,
        error:
          updateData?.message ||
          updateData?.error ||
          `Failed finalizing post ${postGroupId} (HTTP ${updateRes.status})`,
        details: updateData,
        postGroupId,
      };
    }

    return {
      ok: true,
      status: updateRes.status,
      data: updateData,
      postGroupId,
      uploadedFileUrls,
      idempotencyKey: idemKey,
    };
  }

  return {
    ok: true,
    status: 200,
    data: createData,
    postGroupId,
    uploadedFileUrls,
    idempotencyKey: idemKey,
  };
}

// ----------------------------------------------------
// SYSTEM, CONFIG & LOCAL OPEN-SOURCE PROVIDERS STATUS
// ----------------------------------------------------
app.get('/api/config/status', requireAuth, async (_req: Request, res: Response) => {
  const publoraKey = process.env.PUBLORA_API_KEY;
  const store = loadSchedulerStore();
  const [ollama, comfyui, videoEngine] = await Promise.all([
    getOllamaStatus(),
    getComfyUiStatus(),
    getVideoEngineStatus(),
  ]);

  res.json({
    status: 'ok',
    publora: {
      configured: Boolean(publoraKey && publoraKey.trim().length > 0),
      message: publoraKey
        ? 'Publora API key configured in server environment'
        : 'PUBLORA_API_KEY is not configured in server environment',
    },
    localProviders: {
      ollama: {
        online: ollama.online,
        url: ollama.url,
        activeModel: ollama.activeModel,
        installedCount: ollama.installedModels.length,
        message: ollama.online
          ? ollama.activeModel
            ? `Ollama online (${ollama.activeModel})`
            : 'Ollama daemon online — pull a lightweight model (e.g. qwen2.5:1.5b)'
          : ollama.error || 'Ollama local daemon offline',
      },
      comfyui: {
        online: comfyui.online,
        url: comfyui.url,
        defaultCheckpoint: comfyui.defaultCheckpoint,
        checkpointsCount: comfyui.checkpoints.length,
        executionMode: comfyui.executionMode,
        message: comfyui.online
          ? comfyui.defaultCheckpoint
            ? `ComfyUI online (${comfyui.defaultCheckpoint})`
            : 'ComfyUI online — add a checkpoint to models/checkpoints/'
          : comfyui.error || 'ComfyUI local server offline',
      },
      videoEngine: {
        available: videoEngine.available,
        engine: videoEngine.engine,
        ttsAvailable: videoEngine.ttsAvailable,
        message: videoEngine.notes,
      },
    },
    scheduler: {
      active: true,
      queuedPostsCount: store.posts.filter((p) => p.status === 'scheduled').length,
      automationsCount: store.automations.filter((a) => a.isEnabled).length,
      lastTickAt: store.lastTickAt,
    },
    serverTime: new Date().toISOString(),
  });
});

app.get('/api/providers/status', requireAuth, async (_req: Request, res: Response) => {
  const [system, ollama, comfyui, videoEngine] = await Promise.all([
    collectSystemDiagnostics(uploadsDir),
    getOllamaStatus(),
    getComfyUiStatus(),
    getVideoEngineStatus(),
  ]);
  return res.json({
    success: true,
    system,
    ollama,
    comfyui,
    videoEngine,
    checkedAt: new Date().toISOString(),
  });
});

app.post('/api/providers/ollama/pull', requireAuth, async (req: Request, res: Response) => {
  const { model } = req.body || {};
  if (!model || typeof model !== 'string') {
    return res.status(400).json({ success: false, error: 'Model tag is required (e.g. qwen2.5:1.5b).' });
  }
  const result = await pullOllamaModel(model);
  if (!result.success) {
    return res.status(502).json(result);
  }
  const refreshed = await getOllamaStatus(model);
  return res.json({ ...result, ollama: refreshed });
});

// ----------------------------------------------------
// PUBLORA API INTEGRATION ROUTES
// ----------------------------------------------------
app.get('/api/publora/platform-connections', requireAuth, async (_req: Request, res: Response) => {
  const headers = getPubloraHeaders();
  if (!headers) {
    return res.status(401).json({
      success: false,
      error:
        'PUBLORA_API_KEY is missing. Please configure PUBLORA_API_KEY in Google AI Studio Settings -> Secrets.',
      needsKey: true,
      connections: [],
      instagramAccounts: [],
    });
  }

  try {
    const response = await fetch(`${PUBLORA_BASE_URL}/platform-connections`, {
      method: 'GET',
      headers,
    });
    const data = await response.json().catch(() => null);

    if (!response.ok) {
      return res.status(response.status).json({
        success: false,
        error: data?.message || `Publora API error: HTTP ${response.status}`,
        details: data,
        connections: [],
        instagramAccounts: [],
      });
    }

    const allConnections = Array.isArray(data)
      ? data
      : data?.data || data?.connections || [];

    const instagramAccounts = allConnections
      .filter((conn: any) => {
        const platform = (
          conn.platform ||
          conn.platform_type ||
          conn.type ||
          conn.platformId ||
          ''
        ).toLowerCase();
        return platform.includes('instagram') || platform.includes('insta');
      })
      .map((conn: any) => ({
        id: conn.connectionId || conn.platformId,
        connectionId: conn.connectionId,
        platformId: conn.platformId,
        accountId: conn.platformId || conn.connectionId,
        username: conn.username || conn.displayName || 'instagram_user',
        displayName: conn.displayName || conn.username || 'instagram_user',
        profilePictureUrl: conn.profileImageUrl || conn.profile_picture || null,
        connectionStatus: conn.connectionStatus || 'active',
        tokenStatus: conn.tokenStatus || 'valid',
        tokenExpiresIn: conn.tokenExpiresIn,
        accessTokenExpiresAt: conn.accessTokenExpiresAt,
        publishingCapabilities: 'Reels, Single Post, Carousels, Stories',
        planInfo: conn.subscriptionType || 'Publora Starter Plan',
        raw: conn,
      }));

    return res.json({
      success: true,
      raw: data,
      allConnectionsCount: allConnections.length,
      instagramAccounts,
      connected: instagramAccounts.length > 0,
      verifiedAt: new Date().toISOString(),
    });
  } catch (error: any) {
    console.error('Publora platform-connections error:', error);
    return res.status(500).json({
      success: false,
      error: error?.message || 'Failed to connect to Publora API',
      connections: [],
      instagramAccounts: [],
    });
  }
});

app.post('/api/publora/test-connection', requireAuth, async (req: Request, res: Response) => {
  const headers = getPubloraHeaders();
  if (!headers) {
    return res.status(401).json({ success: false, error: 'PUBLORA_API_KEY missing' });
  }

  try {
    const connRes = await fetch(`${PUBLORA_BASE_URL}/platform-connections`, {
      method: 'GET',
      headers,
    });
    const connData = await connRes.json().catch(() => null);
    const connections = Array.isArray(connData)
      ? connData
      : connData?.connections || connData?.data || [];

    const matching = connections.find(
      (c: any) =>
        c.connectionId === req.body?.connectionId ||
        c.platformId === req.body?.platformId ||
        (c.platformId || '').toLowerCase().includes('instagram')
    );

    if (matching && matching.tokenStatus === 'valid' && matching.connectionStatus === 'active') {
      return res.json({
        success: true,
        message: `Instagram connection @${matching.username || matching.platformId} is active and valid via Publora v1 API.`,
        connection: matching,
      });
    }

    return res.status(connRes.ok ? 404 : connRes.status).json({
      success: false,
      error: 'No active Instagram connection found with valid token status.',
      details: connData,
    });
  } catch (error: any) {
    return res.status(500).json({ success: false, error: error.message });
  }
});

app.post('/api/publora/create-post', requireAuth, async (req: Request, res: Response) => {
  const idempotencyKey =
    (req.headers['idempotency-key'] as string) ||
    `pub-${Date.now()}-${Math.random().toString(36).substring(2, 9)}`;

  try {
    const {
      caption,
      content,
      hashtags,
      mediaUrl,
      mediaUrls,
      coverUrl,
      format,
      platformId,
      scheduledTime,
      publishNow,
      videoType,
    } = req.body || {};

    const fullContent =
      content ||
      [caption || '', hashtags || '']
        .map((s) => s.trim())
        .filter(Boolean)
        .join('\n\n');

    const result = await submitPostToPublora({
      content: fullContent,
      platformId,
      format: videoType === 'STORIES' ? 'story' : videoType === 'REELS' ? 'reel' : format,
      mediaUrl,
      mediaUrls,
      coverUrl,
      scheduledTime,
      publishNow: Boolean(publishNow && !scheduledTime),
      idempotencyKey,
    });

    if (!result.ok) {
      return res.status(result.status).json({
        success: false,
        error: result.error,
        code: (result as any).code,
        details: result.details,
      });
    }

    return res.json({
      success: true,
      postGroupId: result.postGroupId,
      data: result.data,
      uploadedFileUrls: result.uploadedFileUrls,
      idempotencyKey: result.idempotencyKey,
      submittedAt: new Date().toISOString(),
    });
  } catch (error: any) {
    return res.status(500).json({ success: false, error: error.message });
  }
});

app.get('/api/publora/list-posts', requireAuth, async (req: Request, res: Response) => {
  const headers = getPubloraHeaders();
  if (!headers) {
    return res.status(401).json({ success: false, error: 'PUBLORA_API_KEY missing' });
  }

  try {
    const queryParams = new URLSearchParams(req.query as Record<string, string>).toString();
    const url = `${PUBLORA_BASE_URL}/list-posts${queryParams ? `?${queryParams}` : ''}`;
    const response = await fetch(url, { method: 'GET', headers });
    const data = await response.json().catch(() => null);
    return res.status(response.status).json(data);
  } catch (error: any) {
    return res.status(500).json({ success: false, error: error.message });
  }
});

app.get('/api/publora/get-post/:id', requireAuth, async (req: Request, res: Response) => {
  const headers = getPubloraHeaders();
  if (!headers) {
    return res.status(401).json({ success: false, error: 'PUBLORA_API_KEY missing' });
  }

  try {
    const { id } = req.params;
    const response = await fetch(`${PUBLORA_BASE_URL}/get-post/${encodeURIComponent(id)}`, {
      method: 'GET',
      headers,
    });
    const data = await response.json().catch(() => null);
    return res.status(response.status).json(data);
  } catch (error: any) {
    return res.status(500).json({ success: false, error: error.message });
  }
});

app.put('/api/publora/update-post/:id', requireAuth, async (req: Request, res: Response) => {
  const headers = getPubloraHeaders();
  if (!headers) {
    return res.status(401).json({ success: false, error: 'PUBLORA_API_KEY missing' });
  }

  try {
    const { id } = req.params;
    const response = await fetch(`${PUBLORA_BASE_URL}/update-post/${encodeURIComponent(id)}`, {
      method: 'PUT',
      headers,
      body: JSON.stringify(req.body),
    });
    const data = await response.json().catch(() => null);
    return res.status(response.status).json(data);
  } catch (error: any) {
    return res.status(500).json({ success: false, error: error.message });
  }
});

app.post('/api/publora/update-post', requireAuth, async (req: Request, res: Response) => {
  const headers = getPubloraHeaders();
  if (!headers) {
    return res.status(401).json({ success: false, error: 'PUBLORA_API_KEY missing' });
  }

  try {
    const { postGroupId, id, ...rest } = req.body || {};
    const targetId = postGroupId || id;
    if (!targetId) {
      return res.status(400).json({ success: false, error: 'postGroupId is required' });
    }
    const response = await fetch(
      `${PUBLORA_BASE_URL}/update-post/${encodeURIComponent(targetId)}`,
      {
        method: 'PUT',
        headers,
        body: JSON.stringify(rest),
      }
    );
    const data = await response.json().catch(() => null);
    return res.status(response.status).json(data);
  } catch (error: any) {
    return res.status(500).json({ success: false, error: error.message });
  }
});

app.delete('/api/publora/delete-post/:id', requireAuth, async (req: Request, res: Response) => {
  const headers = getPubloraHeaders();
  if (!headers) {
    return res.status(401).json({ success: false, error: 'PUBLORA_API_KEY missing' });
  }

  try {
    const { id } = req.params;
    const response = await fetch(`${PUBLORA_BASE_URL}/delete-post/${encodeURIComponent(id)}`, {
      method: 'DELETE',
      headers,
    });
    const data = await response.json().catch(() => null);
    return res.status(response.status).json(data);
  } catch (error: any) {
    return res.status(500).json({ success: false, error: error.message });
  }
});

app.post('/api/publora/delete-post', requireAuth, async (req: Request, res: Response) => {
  const headers = getPubloraHeaders();
  if (!headers) {
    return res.status(401).json({ success: false, error: 'PUBLORA_API_KEY missing' });
  }

  try {
    const targetId = req.body?.postGroupId || req.body?.id;
    if (!targetId) {
      return res.status(400).json({ success: false, error: 'postGroupId is required' });
    }
    const response = await fetch(
      `${PUBLORA_BASE_URL}/delete-post/${encodeURIComponent(targetId)}`,
      {
        method: 'DELETE',
        headers,
      }
    );
    const data = await response.json().catch(() => null);
    return res.status(response.status).json(data);
  } catch (error: any) {
    return res.status(500).json({ success: false, error: error.message });
  }
});

// ----------------------------------------------------
// LOCAL OPEN-SOURCE AI & VIDEO ROUTES
// (Ollama Text • ComfyUI CPU Images • FFmpeg Short Video Maker)
// ----------------------------------------------------

// 0. Open-Source Model & Engine Discovery
app.get('/api/ai/models', requireAuth, async (_req: Request, res: Response) => {
  const [ollama, comfyui, videoEngine] = await Promise.all([
    getOllamaStatus(),
    getComfyUiStatus(),
    getVideoEngineStatus(),
  ]);

  return res.json({
    success: true,
    textProvider: 'ollama',
    imageProvider: 'comfyui',
    videoProvider: 'short-video-maker-ffmpeg',
    textModels: ollama.installedModels,
    recommendedTextModels: RECOMMENDED_8GB_OLLAMA_MODELS,
    imageCheckpoints: comfyui.checkpoints,
    ollama,
    comfyui,
    videoEngine,
  });
});

// 1. Universal AI Command & Intent Parser (17 Intents via Ollama)
app.post('/api/ai/command-intent', requireAuth, async (req: Request, res: Response) => {
  const { command, model } = req.body || {};
  if (!command || typeof command !== 'string' || !command.trim()) {
    return res.status(400).json({ success: false, error: 'Command text is required.' });
  }

  const prompt = `Analyze this user command for an Instagram-only automation workspace called AutoSocial AI and return ONLY a single JSON object.

User command: "${command.trim()}"

Available views/tabs (choose exact targetTab string):
- "content-studio": captions, hashtags, 20 content ideas, 7-day calendars, weekly strategies, marketing/product descriptions, text generation
- "image-generator": creating/generating/editing images, visuals, graphics (ComfyUI)
- "video-reels": Reels & Video Studio (Short Video Maker MP4 reels, Reel scripts, storyboards)
- "carousel-creator": multi-slide Instagram carousels
- "story-creator": interactive Instagram story frames, polls, stickers
- "composer": Unified Post Composer (writing/assembling/publishing/scheduling a specific post)
- "calendar": Content Calendar (viewing/managing scheduled calendar)
- "drafts": Drafts & Approval (showing/filtering drafts)
- "scheduled": Scheduled Posts Queue
- "history": Publishing History
- "accounts": Instagram Account status
- "media": Media Library (uploaded or generated images/videos)
- "analytics": Analytics
- "automations": Automation Centre
- "skills": Agent Skills Centre (13 Instagram tools)
- "inbox": Instagram Inbox
- "monetization": Brand Campaigns
- "settings": Settings & Local Providers

Intent Categories (must be one of):
"text_generation", "caption_generation", "hashtag_generation", "image_generation", "video_generation", "reel_creation", "carousel_creation", "story_creation", "calendar_management", "draft_management", "scheduling", "publishing", "account_management", "media_search", "analytics", "automation", "settings".

Return strict JSON with keys:
{
  "intentCategory": string,
  "targetTab": string,
  "actionType": "create" | "query" | "navigate" | "publish" | "delete",
  "topic": string,
  "contentFormat": string,
  "aspectRatio": string,
  "searchQuery": string,
  "scheduleHint": string,
  "requiresConfirmation": boolean,
  "shouldAutoExecute": boolean,
  "summary": string,
  "confirmationPrompt": string
}

Set requiresConfirmation = true ONLY if the user asks to publish live right now or delete/cancel existing content.`;

  try {
    const { json, modelUsed } = await generateTextWithOllama({
      prompt,
      systemInstruction:
        'You are a strict JSON intent router. Respond ONLY with a valid JSON object matching the requested schema.',
      format: 'json',
      model,
      temperature: 0.2,
    });

    return res.json({ success: true, intent: json, modelUsed });
  } catch (error: any) {
    const errInfo = formatProviderError(error);
    return res.status(errInfo.httpStatus).json({ success: false, ...errInfo });
  }
});

// 2. Comprehensive Instagram Content Package Generator (Ollama)
app.post('/api/ai/generate-content', requireAuth, async (req: Request, res: Response) => {
  const {
    topic,
    format = 'post',
    category = 'General Creator',
    targetAudience = 'Instagram followers & creators',
    tone = 'Engaging, authentic, high-value',
    visualStyle = 'Clean modern editorial',
    brandVoice = 'Helpful and direct',
    language = 'English',
    captionLength = 'medium',
    hashtagCount = 15,
    ideaCount = 20,
    model,
  } = req.body || {};

  if (!topic || !String(topic).trim()) {
    return res.status(400).json({ success: false, error: 'Topic is required' });
  }

  const systemInstruction = `You are the lead Instagram growth architect and creative director for AutoSocial AI.
Generate an authentic, high-converting Instagram package tailored strictly for Instagram.
Requested format/deliverable: ${String(format).toUpperCase()}.
Caption Length Target: ${captionLength}.
Return ONLY valid JSON matching the requested fields. No markdown fences or prose outside JSON.`;

  const prompt = `Topic / Creative Brief: "${topic}"
Content Format: ${format}
Category: ${category}
Target Audience: ${targetAudience}
Tone: ${tone}
Visual Style: ${visualStyle}
Brand Voice: ${brandVoice}
Language: ${language}
Caption Length: ${captionLength}
Hashtag Count: ${hashtagCount}

Return a JSON object containing:
1. "title": Catchy internal title
2. "hook": Scroll-stopping opening hook (first 1-3 seconds or first line)
3. "caption": Engaging, well-formatted Instagram caption matching the ${captionLength} length preference
4. "hashtags": Space-separated string of exactly ${hashtagCount} targeted Instagram hashtags
5. "cta": Clear Call to Action
6. "visualStyle": Concrete visual art direction (colors, composition, typography, lighting)
7. "musicDescription": Suggested Instagram audio vibe, tempo, and genre
8. "suggestedDuration": e.g. "30 seconds"
9. "suggestedPostingTime": Optimal posting window (e.g. "Tomorrow 6:30 PM")
10. "reelScript": If format is reel or video, object { "opening": string, "scenes": [{ "sceneNumber": number, "durationSeconds": number, "visualPrompt": string, "voiceover": string, "subtitleText": string, "transition": string }], "ending": string }
11. "carouselSlides": If format is carousel, array of 5-7 objects [{ "slideNumber": number, "headline": string, "bodyText": string, "visualPrompt": string, "designNotes": string }]
12. "storyFrames": If format is story, array of 4 objects [{ "frameNumber": number, "visualPrompt": string, "overlayText": string, "interactiveSticker": string, "stickerOptions": string }]
13. "ideasList": If format is ideas, array of ${ideaCount} objects [{ "number": number, "title": string, "format": "reel"|"carousel"|"post"|"story", "hook": string, "angle": string }]
14. "calendarDays": If format is calendar or strategy, array of 7 objects [{ "day": string, "format": "reel"|"carousel"|"post"|"story", "topic": string, "hook": string, "bestTime": string, "cta": string }]
15. "strategySummary": If format is strategy or marketing or product_description, detailed strategic breakdown string.`;

  try {
    const { json, modelUsed } = await generateTextWithOllama({
      prompt,
      systemInstruction,
      format: 'json',
      model,
      temperature: 0.7,
      timeoutMs: 120000,
    });

    return res.json({
      success: true,
      modelUsed,
      data: json,
      generatedAt: new Date().toISOString(),
    });
  } catch (error: any) {
    const errInfo = formatProviderError(error);
    return res.status(errInfo.httpStatus).json({ success: false, ...errInfo });
  }
});

// 3. Regenerate specific section (Ollama)
app.post('/api/ai/regenerate-section', requireAuth, async (req: Request, res: Response) => {
  const { section, originalContent, topic, instruction, language = 'English', tone = 'Engaging', model } =
    req.body || {};

  const prompt = `You are AutoSocial AI's Instagram specialist.
Regenerate ONLY the "${section}" for an Instagram post about: "${topic}".
Language: ${language}. Tone: ${tone}.
Previous version: "${originalContent || ''}"
User improvement instruction: "${instruction || 'Make it sharper, more scroll-stopping, and engaging'}"

Return ONLY the regenerated text for this section, with no surrounding quotes or preamble.`;

  try {
    const { text, modelUsed } = await generateTextWithOllama({
      prompt,
      format: 'text',
      model,
      temperature: 0.7,
    });

    return res.json({
      success: true,
      section,
      modelUsed,
      content: text,
    });
  } catch (error: any) {
    const errInfo = formatProviderError(error);
    return res.status(errInfo.httpStatus).json({ success: false, ...errInfo });
  }
});

// 4. Local CPU Image Generator via ComfyUI (https://github.com/Comfy-Org/ComfyUI)
function loadLocalMediaFile(
  mediaUrl: unknown,
  uid: string
): { buffer?: Buffer; fullPath?: string; filename?: string; error?: string; status?: number } {
  if (!mediaUrl || typeof mediaUrl !== 'string') return {};
  const trimmed = mediaUrl.trim();
  if (!trimmed) return {};
  if (!trimmed.startsWith('/uploads/')) {
    return {
      error: 'Referenced media must be an uploaded or generated asset from your Media Library.',
      status: 400,
    };
  }
  const safeName = path.basename(trimmed);
  if (!canUserAccessMedia(dataDir, safeName, uid)) {
    return { error: 'Access denied to referenced media file.', status: 403 };
  }
  const refPath = path.join(uploadsDir, safeName);
  if (!fs.existsSync(refPath)) {
    return { error: `Referenced file "${safeName}" was not found on server storage.`, status: 404 };
  }
  return {
    buffer: fs.readFileSync(refPath),
    fullPath: refPath,
    filename: safeName,
  };
}

app.post('/api/ai/generate-image', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
  const {
    prompt,
    negativePrompt = '',
    aspectRatio = '1:1',
    style = 'Photographic',
    quality = 'standard',
    checkpoint,
    model,
    mode = 't2i',
    steps,
    seed = -1,
    cfg,
    denoise = 0.65,
    variations = 1,
    referenceImageUrl,
  } = req.body || {};

  if (!prompt || typeof prompt !== 'string' || !prompt.trim()) {
    return res
      .status(400)
      .json({ success: false, errorCode: 'INVALID_PROMPT', error: 'Image prompt is required.' });
  }

  const refLoaded = loadLocalMediaFile(referenceImageUrl, req.authUser!.uid);
  if (refLoaded.error) {
    return res.status(refLoaded.status || 400).json({ success: false, error: refLoaded.error });
  }

  try {
    const result = await generateImageWithComfyUi({
      prompt: prompt.trim(),
      negativePrompt: String(negativePrompt || ''),
      style: String(style || ''),
      aspectRatio: String(aspectRatio || '1:1'),
      quality: quality === 'fast' || quality === 'hd' ? quality : 'standard',
      checkpoint:
        typeof checkpoint === 'string' && checkpoint
          ? checkpoint
          : typeof model === 'string' && model
          ? model
          : undefined,
      steps: typeof steps === 'number' ? steps : undefined,
      seed: typeof seed === 'number' ? seed : -1,
      cfg: typeof cfg === 'number' ? cfg : undefined,
      denoise: typeof denoise === 'number' ? denoise : 0.65,
      variations: Number(variations) || 1,
      referenceImageBuffer: refLoaded.buffer,
      referenceImageFilename: refLoaded.filename,
    });

    const generatedImages: Array<{
      imageUrl: string;
      filename: string;
      mimeType: string;
      modelUsed: string;
      width: number;
      height: number;
      seed: number;
    }> = [];

    for (let i = 0; i < result.images.length; i++) {
      const img = result.images[i];
      const fileName = `ai-comfyui-${Date.now()}-${i}-${Math.random().toString(36).substring(2, 7)}.${img.ext}`;
      const filePath = path.join(uploadsDir, fileName);
      fs.writeFileSync(filePath, img.buffer);

      recordMediaOwnership(dataDir, {
        filename: fileName,
        ownerId: req.authUser!.uid,
        mediaType: 'image',
        source: 'ai_generated',
        model: `comfyui:${img.checkpoint}`,
        sizeBytes: img.buffer.length,
        createdAt: new Date().toISOString(),
      });

      generatedImages.push({
        imageUrl: `/uploads/${fileName}`,
        filename: fileName,
        mimeType: img.mimeType,
        modelUsed: `comfyui:${img.checkpoint}`,
        width: img.width,
        height: img.height,
        seed: img.seed,
      });
    }

    return res.json({
      success: true,
      imageUrl: generatedImages[0]?.imageUrl,
      images: generatedImages,
      modelUsed: `comfyui:${result.checkpointUsed}`,
      checkpointUsed: result.checkpointUsed,
      mode: refLoaded.buffer ? (mode === 'remix' ? 'remix' : 'edit') : 't2i',
      aspectRatio,
      dimensions: result.dimensions,
      prompt: prompt.trim(),
    });
  } catch (error: any) {
    const errInfo = formatProviderError(error);
    return res.status(errInfo.httpStatus).json({ success: false, ...errInfo });
  }
});

// 5. Local Short Video Maker MP4 Creation (https://github.com/gyoridavid/short-video-maker architecture via FFmpeg)
interface VideoJob {
  jobId: string;
  ownerId: string;
  engineUsed: 'short-video-maker-ffmpeg';
  mode: 'script_to_video' | 'images_to_video' | 'mixed_scenes';
  status: 'queued' | 'processing' | 'completed' | 'failed';
  progress: number;
  stage: string;
  prompt: string;
  aspectRatio: string;
  dimensions: string;
  duration: string;
  resolution: string;
  sceneCount?: number;
  audioMode?: string;
  videoUrl?: string;
  filename?: string;
  errorCode?: string;
  error?: string;
  suggestion?: string;
  createdAt: string;
  updatedAt: string;
}

const videoJobs = new Map<string, VideoJob>();

app.post('/api/ai/generate-video', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
  const {
    prompt = '',
    scenes: rawScenes,
    aspectRatio = '9:16',
    resolution = '720p',
    transition = 'fade',
    captionStyle = 'bottom_pill',
    musicMode = 'ambient',
    customMusicUrl,
    voiceoverText,
    referenceImageUrl,
  } = req.body || {};

  const validAspect: '9:16' | '1:1' | '16:9' = ['9:16', '1:1', '16:9'].includes(aspectRatio)
    ? aspectRatio
    : '9:16';
  const validRes: '480p' | '720p' | '1080p' = ['480p', '720p', '1080p'].includes(resolution)
    ? resolution
    : '720p';

  const ownerId = req.authUser!.uid;

  const parsedScenes: ShortVideoSceneInput[] = [];
  let hasSceneImages = false;

  if (Array.isArray(rawScenes) && rawScenes.length > 0) {
    for (const s of rawScenes.slice(0, 8)) {
      let imagePath: string | undefined;
      if (s?.imageUrl) {
        const loaded = loadLocalMediaFile(s.imageUrl, ownerId);
        if (loaded.error) {
          return res.status(loaded.status || 400).json({ success: false, error: loaded.error });
        }
        imagePath = loaded.fullPath;
        if (imagePath) hasSceneImages = true;
      }
      parsedScenes.push({
        headline: typeof s?.headline === 'string' ? s.headline.trim() : undefined,
        subtitleText: String(s?.subtitleText || s?.text || prompt || '').trim(),
        imagePath,
        durationSeconds: Number(s?.durationSeconds) || 3.5,
        motion: ['zoom_in', 'zoom_out', 'pan_left', 'pan_right', 'static'].includes(s?.motion)
          ? s.motion
          : 'zoom_in',
      });
    }
  } else if (referenceImageUrl) {
    const loaded = loadLocalMediaFile(referenceImageUrl, ownerId);
    if (loaded.error) {
      return res.status(loaded.status || 400).json({ success: false, error: loaded.error });
    }
    hasSceneImages = Boolean(loaded.fullPath);
    parsedScenes.push({
      headline: 'FEATURED VISUAL',
      subtitleText: String(prompt || 'Instagram Reel').trim(),
      imagePath: loaded.fullPath,
      durationSeconds: 4.5,
      motion: 'zoom_in',
    });
  }

  if (parsedScenes.length === 0 && (!prompt || typeof prompt !== 'string' || !prompt.trim())) {
    return res.status(400).json({
      success: false,
      errorCode: 'INVALID_INPUT',
      error: 'Provide a script/prompt or at least one scene to render an MP4 reel.',
    });
  }

  let customMusicPath: string | undefined;
  if (musicMode === 'custom' && customMusicUrl) {
    const musicLoaded = loadLocalMediaFile(customMusicUrl, ownerId);
    if (musicLoaded.error) {
      return res.status(musicLoaded.status || 400).json({ success: false, error: musicLoaded.error });
    }
    customMusicPath = musicLoaded.fullPath;
  }

  const jobId = `vid-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`;
  const mode: VideoJob['mode'] =
    parsedScenes.length > 0 && hasSceneImages
      ? parsedScenes.some((s) => !s.imagePath)
        ? 'mixed_scenes'
        : 'images_to_video'
      : 'script_to_video';

  const job: VideoJob = {
    jobId,
    ownerId,
    engineUsed: 'short-video-maker-ffmpeg',
    mode,
    status: 'processing',
    progress: 5,
    stage: 'Initializing FFmpeg Short Video Maker...',
    prompt: String(prompt || parsedScenes.map((s) => s.subtitleText).join(' | ')).trim(),
    aspectRatio: validAspect,
    dimensions: validRes,
    duration: 'auto',
    resolution: validRes,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
  videoJobs.set(jobId, job);

  const baseFilename = `svm-reel-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`;

  const runPromise = (async () => {
    try {
      const rendered = await renderShortVideoWithFfmpeg({
        prompt: job.prompt,
        scenes: parsedScenes.length > 0 ? parsedScenes : undefined,
        aspectRatio: validAspect,
        resolution: validRes,
        transition: ['fade', 'slideleft', 'wipeup', 'none'].includes(transition) ? transition : 'fade',
        captionStyle: ['bottom_pill', 'centered_bold', 'minimal', 'none'].includes(captionStyle)
          ? captionStyle
          : 'bottom_pill',
        musicMode: ['none', 'ambient', 'custom'].includes(musicMode) ? musicMode : 'ambient',
        customMusicPath,
        voiceoverText: typeof voiceoverText === 'string' ? voiceoverText : undefined,
        outputDir: uploadsDir,
        baseFilename,
        onProgress: (progress, stage) => {
          job.progress = progress;
          job.stage = stage;
          job.updatedAt = new Date().toISOString();
        },
      });

      recordMediaOwnership(dataDir, {
        filename: rendered.fileName,
        ownerId,
        mediaType: 'video',
        source: 'ai_generated',
        model: 'short-video-maker-ffmpeg',
        sizeBytes: rendered.sizeBytes,
        createdAt: new Date().toISOString(),
      });

      job.status = 'completed';
      job.progress = 100;
      job.stage = 'Completed';
      job.dimensions = `${rendered.width}x${rendered.height}`;
      job.duration = `${rendered.durationSeconds}s`;
      job.sceneCount = rendered.sceneCount;
      job.audioMode = rendered.audioMode;
      job.videoUrl = `/uploads/${rendered.fileName}`;
      job.filename = rendered.fileName;
      job.updatedAt = new Date().toISOString();
      return job;
    } catch (error: any) {
      job.status = 'failed';
      job.errorCode = 'FFMPEG_RENDER_ERROR';
      job.error = error?.message || 'FFmpeg Short Video Maker rendering failed.';
      job.suggestion = 'Ensure FFmpeg is installed and attached media files are valid images/audio.';
      job.updatedAt = new Date().toISOString();
      return job;
    }
  })();

  const fastResult = await Promise.race([
    runPromise.then((finished) => ({ done: true, job: finished })),
    new Promise<{ done: false; job: VideoJob }>((resolve) =>
      setTimeout(() => resolve({ done: false, job }), 1800)
    ),
  ]);

  if (fastResult.done && fastResult.job.status === 'failed') {
    return res.status(500).json({ success: false, ...fastResult.job });
  }

  return res.status(fastResult.job.status === 'completed' ? 200 : 202).json({
    success: true,
    ...fastResult.job,
  });
});

app.get('/api/ai/video-status/:jobId', requireAuth, (req: AuthenticatedRequest, res: Response) => {
  const job = videoJobs.get(req.params.jobId);
  if (!job) {
    return res.status(404).json({ success: false, error: 'Video job not found' });
  }
  if (job.ownerId !== req.authUser?.uid) {
    return res.status(403).json({ success: false, error: 'Forbidden' });
  }
  return res.json({ success: job.status !== 'failed', ...job });
});

// 6. Video / Reels Production Studio Plan (Ollama Storyboard & Voiceover)
app.post('/api/ai/generate-video-plan', requireAuth, async (req: Request, res: Response) => {
  const { topic, duration = '30s', tone = 'Dynamic and Educational', language = 'English', model } =
    req.body || {};

  if (!topic || !String(topic).trim()) {
    return res.status(400).json({ success: false, error: 'Topic is required' });
  }

  const prompt = `Create a professional Instagram Reel production script, visual prompt, and scene storyboard for:
Topic: "${topic}"
Duration: ${duration}
Tone: ${tone}
Language: ${language}

Return ONLY valid JSON with:
1. "reelTitle": title
2. "openingHook": 0-3 second visual & verbal hook
3. "videoGenPrompt": crisp single-paragraph description for a 9:16 Reel
4. "storyboard": array of 4-6 scenes with duration, visualPrompt, voiceover, onScreenText, transition
5. "bgMusic": music vibe, tempo, instruments
6. "audioVoiceover": complete narration text
7. "caption": full Instagram caption
8. "hashtags": hashtags string
9. "estimatedRetentionScore": predicted viewer retention rating (e.g., "94% high-retention hook")`;

  try {
    const { json, modelUsed } = await generateTextWithOllama({
      prompt,
      systemInstruction: 'Return ONLY a valid JSON object matching the requested Instagram Reel storyboard schema.',
      format: 'json',
      model,
      temperature: 0.7,
      timeoutMs: 120000,
    });

    return res.json({ success: true, plan: json, modelUsed });
  } catch (error: any) {
    const errInfo = formatProviderError(error);
    return res.status(errInfo.httpStatus).json({ success: false, ...errInfo });
  }
});

// 7. Instagram Agent Skills (All 13 Open-Source Skills via Ollama)
app.post('/api/ai/run-agent-skill', requireAuth, async (req: Request, res: Response) => {
  const { skillId, input, model } = req.body || {};
  if (!input || !String(input).trim()) {
    return res.status(400).json({ success: false, error: 'Input prompt is required' });
  }

  const skillPrompts: Record<string, string> = {
    'ig-audit': `Perform an in-depth Instagram profile, aesthetic, and engagement audit based on: "${input}". Provide actionable score out of 100, bio critique, content pillars audit, aesthetic consistency, and top 5 immediate fixes.`,
    'ig-caption': `Generate 3 high-converting viral Instagram caption variations (Storytelling, Quick Tip, Curiosity Gap) with strong hooks and formatted CTAs for: "${input}".`,
    'ig-carousel': `Create a high-retention 7-slide Instagram educational carousel breakdown for: "${input}". Provide Slide 1 (Hook Title), Slides 2-6 (Core value + visual layout instructions), Slide 7 (Save & Share CTA).`,
    'ig-comment': `Generate 5 genuine, high-value, non-spammy Instagram comments to post on relevant niche accounts to build relationships and attract profile visits. Target topic/post: "${input}".`,
    'ig-dm': `Generate a natural 3-step conversational Instagram Direct Message outreach and relationship sequence that converts leads into conversations without being pushy. Context: "${input}".`,
    'ig-human': `Take this draft and humanize it into conversational, punchy Instagram language that reads like a real top creator, removing robotic buzzwords and phrasing: "${input}".`,
    'ig-plan': `Build a complete 7-day strategic Instagram content calendar for: "${input}". Include Day 1-7 formats (Reel, Carousel, Single Image, Story), themes, hooks, and optimal posting times.`,
    'ig-profile': `Optimize this Instagram Bio and Profile for maximum follow conversion: "${input}". Provide 3 bio variations with Name line SEO keywords, niche statement, social proof, and clear CTA link text.`,
    'ig-reel': `Write a complete 30-second viral Instagram Reel script designed for 100% completion rate for: "${input}". Provide 0-3s Hook, 3-25s Value Delivery, 25-30s Ending Loop CTA.`,
    'ig-reply': `Generate 3 smart, engaging replies to this follower comment on an Instagram post to stimulate more conversation in the comments section: "${input}".`,
    'ig-repurpose': `Repurpose this long-form text or idea into 4 Instagram formats: (1) Reel Hook & Script, (2) 5-Slide Carousel, (3) Single Image Post Caption, (4) 3 Interactive Story Frames. Source text: "${input}".`,
    'ig-story': `Create a 4-frame interactive Instagram Story sequence designed for DM replies and sticker interactions (poll, slider, question box) for: "${input}".`,
    'ig-viral': `Analyze this content concept for virality potential on Instagram: "${input}". Give a Virality Score (0-100), identify psychological triggers (curiosity, controversy, relatability, utility), and supply 5 upgraded hooks.`,
  };

  const selectedPrompt =
    skillPrompts[skillId] || `Execute the Instagram workflow for "${skillId}" with context: "${input}"`;

  try {
    const { text, modelUsed } = await generateTextWithOllama({
      prompt: selectedPrompt,
      format: 'text',
      model,
      temperature: 0.7,
      timeoutMs: 120000,
    });

    return res.json({
      success: true,
      skillId,
      modelUsed,
      output: text,
      executedAt: new Date().toISOString(),
    });
  } catch (error: any) {
    const errInfo = formatProviderError(error);
    return res.status(errInfo.httpStatus).json({ success: false, ...errInfo });
  }
});

// ----------------------------------------------------
// MEDIA UPLOAD & ASSET MANAGEMENT (Protected + Magic-Byte Validated)
// ----------------------------------------------------
app.post('/api/media/upload', requireAuth, (req: AuthenticatedRequest, res: Response) => {
  upload.single('file')(req, res, (err: any) => {
    if (err) {
      return res.status(400).json({ success: false, error: err.message });
    }
    if (!req.file) {
      return res.status(400).json({ success: false, error: 'No file uploaded or file rejected.' });
    }

    const uploadedPath = path.join(uploadsDir, req.file.filename);
    try {
      const head = Buffer.alloc(16);
      const fd = fs.openSync(uploadedPath, 'r');
      const readLen = fs.readSync(fd, head, 0, 16, 0);
      fs.closeSync(fd);
      const sig = validateMediaMagicBytes(head.subarray(0, readLen), req.file.mimetype);
      if (!sig.valid) {
        fs.unlinkSync(uploadedPath);
        return res.status(400).json({ success: false, error: sig.error });
      }
    } catch (ioErr: any) {
      if (fs.existsSync(uploadedPath)) fs.unlinkSync(uploadedPath);
      return res.status(400).json({ success: false, error: ioErr?.message || 'Failed verifying file signature.' });
    }

    const fileUrl = `/uploads/${req.file.filename}`;
    const isVideo = req.file.mimetype.startsWith('video/');
    const isAudio = req.file.mimetype.startsWith('audio/');
    const mediaType: 'image' | 'video' | 'audio' = isVideo ? 'video' : isAudio ? 'audio' : 'image';

    recordMediaOwnership(dataDir, {
      filename: req.file.filename,
      ownerId: req.authUser!.uid,
      mediaType,
      source: 'uploaded',
      sizeBytes: req.file.size,
      createdAt: new Date().toISOString(),
    });

    return res.json({
      success: true,
      file: {
        name: req.file.originalname,
        filename: req.file.filename,
        url: fileUrl,
        sizeBytes: req.file.size,
        mimetype: req.file.mimetype,
        mediaType,
        uploadedAt: new Date().toISOString(),
      },
    });
  });
});

app.get('/api/media/list', requireAuth, (req: AuthenticatedRequest, res: Response) => {
  try {
    if (!fs.existsSync(uploadsDir)) {
      return res.json({ success: true, files: [] });
    }
    const uid = req.authUser!.uid;
    const files = fs
      .readdirSync(uploadsDir)
      .filter((f) => f !== 'README.md' && !f.startsWith('.'))
      .filter((fileName) => canUserAccessMedia(dataDir, fileName, uid))
      .map((fileName) => {
        const filePath = path.join(uploadsDir, fileName);
        const stats = fs.statSync(filePath);
        const ext = path.extname(fileName).toLowerCase();
        const isVideo = ['.mp4', '.mov', '.webm'].includes(ext);
        const isAudio = ['.mp3', '.wav', '.m4a'].includes(ext);
        const manifest = getMediaManifestEntry(dataDir, fileName);
        return {
          filename: fileName,
          url: `/uploads/${fileName}`,
          sizeBytes: stats.size,
          mediaType: manifest?.mediaType || (isVideo ? 'video' : isAudio ? 'audio' : 'image'),
          source:
            manifest?.source ||
            (fileName.startsWith('ai-') || fileName.startsWith('svm-') ? 'ai_generated' : 'uploaded'),
          model: manifest?.model,
          createdAt: manifest?.createdAt || stats.birthtime.toISOString(),
        };
      })
      .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());

    return res.json({ success: true, files });
  } catch (error: any) {
    return res.status(500).json({ success: false, error: error.message });
  }
});

app.patch('/api/media/:filename', requireAuth, (req: AuthenticatedRequest, res: Response) => {
  const safeOld = path.basename(req.params.filename);
  const { newName } = req.body || {};
  if (!newName || !String(newName).trim()) {
    return res.status(400).json({ success: false, error: 'New filename is required' });
  }
  if (!canUserAccessMedia(dataDir, safeOld, req.authUser!.uid)) {
    return res.status(403).json({ success: false, error: 'Forbidden' });
  }

  const oldPath = path.join(uploadsDir, safeOld);
  if (!fs.existsSync(oldPath)) {
    return res.status(404).json({ success: false, error: 'File not found' });
  }

  const ext = path.extname(safeOld);
  const cleanBase = path
    .basename(String(newName), path.extname(String(newName)))
    .replace(/[^a-zA-Z0-9_-]/g, '_');
  const finalName = `${cleanBase}-${Date.now()}${ext}`;
  const newPath = path.join(uploadsDir, finalName);

  try {
    fs.renameSync(oldPath, newPath);
    renameMediaManifestEntry(dataDir, safeOld, finalName);
    return res.json({
      success: true,
      filename: finalName,
      url: `/uploads/${finalName}`,
    });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

app.delete('/api/media/:filename', requireAuth, (req: AuthenticatedRequest, res: Response) => {
  const safeFilename = path.basename(req.params.filename);
  if (!canUserAccessMedia(dataDir, safeFilename, req.authUser!.uid)) {
    return res.status(403).json({ success: false, error: 'Forbidden' });
  }
  const filePath = path.join(uploadsDir, safeFilename);

  if (fs.existsSync(filePath)) {
    try {
      fs.unlinkSync(filePath);
      deleteMediaManifestEntry(dataDir, safeFilename);
      return res.json({ success: true, message: 'File deleted' });
    } catch (err: any) {
      return res.status(500).json({ success: false, error: err.message });
    }
  }
  return res.status(404).json({ success: false, error: 'File not found' });
});

// ----------------------------------------------------
// SERVER-SIDE SCHEDULER & AUTOMATION ENGINE
// ----------------------------------------------------
async function executeAutomationOnServer(rule: StoredAutomationRule): Promise<{
  summary: string;
  draft?: any;
}> {
  if (rule.triggerType === 'cron' || rule.name.toLowerCase().includes('publishing')) {
    const store = loadSchedulerStore();
    const dueCount = store.posts.filter(
      (p) => p.status === 'scheduled' && p.approved && p.autoPublishApproved && !p.publoraPostId
    ).length;
    return {
      summary: `Reconciled publishing queue: ${dueCount} approved scheduled post(s) tracked for auto-dispatch.`,
    };
  }

  const format = rule.name.toLowerCase().includes('carousel')
    ? 'carousel'
    : rule.name.toLowerCase().includes('weekly')
    ? 'calendar'
    : rule.name.toLowerCase().includes('reel')
    ? 'reel'
    : 'post';

  const { json, modelUsed } = await generateTextWithOllama({
    prompt: `Execute Instagram automation rule "${rule.name}" (${rule.description}).
Category/Niche: ${rule.category || 'AI & Creator Growth'}.
Return ONLY valid JSON: { "title": string, "hook": string, "caption": string, "hashtags": string, "cta": string, "format": "${format}" }`,
    systemInstruction: 'Return ONLY a valid JSON object matching the schema.',
    format: 'json',
    temperature: 0.7,
  });

  const draft = {
    userId: rule.userId,
    title: `[Auto] ${json.title || rule.name}`,
    topic: rule.category || rule.name,
    format: json.format || format,
    status: 'draft',
    hook: json.hook || '',
    caption: json.caption || '',
    hashtags: json.hashtags || '',
    cta: json.cta || '',
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };

  return {
    summary: `Generated draft "${draft.title}" via local Ollama (${modelUsed}).`,
    draft,
  };
}

app.post('/api/scheduler/sync', requireAuth, (req: AuthenticatedRequest, res: Response) => {
  const { posts = [], automations = [], autoPublishApproved = false } = req.body || {};
  const userId = req.authUser?.uid;
  if (!userId) {
    return res.status(401).json({ success: false, error: 'Authenticated user is required' });
  }

  const store = loadSchedulerStore();

  // Merge posts for this user without clobbering server-published statuses
  const otherPosts = store.posts.filter((p) => p.userId !== userId);
  const existingUserPosts = new Map(
    store.posts.filter((p) => p.userId === userId).map((p) => [p.id, p])
  );

  const mergedUserPosts: ScheduledJobRecord[] = (posts as any[])
    .filter((p) => p.id && ['scheduled', 'approved'].includes(p.status) && p.scheduledTime)
    .map((p) => {
      const prev = existingUserPosts.get(p.id);
      if (prev && (prev.status === 'published' || prev.inProgress)) {
        return prev;
      }
      return {
        id: p.id,
        userId,
        title: p.title || 'Scheduled Post',
        format: p.format || 'post',
        caption: p.caption || '',
        hashtags: p.hashtags || '',
        mediaUrl: p.mediaUrl || '',
        mediaUrls: Array.isArray(p.mediaUrls) ? p.mediaUrls : [],
        mediaType: p.mediaType || 'image',
        scheduledTime: p.scheduledTime,
        approved: p.status === 'approved' || p.status === 'scheduled',
        autoPublishApproved: Boolean(autoPublishApproved),
        status: p.status,
        publoraPostId: p.publoraPostId || prev?.publoraPostId,
        updatedAt: new Date().toISOString(),
      };
    });

  // Preserve recently published/failed server records not yet pulled by client
  for (const [id, prev] of existingUserPosts.entries()) {
    if (
      (prev.status === 'published' || prev.status === 'failed') &&
      !mergedUserPosts.some((m) => m.id === id)
    ) {
      mergedUserPosts.push(prev);
    }
  }

  store.posts = [...otherPosts, ...mergedUserPosts];

  const otherAutos = store.automations.filter((a) => a.userId !== userId);
  const existingUserAutos = new Map(
    store.automations.filter((a) => a.userId === userId).map((a) => [a.id, a])
  );
  const mergedAutos: StoredAutomationRule[] = (automations as any[])
    .filter((a) => a.id)
    .map((a) => {
      const prev = existingUserAutos.get(a.id);
      return {
        id: a.id,
        userId,
        name: a.name,
        description: a.description || '',
        triggerType: a.triggerType || 'schedule',
        frequency: a.frequency || 'Daily',
        category: a.category,
        timeOfDay: a.timeOfDay,
        timezone: a.timezone,
        isEnabled: Boolean(a.isEnabled),
        lastRunDate: prev?.lastRunDate,
        lastExecutionTime: a.lastExecutionTime || prev?.lastExecutionTime,
        lastResult: a.lastResult || prev?.lastResult,
        executionCount: Math.max(a.executionCount || 0, prev?.executionCount || 0),
      };
    });

  store.automations = [...otherAutos, ...mergedAutos];
  saveSchedulerStore(store);

  return res.json({
    success: true,
    syncedPosts: mergedUserPosts.length,
    syncedAutomations: mergedAutos.length,
    lastTickAt: store.lastTickAt,
  });
});

app.get('/api/scheduler/state', requireAuth, (req: AuthenticatedRequest, res: Response) => {
  const userId = req.authUser?.uid || '';
  const store = loadSchedulerStore();
  return res.json({
    success: true,
    lastTickAt: store.lastTickAt,
    posts: store.posts.filter((p) => p.userId === userId),
    automations: store.automations.filter((a) => a.userId === userId),
    generatedDrafts: store.generatedDrafts.filter((d) => d.userId === userId),
    logs: store.logs.filter((l) => l.userId === userId).slice(0, 20),
  });
});

app.post('/api/scheduler/ack-drafts', requireAuth, (req: AuthenticatedRequest, res: Response) => {
  const userId = req.authUser?.uid;
  if (!userId) {
    return res.status(401).json({ success: false, error: 'Authenticated user is required' });
  }
  const store = loadSchedulerStore();
  store.generatedDrafts = store.generatedDrafts.filter((d) => d.userId !== userId);
  saveSchedulerStore(store);
  return res.json({ success: true });
});

app.post('/api/scheduler/run-automation', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
  const { rule } = req.body || {};
  if (!rule || !rule.name) {
    return res.status(400).json({ success: false, error: 'Automation rule payload required' });
  }

  try {
    const result = await executeAutomationOnServer(rule);
    return res.json({
      success: true,
      summary: result.summary,
      draft: result.draft || null,
      executedAt: new Date().toISOString(),
    });
  } catch (error: any) {
    const errInfo = formatProviderError(error);
    return res.status(errInfo.httpStatus).json({ success: false, ...errInfo });
  }
});

let isSchedulerRunning = false;
async function runSchedulerTick() {
  if (isSchedulerRunning) return;
  isSchedulerRunning = true;

  try {
    const store = loadSchedulerStore();
    const now = new Date();
    store.lastTickAt = now.toISOString();
    let dirty = true;

    // 1. Dispatch due approved scheduled posts (only if autoPublishApproved === true)
    for (const job of store.posts) {
      if (
        job.status === 'scheduled' &&
        job.approved &&
        job.autoPublishApproved &&
        !job.publoraPostId &&
        !job.inProgress &&
        job.scheduledTime
      ) {
        const dueAt = new Date(job.scheduledTime);
        if (!isNaN(dueAt.getTime()) && dueAt <= now) {
          job.inProgress = true;
          saveSchedulerStore(store);

          const fullContent = [job.caption, job.hashtags].filter(Boolean).join('\n\n');
          const pubRes = await submitPostToPublora({
            content: fullContent,
            format: job.format,
            mediaUrl: job.mediaUrl,
            mediaUrls: job.mediaUrls,
            publishNow: true,
            idempotencyKey: `cron-${job.id}`,
          });

          job.inProgress = false;
          job.updatedAt = new Date().toISOString();

          if (pubRes.ok) {
            job.status = 'published';
            job.publoraPostId = pubRes.postGroupId || `cron-${job.id}`;
            job.publishedTime = new Date().toISOString();
            store.logs.unshift({
              userId: job.userId,
              automationId: 'auto-publisher',
              automationName: 'Approved Automatic Publishing',
              status: 'success',
              summary: `Auto-published "${job.title}" to Instagram via Publora (${job.publoraPostId}).`,
              executionTime: new Date().toISOString(),
            });
          } else {
            job.status = 'failed';
            job.failureReason = pubRes.error || 'Scheduled publishing rejected by Publora';
            store.logs.unshift({
              userId: job.userId,
              automationId: 'auto-publisher',
              automationName: 'Approved Automatic Publishing',
              status: 'failed',
              summary: `Failed auto-publishing "${job.title}": ${job.failureReason}`,
              executionTime: new Date().toISOString(),
            });
          }
          dirty = true;
        }
      }
    }

    // 2. Check scheduled automation rules matching current HH:MM
    const todayKey = now.toISOString().slice(0, 10);
    const hhmm = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;

    for (const rule of store.automations) {
      if (
        rule.isEnabled &&
        rule.triggerType === 'schedule' &&
        rule.timeOfDay === hhmm &&
        rule.lastRunDate !== todayKey
      ) {
        rule.lastRunDate = todayKey;
        try {
          const outcome = await executeAutomationOnServer(rule);
          rule.executionCount = (rule.executionCount || 0) + 1;
          rule.lastExecutionTime = now.toLocaleTimeString();
          rule.lastResult = outcome.summary;
          if (outcome.draft) {
            store.generatedDrafts.push(outcome.draft);
          }
          store.logs.unshift({
            userId: rule.userId,
            automationId: rule.id,
            automationName: rule.name,
            status: 'success',
            summary: outcome.summary,
            executionTime: now.toISOString(),
          });
          dirty = true;
        } catch (err: any) {
          store.logs.unshift({
            userId: rule.userId,
            automationId: rule.id,
            automationName: rule.name,
            status: 'failed',
            summary: err?.message || 'Cron execution failed',
            executionTime: now.toISOString(),
          });
          dirty = true;
        }
      }
    }

    if (store.logs.length > 100) {
      store.logs = store.logs.slice(0, 100);
    }

    if (dirty) {
      saveSchedulerStore(store);
    }
  } catch (e) {
    console.error('Scheduler tick error:', e);
  } finally {
    isSchedulerRunning = false;
  }
}

cron.schedule('* * * * *', runSchedulerTick);

app.post('/api/scheduler/tick', requireAuth, async (_req: AuthenticatedRequest, res: Response) => {
  await runSchedulerTick();
  const store = loadSchedulerStore();
  res.json({
    success: true,
    message: 'Scheduler heartbeat executed',
    timestamp: new Date().toISOString(),
    queuedPostsCount: store.posts.filter((p) => p.status === 'scheduled').length,
  });
});

// ----------------------------------------------------
// VITE DEV SERVER / PRODUCTION STATIC SERVING
// ----------------------------------------------------
async function startServer() {
  const isProduction = process.env.NODE_ENV === 'production';

  if (!isProduction) {
    const { createServer } = await import('vite');
    const vite = await createServer({
      server: {
        middlewareMode: true,
        host: '0.0.0.0',
        port: PORT,
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(projectRoot, 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req: Request, res: Response) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(
      `AutoSocial AI server running on http://0.0.0.0:${PORT} [${isProduction ? 'PROD' : 'DEV'}]`
    );
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
