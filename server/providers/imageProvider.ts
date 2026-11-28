import path from 'path';
import { validateMediaMagicBytes } from '../authMediaSecurity';

export interface ComfyUiStatus {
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
  checkedAt: string;
}

export class ComfyUiProviderError extends Error {
  httpStatus: number;
  errorCode: string;
  suggestion: string;
  setupInstructions: ComfyUiStatus['setupInstructions'];

  constructor(
    message: string,
    opts: {
      httpStatus?: number;
      errorCode?: string;
      suggestion?: string;
      setupInstructions?: ComfyUiStatus['setupInstructions'];
    } = {}
  ) {
    super(message);
    this.httpStatus = opts.httpStatus || 503;
    this.errorCode = opts.errorCode || 'COMFYUI_OFFLINE';
    this.suggestion =
      opts.suggestion ||
      'Start local ComfyUI in CPU mode ("python main.py --cpu --lowvram --port 8188") and place an SD 1.5 or SDXL-Turbo checkpoint in ComfyUI/models/checkpoints.';
    this.setupInstructions = opts.setupInstructions || DEFAULT_COMFYUI_SETUP;
  }
}

const DEFAULT_COMFYUI_SETUP: ComfyUiStatus['setupInstructions'] = {
  repoUrl: 'https://github.com/Comfy-Org/ComfyUI',
  pythonVersion: 'Python 3.11.4 (CPU PyTorch + --cpu --lowvram)',
  startCommand: 'python main.py --cpu --lowvram --port 8188',
  checkpointPathHint: 'ComfyUI/models/checkpoints/',
  recommendedCheckpoints: [
    'v1-5-pruned-emaonly-fp16.safetensors (2.0 GB — best for 8 GB RAM CPU)',
    'dreamshaper_8.safetensors (2.0 GB — SD 1.5)',
    'sd_xl_turbo_1.0_fp16.safetensors (6.9 GB — fast 4 steps if RAM allows)',
  ],
};

export const DEFAULT_COMFYUI_URL = 'http://127.0.0.1:8188';

export function getComfyUiBaseUrl(baseUrlOverride?: string): string {
  const raw = (baseUrlOverride || DEFAULT_COMFYUI_URL).trim();
  return raw.replace(/\/+$/, '');
}

export function resolveComfyUiDimensions(
  aspectRatio: string = '1:1',
  quality: 'fast' | 'standard' | 'hd' = 'standard'
): { width: number; height: number } {
  // Multiples of 8 calibrated for 8 GB RAM CPU inference
  if (quality === 'fast') {
    switch (aspectRatio) {
      case '4:5':
        return { width: 448, height: 560 };
      case '9:16':
        return { width: 384, height: 672 };
      case '16:9':
        return { width: 672, height: 384 };
      case '3:4':
        return { width: 448, height: 592 };
      case '4:3':
        return { width: 592, height: 448 };
      case '1:1':
      default:
        return { width: 512, height: 512 };
    }
  }

  if (quality === 'hd') {
    switch (aspectRatio) {
      case '4:5':
        return { width: 640, height: 800 };
      case '9:16':
        return { width: 576, height: 1024 };
      case '16:9':
        return { width: 1024, height: 576 };
      case '3:4':
        return { width: 600, height: 800 };
      case '4:3':
        return { width: 800, height: 600 };
      case '1:1':
      default:
        return { width: 768, height: 768 };
    }
  }

  // standard (CPU-friendly crisp presets)
  switch (aspectRatio) {
    case '4:5':
      return { width: 512, height: 640 };
    case '9:16':
      return { width: 512, height: 896 };
    case '16:9':
      return { width: 896, height: 512 };
    case '3:4':
      return { width: 512, height: 680 };
    case '4:3':
      return { width: 680, height: 512 };
    case '1:1':
    default:
      return { width: 512, height: 512 };
  }
}

