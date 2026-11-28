import { auth } from '../lib/firebase';

export interface OllamaModelInfo {
  name: string;
  sizeBytes: number;
  sizeGb: number;
  parameterSize?: string;
  quantization?: string;
  family?: string;
  ramCompatible8Gb: boolean;
}

export interface OllamaRecommendedModel {
  id: string;
  label: string;
  sizeApprox: string;
  bestFor: string;
  ramRequirementGb: number;
  pullCommand: string;
}

export interface ProvidersStatusResponse {
  success?: boolean;
  system: {
    platform: string;
    arch: string;
    cpuModel: string;
    cpuCores: number;
    ramTotalGb: number;
    ramFreeGb: number;
    diskFreeGb: number | null;
    nodeVersion: string;
    python: { available: boolean; path?: string; version?: string };
    ffmpeg: { available: boolean; path?: string; version?: string };
    ffprobe: { available: boolean; path?: string; version?: string };
    ttsBinary: { available: boolean; path?: string; version?: string };
    windowsRecommendedProfile: string;
  };
  ollama: {
    online: boolean;
    url: string;
    activeModel: string | null;
    installedModels: OllamaModelInfo[];
    recommendedModels: OllamaRecommendedModel[];
    hardwareWarning?: string;
    error?: string;
    setupInstructions: {
      windowsCommand: string;
      startCommand: string;
      pullCommand: string;
      docsUrl: string;
    };
  };
  comfyui: {
    online: boolean;
    url: string;
    checkpoints: string[];
    defaultCheckpoint: string | null;
    executionMode: 'cpu' | 'gpu' | 'unknown';
    ramTotalGb?: number;
    ramFreeGb?: number;
    comfyVersion?: string;
    hardwareWarning?: string;
    error?: string;
    setupInstructions: {
      repoUrl: string;
      pythonVersion: string;
      startCommand: string;
      checkpointPathHint: string;
      recommendedCheckpoints: string[];
    };
  };
  videoEngine: {
    available: boolean;
    engine: 'short-video-maker-ffmpeg';
    ffmpegVersion?: string;
    ffprobeAvailable: boolean;
    ttsAvailable: boolean;
    ttsEngine?: string;
    notes: string;
    referenceRepo: string;
  };
  checkedAt?: string;
}

export interface ConfigStatusResponse {
  status: string;
  publora: {
    configured: boolean;
    message: string;
  };
  localProviders: {
    ollama: {
      online: boolean;
      url: string;
      activeModel: string | null;
      installedCount: number;
      message: string;
    };
    comfyui: {
      online: boolean;
      url: string;
      defaultCheckpoint: string | null;
      checkpointsCount: number;
      executionMode: string;
      message: string;
    };
    videoEngine: {
      available: boolean;
      engine: string;
      ttsAvailable: boolean;
      message: string;
    };
  };
  scheduler?: {
    active: boolean;
    queuedPostsCount: number;
    automationsCount: number;
    lastTickAt: string | null;
  };
  serverTime: string;
}

export interface PubloraConnectionResponse {
  success: boolean;
  connected: boolean;
  needsKey?: boolean;
  error?: string;
  instagramAccounts: Array<{
    id?: string;
    connectionId?: string;
    platformId?: string;
    accountId?: string;
    username?: string;
    name?: string;
    displayName?: string;
    platform?: string;
    profile_picture?: string;
    profilePictureUrl?: string;
    connectionStatus?: string;
    tokenStatus?: string;
    accessTokenExpiresAt?: string;
    publishingCapabilities?: string;
    planInfo?: string;
    [key: string]: any;
  }>;
  allConnectionsCount?: number;
  verifiedAt?: string;
}

export interface ShortVideoScenePayload {
  headline?: string;
  subtitleText: string;
  imageUrl?: string;
  durationSeconds?: number;
  motion?: 'zoom_in' | 'zoom_out' | 'pan_left' | 'pan_right' | 'static';
}

