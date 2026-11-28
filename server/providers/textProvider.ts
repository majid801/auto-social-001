import os from 'os';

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

export interface OllamaStatus {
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
  checkedAt: string;
}

export const RECOMMENDED_8GB_OLLAMA_MODELS: OllamaRecommendedModel[] = [
  {
    id: 'qwen2.5:1.5b',
    label: 'Qwen 2.5 1.5B Instruct (Fastest 8 GB RAM)',
    sizeApprox: '1.0 GB',
    bestFor: 'Fast JSON routing, hooks, hashtags & daily captions on CPU',
    ramRequirementGb: 2.5,
    pullCommand: 'ollama pull qwen2.5:1.5b',
  },
  {
    id: 'llama3.2:1b',
    label: 'Llama 3.2 1B Instruct (Ultra-Light)',
    sizeApprox: '1.3 GB',
    bestFor: 'Minimal RAM footprint & quick comment/DM replies',
    ramRequirementGb: 2.5,
    pullCommand: 'ollama pull llama3.2:1b',
  },
  {
    id: 'qwen2.5:3b',
    label: 'Qwen 2.5 3B Instruct (Recommended Balance)',
    sizeApprox: '1.9 GB',
    bestFor: 'High-quality Reels scripts, carousels & 7-day calendars on 8 GB RAM',
    ramRequirementGb: 4.0,
    pullCommand: 'ollama pull qwen2.5:3b',
  },
  {
    id: 'llama3.2:3b',
    label: 'Llama 3.2 3B Instruct',
    sizeApprox: '2.0 GB',
    bestFor: 'Natural conversational copy & brand voice alignment',
    ramRequirementGb: 4.2,
    pullCommand: 'ollama pull llama3.2:3b',
  },
  {
    id: 'gemma2:2b',
    label: 'Gemma 2 2B Instruct',
    sizeApprox: '1.6 GB',
    bestFor: 'Crisp storytelling hooks & structured output',
    ramRequirementGb: 3.4,
    pullCommand: 'ollama pull gemma2:2b',
  },
  {
    id: 'phi3:mini',
    label: 'Phi-3 Mini 3.8B',
    sizeApprox: '2.2 GB',
    bestFor: 'Analytical audits, virality scoring & strategy breakdowns',
    ramRequirementGb: 4.8,
    pullCommand: 'ollama pull phi3:mini',
  },
];

export const DEFAULT_OLLAMA_URL = 'http://127.0.0.1:11434';

export function getOllamaBaseUrl(baseUrlOverride?: string): string {
  const raw = (baseUrlOverride || DEFAULT_OLLAMA_URL).trim();
  return raw.replace(/\/+$/, '');
}

function is8GbCompatible(modelName: string, sizeBytes: number, paramSize?: string): boolean {
  const sizeGb = sizeBytes / 1024 ** 3;
  if (sizeGb > 0 && sizeGb <= 4.3) return true;
  const lower = `${modelName} ${paramSize || ''}`.toLowerCase();
  if (/\b(0\.5b|1b|1\.5b|1\.7b|2b|3b|3\.8b|mini|tiny)\b/.test(lower)) return true;
  if (/\b(7b|8b|13b|14b|32b|70b|72b)\b/.test(lower)) return false;
  return sizeGb <= 4.8;
}

export function selectBestInstalledOllamaModel(
  installed: OllamaModelInfo[],
  preferred?: string
): string | null {
  if (installed.length === 0) return null;
  const requested = (preferred || '').trim();
  if (requested) {
    const exact = installed.find((m) => m.name === requested);
    if (exact) return exact.name;
    const prefix = installed.find((m) => m.name.startsWith(requested));
    if (prefix) return prefix.name;
  }

  const hostRamGb = os.totalmem() / 1024 ** 3;
  const priority = ['qwen2.5:1.5b', 'llama3.2:1b', 'gemma2:2b', 'qwen2.5:3b', 'llama3.2:3b', 'phi3:mini'];
  for (const p of priority) {
    const match = installed.find((m) => m.name === p || m.name.startsWith(`${p}-`));
    if (match && (hostRamGb >= 12 || match.ramCompatible8Gb)) {
      return match.name;
    }
  }

  const light = installed.find((m) => m.ramCompatible8Gb);
  return (light || installed[0]).name;
}