export async function getComfyUiStatus(baseUrlOverride?: string): Promise<ComfyUiStatus> {
  const baseUrl = getComfyUiBaseUrl(baseUrlOverride);

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 3000);
    const statsRes = await fetch(`${baseUrl}/system_stats`, {
      method: 'GET',
      signal: controller.signal,
    });
    clearTimeout(timer);

    if (!statsRes.ok) {
      return {
        online: false,
        url: baseUrl,
        checkpoints: [],
        defaultCheckpoint: null,
        executionMode: 'unknown',
        error: `ComfyUI returned HTTP ${statsRes.status} at ${baseUrl}/system_stats`,
        setupInstructions: DEFAULT_COMFYUI_SETUP,
        checkedAt: new Date().toISOString(),
      };
    }

    const statsData = await statsRes.json().catch(() => ({}));
    const devices: any[] = Array.isArray(statsData?.devices) ? statsData.devices : [];
    const hasGpu = devices.some((d) => String(d.type || '').toLowerCase() !== 'cpu');
    const ramTotalBytes = Number(statsData?.system?.ram_total || 0);
    const ramFreeBytes = Number(statsData?.system?.ram_free || 0);
    const ramTotalGb = ramTotalBytes > 0 ? Number((ramTotalBytes / 1024 ** 3).toFixed(2)) : undefined;
    const ramFreeGb = ramFreeBytes > 0 ? Number((ramFreeBytes / 1024 ** 3).toFixed(2)) : undefined;
    const executionMode: ComfyUiStatus['executionMode'] =
      devices.length === 0 ? 'unknown' : hasGpu ? 'gpu' : 'cpu';

    let checkpoints: string[] = [];
    try {
      const ckptCtrl = new AbortController();
      const ckptTimer = setTimeout(() => ckptCtrl.abort(), 3500);
      const objRes = await fetch(`${baseUrl}/object_info/CheckpointLoaderSimple`, {
        method: 'GET',
        signal: ckptCtrl.signal,
      });
      clearTimeout(ckptTimer);
      if (objRes.ok) {
        const objJson = await objRes.json().catch(() => null);
        const rawList =
          objJson?.CheckpointLoaderSimple?.input?.required?.ckpt_name?.[0];
        if (Array.isArray(rawList)) {
          checkpoints = rawList.filter((item) => typeof item === 'string' && item.trim().length > 0);
        }
      }
    } catch {
      // ignore object_info failure while keeping system_stats online
    }

    const lightweightCheckpoint =
      checkpoints.find((c) => !/(sdxl|sd_xl|flux|sd3|pony|xl_)/i.test(c)) || null;
    const defaultCheckpoint = lightweightCheckpoint || checkpoints[0] || null;
    const onlyHeavyCheckpoints =
      checkpoints.length > 0 &&
      checkpoints.every((c) => /(sdxl|sd_xl|flux|sd3|pony|xl_)/i.test(c));
    const hardwareWarning =
      executionMode === 'cpu' && (ramTotalGb === undefined || ramTotalGb <= 10) && onlyHeavyCheckpoints
        ? `ComfyUI is running in CPU mode${ramTotalGb ? ` (${ramTotalGb} GB RAM)` : ''} and only heavy SDXL/Flux checkpoints were detected, which may run out of memory on 8 GB RAM systems. Add lightweight SD 1.5 ("v1-5-pruned-emaonly-fp16.safetensors", 2.0 GB).`
        : undefined;

    return {
      online: true,
      url: baseUrl,
      checkpoints,
      defaultCheckpoint,
      executionMode,
      ramTotalGb,
      ramFreeGb,
      comfyVersion: statsData?.system?.comfyui_version
        ? String(statsData.system.comfyui_version)
        : undefined,
      hardwareWarning,
      setupInstructions: DEFAULT_COMFYUI_SETUP,
      checkedAt: new Date().toISOString(),
    };
  } catch (err: any) {
    const isAbort = err?.name === 'AbortError';
    return {
      online: false,
      url: baseUrl,
      checkpoints: [],
      defaultCheckpoint: null,
      executionMode: 'unknown',
      error: isAbort
        ? `Timed out connecting to local ComfyUI at ${baseUrl}.`
        : `Local ComfyUI server is not reachable at ${baseUrl} (${err?.message || 'connection refused'}).`,
      setupInstructions: DEFAULT_COMFYUI_SETUP,
      checkedAt: new Date().toISOString(),
    };
  }
}