async function authFetch(input: RequestInfo | URL, init: RequestInit = {}): Promise<Response> {
  const headers = new Headers(init.headers || {});
  try {
    const token = await auth.currentUser?.getIdToken();
    if (token) {
      headers.set('Authorization', `Bearer ${token}`);
    }
  } catch {
    // ignore if unauthenticated
  }
  return fetch(input, {
    ...init,
    headers,
    credentials: 'include',
  });
}

export async function fetchConfigStatus(): Promise<ConfigStatusResponse> {
  const res = await authFetch('/api/config/status');
  return res.json();
}

export async function fetchProvidersStatus(): Promise<ProvidersStatusResponse> {
  const res = await authFetch('/api/providers/status');
  return res.json();
}

export async function pullOllamaModel(model: string): Promise<any> {
  const res = await authFetch('/api/providers/ollama/pull', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ model }),
  });
  return res.json();
}

// ----------------------------------------------------
// PUBLORA API CLIENT
// ----------------------------------------------------
export async function fetchPubloraConnections(): Promise<PubloraConnectionResponse> {
  const res = await authFetch('/api/publora/platform-connections');
  return res.json();
}

export async function testPubloraConnection(payload: any): Promise<any> {
  const res = await authFetch('/api/publora/test-connection', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  return res.json();
}

export async function publishPostViaPublora(postData: {
  caption?: string;
  content?: string;
  hashtags?: string;
  mediaUrl?: string;
  mediaUrls?: string[];
  coverUrl?: string;
  format?: string;
  platformId?: string;
  scheduledTime?: string;
  publishNow?: boolean;
  videoType?: 'REELS' | 'STORIES';
}): Promise<any> {
  const res = await authFetch('/api/publora/create-post', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Idempotency-Key': `autosoc-${Date.now()}-${Math.random().toString(36).substring(2, 9)}`,
    },
    body: JSON.stringify(postData),
  });
  return res.json();
}

export async function fetchPubloraPosts(params?: Record<string, string>): Promise<any> {
  const query = params ? `?${new URLSearchParams(params).toString()}` : '';
  const res = await authFetch(`/api/publora/list-posts${query}`);
  return res.json();
}

export async function fetchPubloraPostById(id: string): Promise<any> {
  const res = await authFetch(`/api/publora/get-post/${encodeURIComponent(id)}`);
  return res.json();
}

export async function updatePubloraPost(id: string, updates: any): Promise<any> {
  const res = await authFetch(`/api/publora/update-post/${encodeURIComponent(id)}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(updates),
  });
  return res.json();
}

export async function deletePubloraPost(id: string): Promise<any> {
  const res = await authFetch(`/api/publora/delete-post/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  });
  return res.json();
}

// ----------------------------------------------------
// LOCAL OPEN-SOURCE AI & SHORT VIDEO MAKER CLIENT
// ----------------------------------------------------
export async function parseUniversalCommand(command: string, model?: string): Promise<any> {
  const res = await authFetch('/api/ai/command-intent', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ command, ...(model ? { model } : {}) }),
  });
  return res.json();
}

export async function generateInstagramContent(params: {
  topic: string;
  format: string;
  category?: string;
  targetAudience?: string;
  tone?: string;
  visualStyle?: string;
  brandVoice?: string;
  language?: string;
  captionLength?: 'short' | 'medium' | 'long';
  hashtagCount?: number;
  ideaCount?: number;
  model?: string;
}): Promise<any> {
  const res = await authFetch('/api/ai/generate-content', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(params),
  });
  return res.json();
}

export async function regenerateAISection(params: {
  section: string;
  originalContent: string;
  topic: string;
  instruction?: string;
  language?: string;
  tone?: string;
  model?: string;
}): Promise<any> {
  const res = await authFetch('/api/ai/regenerate-section', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(params),
  });
  return res.json();
}

export async function fetchAIModels(): Promise<any> {
  const res = await authFetch('/api/ai/models');
  return res.json();
}