export async function getOllamaStatus(
  preferredModel?: string,
  baseUrlOverride?: string
): Promise<OllamaStatus> {
  const baseUrl = getOllamaBaseUrl(baseUrlOverride);
  const setupInstructions = {
    windowsCommand: 'winget install Ollama.Ollama',
    startCommand: 'ollama serve',
    pullCommand: 'ollama pull qwen2.5:1.5b',
    docsUrl: 'https://github.com/ollama/ollama',
  };

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 3000);
    const res = await fetch(`${baseUrl}/api/tags`, {
      method: 'GET',
      signal: controller.signal,
    });
    clearTimeout(timer);

    if (!res.ok) {
      return {
        online: false,
        url: baseUrl,
        activeModel: null,
        installedModels: [],
        recommendedModels: RECOMMENDED_8GB_OLLAMA_MODELS,
        error: `Ollama returned HTTP ${res.status} at ${baseUrl}/api/tags`,
        setupInstructions,
        checkedAt: new Date().toISOString(),
      };
    }

    const data = await res.json().catch(() => ({}));
    const rawModels: any[] = Array.isArray(data?.models) ? data.models : [];
    const installedModels: OllamaModelInfo[] = rawModels.map((m) => {
      const name = String(m.name || m.model || '');
      const sizeBytes = Number(m.size) || 0;
      const paramSize = m.details?.parameter_size ? String(m.details.parameter_size) : undefined;
      return {
        name,
        sizeBytes,
        sizeGb: Number((sizeBytes / 1024 ** 3).toFixed(2)),
        parameterSize: paramSize,
        quantization: m.details?.quantization_level ? String(m.details.quantization_level) : undefined,
        family: m.details?.family ? String(m.details.family) : undefined,
        ramCompatible8Gb: is8GbCompatible(name, sizeBytes, paramSize),
      };
    });

    const activeModel = selectBestInstalledOllamaModel(installedModels, preferredModel);
    const hostRamGb = Number((os.totalmem() / 1024 ** 3).toFixed(1));
    const activeInfo = installedModels.find((m) => m.name === activeModel);
    const hardwareWarning =
      installedModels.length > 0 && activeInfo && !activeInfo.ramCompatible8Gb && hostRamGb <= 10
        ? `Host has ${hostRamGb} GB RAM and installed model "${activeInfo.name}" (${activeInfo.sizeGb} GB) exceeds safe 8 GB RAM limits. Run "ollama pull qwen2.5:1.5b" for reliable local CPU generation.`
        : undefined;

    return {
      online: true,
      url: baseUrl,
      activeModel,
      installedModels,
      recommendedModels: RECOMMENDED_8GB_OLLAMA_MODELS,
      hardwareWarning,
      setupInstructions,
      checkedAt: new Date().toISOString(),
    };
  } catch (err: any) {
    const isAbort = err?.name === 'AbortError';
    return {
      online: false,
      url: baseUrl,
      activeModel: null,
      installedModels: [],
      recommendedModels: RECOMMENDED_8GB_OLLAMA_MODELS,
      error: isAbort
        ? `Timed out reaching local Ollama daemon at ${baseUrl}.`
        : `Local Ollama daemon is not reachable at ${baseUrl} (${err?.message || 'connection refused'}).`,
      setupInstructions,
      checkedAt: new Date().toISOString(),
    };
  }
}