async function uploadImageToComfyUi(
  baseUrl: string,
  buffer: Buffer,
  filename: string
): Promise<string> {
  const form = new FormData();
  const mime = filename.toLowerCase().endsWith('.png')
    ? 'image/png'
    : filename.toLowerCase().endsWith('.webp')
    ? 'image/webp'
    : 'image/jpeg';
  const blob = new Blob([new Uint8Array(buffer)], { type: mime });
  form.append('image', blob, path.basename(filename));
  form.append('overwrite', 'true');

  const res = await fetch(`${baseUrl}/upload/image`, {
    method: 'POST',
    body: form,
  });
  const data = await res.json().catch(() => null);
  if (!res.ok || !data?.name) {
    throw new ComfyUiProviderError(
      data?.error || `Failed uploading reference image to ComfyUI (HTTP ${res.status}).`,
      { httpStatus: 502, errorCode: 'COMFYUI_UPLOAD_FAILED' }
    );
  }
  return String(data.name);
}

function buildComfyUiWorkflow(params: {
  checkpoint: string;
  prompt: string;
  negativePrompt: string;
  width: number;
  height: number;
  steps: number;
  seed: number;
  cfg: number;
  denoise: number;
  uploadedImageName?: string;
}): Record<string, any> {
  const isTurbo = /turbo|lightning|lcm/i.test(params.checkpoint);
  const samplerName = isTurbo ? 'euler' : 'euler_ancestral';
  const scheduler = isTurbo ? 'sgm_uniform' : 'normal';
  const effectiveCfg = isTurbo ? Math.min(params.cfg, 2.0) : params.cfg;

  const graph: Record<string, any> = {
    '1': {
      class_type: 'CheckpointLoaderSimple',
      inputs: {
        ckpt_name: params.checkpoint,
      },
    },
    '2': {
      class_type: 'CLIPTextEncode',
      inputs: {
        text: params.prompt,
        clip: ['1', 1],
      },
    },
    '3': {
      class_type: 'CLIPTextEncode',
      inputs: {
        text: params.negativePrompt,
        clip: ['1', 1],
      },
    },
  };

  if (params.uploadedImageName) {
    graph['4'] = {
      class_type: 'LoadImage',
      inputs: {
        image: params.uploadedImageName,
      },
    };
    graph['5'] = {
      class_type: 'VAEEncode',
      inputs: {
        pixels: ['4', 0],
        vae: ['1', 2],
      },
    };
  } else {
    graph['5'] = {
      class_type: 'EmptyLatentImage',
      inputs: {
        width: params.width,
        height: params.height,
        batch_size: 1,
      },
    };
  }

  graph['6'] = {
    class_type: 'KSampler',
    inputs: {
      seed: params.seed,
      steps: params.steps,
      cfg: effectiveCfg,
      sampler_name: samplerName,
      scheduler,
      denoise: params.uploadedImageName ? params.denoise : 1.0,
      model: ['1', 0],
      positive: ['2', 0],
      negative: ['3', 0],
      latent_image: ['5', 0],
    },
  };

  graph['7'] = {
    class_type: 'VAEDecode',
    inputs: {
      samples: ['6', 0],
      vae: ['1', 2],
    },
  };

  graph['8'] = {
    class_type: 'SaveImage',
    inputs: {
      filename_prefix: 'AutoSocialAI',
      images: ['7', 0],
    },
  };

  return graph;
}