export async function generateAIImage(params: {
  prompt: string;
  negativePrompt?: string;
  aspectRatio?: '1:1' | '4:5' | '3:4' | '4:3' | '9:16' | '16:9';
  style?: string;
  quality?: 'fast' | 'standard' | 'hd';
  checkpoint?: string;
  model?: string;
  mode?: 't2i' | 'edit' | 'remix';
  steps?: number;
  seed?: number;
  cfg?: number;
  denoise?: number;
  variations?: number;
  referenceImageUrl?: string;
}): Promise<any> {
  const res = await authFetch('/api/ai/generate-image', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(params),
  });
  return res.json();
}

export async function generateAIVideo(params: {
  prompt: string;
  scenes?: ShortVideoScenePayload[];
  aspectRatio?: '9:16' | '16:9' | '1:1';
  resolution?: '480p' | '720p' | '1080p';
  transition?: 'fade' | 'slideleft' | 'wipeup' | 'none';
  captionStyle?: 'bottom_pill' | 'centered_bold' | 'minimal' | 'none';
  musicMode?: 'none' | 'ambient' | 'custom';
  customMusicUrl?: string;
  voiceoverText?: string;
  referenceImageUrl?: string;
}): Promise<any> {
  const res = await authFetch('/api/ai/generate-video', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(params),
  });
  return res.json();
}

export async function fetchAIVideoStatus(jobId: string): Promise<any> {
  const res = await authFetch(`/api/ai/video-status/${encodeURIComponent(jobId)}`);
  return res.json();
}

export async function generateReelVideoPlan(params: {
  topic: string;
  duration?: string;
  tone?: string;
  language?: string;
  model?: string;
}): Promise<any> {
  const res = await authFetch('/api/ai/generate-video-plan', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(params),
  });
  return res.json();
}

export async function runInstagramAgentSkill(skillId: string, input: string, model?: string): Promise<any> {
  const res = await authFetch('/api/ai/run-agent-skill', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ skillId, input, ...(model ? { model } : {}) }),
  });
  return res.json();
}

// ----------------------------------------------------
// AUTHENTICATED MEDIA LIBRARY CLIENT
// ----------------------------------------------------
export async function uploadMedia(file: File): Promise<any> {
  const formData = new FormData();
  formData.append('file', file);
  const res = await authFetch('/api/media/upload', {
    method: 'POST',
    body: formData,
  });
  return res.json();
}

export async function fetchMediaList(): Promise<any> {
  const res = await authFetch('/api/media/list');
  return res.json();
}

export async function renameMediaItem(filename: string, newName: string): Promise<any> {
  const res = await authFetch(`/api/media/${encodeURIComponent(filename)}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ newName }),
  });
  return res.json();
}

export async function deleteMediaItem(filename: string): Promise<any> {
  const res = await authFetch(`/api/media/${encodeURIComponent(filename)}`, {
    method: 'DELETE',
  });
  return res.json();
}

// ----------------------------------------------------
// SCHEDULER CLIENT
// ----------------------------------------------------
export async function syncSchedulerWithServer(payload: {
  userId: string;
  posts: any[];
  automations: any[];
  autoPublishApproved: boolean;
}): Promise<any> {
  const res = await authFetch('/api/scheduler/sync', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  return res.json();
}

export async function fetchSchedulerState(userId: string): Promise<any> {
  const res = await authFetch(`/api/scheduler/state?userId=${encodeURIComponent(userId)}`);
  return res.json();
}

export async function ackServerDrafts(userId: string): Promise<any> {
  const res = await authFetch('/api/scheduler/ack-drafts', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ userId }),
  });
  return res.json();
}

export async function runAutomationOnServer(rule: any): Promise<any> {
  const res = await authFetch('/api/scheduler/run-automation', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ rule }),
  });
  return res.json();
}

export async function triggerSchedulerTick(): Promise<any> {
  const res = await authFetch('/api/scheduler/tick', { method: 'POST' });
  return res.json();
}