export function extractJsonFromLlmOutput(raw: string): any {
  const trimmed = (raw || '').trim();
  if (!trimmed) {
    throw new Error('Ollama returned an empty response.');
  }
  try {
    return JSON.parse(trimmed);
  } catch {
    const stripped = trimmed
      .replace(/^```json\s*/i, '')
      .replace(/^```\s*/i, '')
      .replace(/\s*```$/i, '')
      .trim();
    try {
      return JSON.parse(stripped);
    } catch {
      const firstBrace = stripped.indexOf('{');
      const lastBrace = stripped.lastIndexOf('}');
      if (firstBrace !== -1 && lastBrace > firstBrace) {
        return JSON.parse(stripped.slice(firstBrace, lastBrace + 1));
      }
      throw new Error('Ollama output could not be parsed as valid JSON.');
    }
  }
}

export class OllamaProviderError extends Error {
  httpStatus: number;
  errorCode: string;
  suggestion: string;
  setupInstructions: OllamaStatus['setupInstructions'];

  constructor(
    message: string,
    opts: {
      httpStatus?: number;
      errorCode?: string;
      suggestion?: string;
      setupInstructions?: OllamaStatus['setupInstructions'];
    } = {}
  ) {
    super(message);
    this.httpStatus = opts.httpStatus || 503;
    this.errorCode = opts.errorCode || 'OLLAMA_OFFLINE';
    this.suggestion =
      opts.suggestion ||
      'Start Ollama locally (ollama serve) and pull a lightweight model such as: ollama pull qwen2.5:1.5b';
    this.setupInstructions = opts.setupInstructions || {
      windowsCommand: 'winget install Ollama.Ollama',
      startCommand: 'ollama serve',
      pullCommand: 'ollama pull qwen2.5:1.5b',
      docsUrl: 'https://github.com/ollama/ollama',
    };
  }
}

export async function generateTextWithOllama(params: {
  prompt: string;
  systemInstruction?: string;
  format?: 'json' | 'text';
  model?: string;
  temperature?: number;
  timeoutMs?: number;
  maxRetries?: number;
  baseUrlOverride?: string;
}): Promise<{ text: string; json?: any; modelUsed: string; durationMs: number }> {
  const status = await getOllamaStatus(params.model, params.baseUrlOverride);
  if (!status.online) {
    throw new OllamaProviderError(
      status.error || `Local Ollama server is offline at ${status.url}.`,
      {
        httpStatus: 503,
        errorCode: 'OLLAMA_OFFLINE',
        suggestion:
          'Install and run Ollama on your machine without any API keys: run "ollama serve" and "ollama pull qwen2.5:1.5b".',
        setupInstructions: status.setupInstructions,
      }
    );
  }

  const chosenModel = params.model && status.installedModels.some((m) => m.name === params.model)
    ? params.model
    : status.activeModel;

  if (!chosenModel) {
    throw new OllamaProviderError(
      `Ollama is running at ${status.url}, but no local models are installed yet.`,
      {
        httpStatus: 503,
        errorCode: 'NO_OLLAMA_MODELS',
        suggestion:
          'Pull an 8 GB RAM-friendly model in your terminal: "ollama pull qwen2.5:1.5b" or "ollama pull llama3.2:1b".',
        setupInstructions: status.setupInstructions,
      }
    );
  }

  const maxRetries = Math.min(Math.max(params.maxRetries ?? 1, 0), 3);
  const timeoutMs = params.timeoutMs ?? 90000;
  const messages: Array<{ role: 'system' | 'user'; content: string }> = [];
  if (params.systemInstruction) {
    messages.push({ role: 'system', content: params.systemInstruction });
  }
  messages.push({ role: 'user', content: params.prompt });

  let lastError: any = null;
  const startedAt = Date.now();

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetch(`${status.url}/api/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: controller.signal,
        body: JSON.stringify({
          model: chosenModel,
          messages,
          stream: false,
          ...(params.format === 'json' ? { format: 'json' } : {}),
          options: {
            temperature: params.temperature ?? 0.65,
            num_ctx: 4096,
          },
        }),
      });
      clearTimeout(timer);

      const data = await response.json().catch(() => null);
      if (!response.ok) {
        const msg = data?.error || `Ollama API error HTTP ${response.status}`;
        if (response.status >= 500 && attempt < maxRetries) {
          await new Promise((r) => setTimeout(r, 400 * (attempt + 1)));
          continue;
        }
        throw new OllamaProviderError(msg, {
          httpStatus: response.status >= 500 ? 503 : response.status,
          errorCode: 'OLLAMA_REQUEST_FAILED',
          setupInstructions: status.setupInstructions,
        });
      }

      const contentText = String(data?.message?.content || data?.response || '').trim();
      if (!contentText) {
        throw new OllamaProviderError(`Ollama model "${chosenModel}" returned an empty response.`, {
          httpStatus: 502,
          errorCode: 'OLLAMA_EMPTY_RESPONSE',
          setupInstructions: status.setupInstructions,
        });
      }

      if (params.format === 'json') {
        const parsedJson = extractJsonFromLlmOutput(contentText);
        return {
          text: contentText,
          json: parsedJson,
          modelUsed: chosenModel,
          durationMs: Date.now() - startedAt,
        };
      }

      return {
        text: contentText,
        modelUsed: chosenModel,
        durationMs: Date.now() - startedAt,
      };
    } catch (err: any) {
      clearTimeout(timer);
      lastError = err;
      const isTimeout = err?.name === 'AbortError';
      if (attempt < maxRetries && !isTimeout) {
        await new Promise((r) => setTimeout(r, 400 * (attempt + 1)));
        continue;
      }
      if (err instanceof OllamaProviderError) {
        throw err;
      }
      throw new OllamaProviderError(
        isTimeout
          ? `Ollama timed out after ${Math.round(timeoutMs / 1000)}s while running "${chosenModel}". Try a smaller model like qwen2.5:1.5b.`
          : `Ollama request failed: ${err?.message || 'Unknown error'}`,
        {
          httpStatus: isTimeout ? 504 : 503,
          errorCode: isTimeout ? 'OLLAMA_TIMEOUT' : 'OLLAMA_OFFLINE',
          setupInstructions: status.setupInstructions,
        }
      );
    }
  }

  throw lastError;
}

export async function pullOllamaModel(modelName: string): Promise<{
  success: boolean;
  model: string;
  status?: string;
  error?: string;
}> {
  const cleanName = String(modelName || '').trim();
  if (!cleanName || !/^[a-zA-Z0-9._:/-]{2,80}$/.test(cleanName)) {
    return { success: false, model: cleanName, error: 'Invalid Ollama model tag format.' };
  }

  const baseUrl = getOllamaBaseUrl();
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 300000);
    const res = await fetch(`${baseUrl}/api/pull`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: controller.signal,
      body: JSON.stringify({ model: cleanName, stream: false }),
    });
    clearTimeout(timer);
    const data = await res.json().catch(() => null);
    if (!res.ok) {
      return {
        success: false,
        model: cleanName,
        error: data?.error || `Ollama pull returned HTTP ${res.status}`,
      };
    }
    return {
      success: true,
      model: cleanName,
      status: data?.status || 'success',
    };
  } catch (err: any) {
    return {
      success: false,
      model: cleanName,
      error:
        err?.name === 'AbortError'
          ? `Pulling "${cleanName}" is taking longer than 5 minutes. Run "ollama pull ${cleanName}" directly in your terminal.`
          : `Could not reach Ollama at ${baseUrl}: ${err?.message}`,
    };
  }
}