export async function generateImageWithComfyUi(params: {
  prompt: string;
  negativePrompt?: string;
  style?: string;
  aspectRatio?: string;
  quality?: 'fast' | 'standard' | 'hd';
  checkpoint?: string;
  steps?: number;
  seed?: number;
  cfg?: number;
  denoise?: number;
  variations?: number;
  referenceImageBuffer?: Buffer;
  referenceImageFilename?: string;
  timeoutMs?: number;
  baseUrlOverride?: string;
}): Promise<{
  images: Array<{
    buffer: Buffer;
    mimeType: string;
    ext: string;
    width: number;
    height: number;
    seed: number;
    checkpoint: string;
  }>;
  checkpointUsed: string;
  mode: 't2i' | 'i2i';
  dimensions: string;
}> {
  const status = await getComfyUiStatus(params.baseUrlOverride);
  if (!status.online) {
    throw new ComfyUiProviderError(
      status.error || `Local ComfyUI server is offline at ${status.url}.`,
      {
        httpStatus: 503,
        errorCode: 'COMFYUI_OFFLINE',
        suggestion:
          'Launch local ComfyUI in CPU mode: "python main.py --cpu --lowvram --port 8188" inside your ComfyUI folder.',
        setupInstructions: status.setupInstructions,
      }
    );
  }

  const checkpoint =
    params.checkpoint && status.checkpoints.includes(params.checkpoint)
      ? params.checkpoint
      : status.defaultCheckpoint;

  if (!checkpoint) {
    throw new ComfyUiProviderError(
      'ComfyUI is running, but no checkpoint models were found in ComfyUI/models/checkpoints/.',
      {
        httpStatus: 503,
        errorCode: 'NO_COMFYUI_CHECKPOINT',
        suggestion:
          'Download a lightweight checkpoint (e.g. v1-5-pruned-emaonly-fp16.safetensors) into ComfyUI/models/checkpoints/ and refresh.',
        setupInstructions: status.setupInstructions,
      }
    );
  }

  const quality = params.quality || 'standard';
  const { width, height } = resolveComfyUiDimensions(params.aspectRatio || '1:1', quality);
  const count = Math.min(Math.max(Number(params.variations) || 1, 1), 3);
  const isTurbo = /turbo|lightning|lcm/i.test(checkpoint);
  const defaultSteps = isTurbo ? 4 : quality === 'fast' ? 12 : 18;
  const steps = Math.min(Math.max(Number(params.steps) || defaultSteps, 1), 40);
  const cfg = Math.min(Math.max(Number(params.cfg) || (isTurbo ? 1.5 : 7.0), 1), 15);
  const denoise = Math.min(Math.max(Number(params.denoise) || 0.65, 0.05), 1.0);
  const timeoutMs = params.timeoutMs ?? 240000;

  let uploadedImageName: string | undefined;
  if (params.referenceImageBuffer && params.referenceImageFilename) {
    uploadedImageName = await uploadImageToComfyUi(
      status.url,
      params.referenceImageBuffer,
      params.referenceImageFilename
    );
  }

  const styledPrompt = params.style
    ? `${params.prompt.trim()}, ${params.style} style, high detail, crisp composition`
    : params.prompt.trim();
  const negPrompt =
    (params.negativePrompt || '').trim() ||
    'blurry, low quality, distorted anatomy, watermark, signature, text overlay, artifacts';

  const results: Array<{
    buffer: Buffer;
    mimeType: string;
    ext: string;
    width: number;
    height: number;
    seed: number;
    checkpoint: string;
  }> = [];

  for (let i = 0; i < count; i++) {
    const iterSeed =
      typeof params.seed === 'number' && params.seed >= 0
        ? params.seed + i
        : Math.floor(Math.random() * 2_000_000_000);

    const workflow = buildComfyUiWorkflow({
      checkpoint,
      prompt: styledPrompt,
      negativePrompt: negPrompt,
      width,
      height,
      steps,
      seed: iterSeed,
      cfg,
      denoise,
      uploadedImageName,
    });

    const queueRes = await fetch(`${status.url}/prompt`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ prompt: workflow }),
    });
    const queueData = await queueRes.json().catch(() => null);
    if (!queueRes.ok || !queueData?.prompt_id) {
      throw new ComfyUiProviderError(
        queueData?.error?.message ||
          queueData?.error ||
          `ComfyUI rejected workflow prompt (HTTP ${queueRes.status}).`,
        {
          httpStatus: 502,
          errorCode: 'COMFYUI_PROMPT_REJECTED',
          setupInstructions: status.setupInstructions,
        }
      );
    }

    const promptId = String(queueData.prompt_id);
    const started = Date.now();
    let outputImageMeta: { filename: string; subfolder?: string; type?: string } | null = null;

    while (Date.now() - started < timeoutMs) {
      await new Promise((r) => setTimeout(r, 1200));
      const histRes = await fetch(`${status.url}/history/${encodeURIComponent(promptId)}`);
      if (!histRes.ok) continue;
      const histJson = await histRes.json().catch(() => null);
      const entry = histJson?.[promptId];
      if (!entry) continue;

      if (entry.status?.status_str === 'error') {
        throw new ComfyUiProviderError(
          `ComfyUI workflow execution failed: ${JSON.stringify(entry.status?.messages || 'execution error')}`,
          {
            httpStatus: 500,
            errorCode: 'COMFYUI_EXECUTION_ERROR',
            setupInstructions: status.setupInstructions,
          }
        );
      }

      const outputs = entry.outputs || {};
      for (const nodeId of Object.keys(outputs)) {
        const imgs = outputs[nodeId]?.images;
        if (Array.isArray(imgs) && imgs.length > 0) {
          outputImageMeta = imgs[0];
          break;
        }
      }
      if (outputImageMeta) break;
    }

    if (!outputImageMeta) {
      throw new ComfyUiProviderError(
        `ComfyUI CPU generation timed out after ${Math.round(timeoutMs / 1000)}s. Try "Fast" quality (512x512) or fewer steps.`,
        {
          httpStatus: 504,
          errorCode: 'COMFYUI_TIMEOUT',
          setupInstructions: status.setupInstructions,
        }
      );
    }

    const viewQuery = new URLSearchParams({
      filename: outputImageMeta.filename,
      subfolder: outputImageMeta.subfolder || '',
      type: outputImageMeta.type || 'output',
    }).toString();

    const imgRes = await fetch(`${status.url}/view?${viewQuery}`);
    if (!imgRes.ok) {
      throw new ComfyUiProviderError(
        `Failed downloading generated image from ComfyUI /view (HTTP ${imgRes.status}).`,
        { httpStatus: 502, errorCode: 'COMFYUI_FETCH_FAILED' }
      );
    }

    const arrBuf = await imgRes.arrayBuffer();
    const imgBuffer = Buffer.from(arrBuf);
    const sigCheck = validateMediaMagicBytes(imgBuffer, 'image/png');
    if (!sigCheck.valid) {
      throw new ComfyUiProviderError(
        sigCheck.error || 'ComfyUI returned invalid image binary.',
        { httpStatus: 502, errorCode: 'INVALID_IMAGE_OUTPUT' }
      );
    }

    const mimeType = sigCheck.detectedType || 'image/png';
    const ext = mimeType === 'image/webp' ? 'webp' : mimeType === 'image/jpeg' ? 'jpg' : 'png';

    results.push({
      buffer: imgBuffer,
      mimeType,
      ext,
      width,
      height,
      seed: iterSeed,
      checkpoint,
    });
  }

  return {
    images: results,
    checkpointUsed: checkpoint,
    mode: uploadedImageName ? 'i2i' : 't2i',
    dimensions: `${width}x${height}`,
  };
}
