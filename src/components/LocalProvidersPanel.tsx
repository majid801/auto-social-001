import React, { useEffect, useState } from 'react';
import {
  Cpu,
  RefreshCw,
  CheckCircle2,
  AlertTriangle,
  Terminal,
  ChevronDown,
  ChevronUp,
  Download,
  Film,
  Image as ImageIcon,
  MessageSquare,
  HardDrive,
} from 'lucide-react';
import {
  ProvidersStatusResponse,
  fetchProvidersStatus,
  pullOllamaModel,
} from '../services/api';

interface LocalProvidersPanelProps {
  onStatusChange?: (status: ProvidersStatusResponse | null) => void;
  defaultExpanded?: boolean;
  compact?: boolean;
  focusProvider?: 'ollama' | 'comfyui' | 'video' | 'all';
}

export const LocalProvidersPanel: React.FC<LocalProvidersPanelProps> = ({
  onStatusChange,
  defaultExpanded = false,
  compact = false,
  focusProvider = 'all',
}) => {
  const [status, setStatus] = useState<ProvidersStatusResponse | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [showGuide, setShowGuide] = useState<boolean>(defaultExpanded);
  const [pullModelTag, setPullModelTag] = useState<string>('qwen2.5:1.5b');
  const [isPulling, setIsPulling] = useState<boolean>(false);
  const [pullFeedback, setPullFeedback] = useState<{ type: 'success' | 'error'; message: string } | null>(
    null
  );

  const refresh = async () => {
    setLoading(true);
    try {
      const res = await fetchProvidersStatus();
      setStatus(res);
      onStatusChange?.(res);
    } catch {
      setStatus(null);
      onStatusChange?.(null);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    refresh();
  }, []);

  const handlePullModel = async () => {
    if (!pullModelTag.trim()) return;
    setIsPulling(true);
    setPullFeedback(null);
    try {
      const res = await pullOllamaModel(pullModelTag.trim());
      if (res.success) {
        setPullFeedback({
          type: 'success',
          message: `Pulled "${pullModelTag.trim()}" into local Ollama.`,
        });
        if (res.ollama && status) {
          const updated = { ...status, ollama: res.ollama };
          setStatus(updated);
          onStatusChange?.(updated);
        } else {
          await refresh();
        }
      } else {
        setPullFeedback({
          type: 'error',
          message: res.error || `Failed to pull "${pullModelTag.trim()}".`,
        });
      }
    } catch (err: any) {
      setPullFeedback({
        type: 'error',
        message: err?.message || 'Error contacting local Ollama daemon.',
      });
    } finally {
      setIsPulling(false);
    }
  };

  const ollamaOnline = Boolean(status?.ollama?.online);
  const ollamaReady = Boolean(ollamaOnline && status?.ollama?.activeModel);
  const comfyOnline = Boolean(status?.comfyui?.online);
  const comfyReady = Boolean(comfyOnline && (status?.comfyui?.checkpoints?.length || 0) > 0);
  const ffmpegReady = Boolean(status?.videoEngine?.available);

  return (
    <div className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-xs overflow-hidden">
      {/* Header */}
      <div className="p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-slate-100 dark:border-slate-800">
        <div className="flex items-start gap-3">
          <div className="w-10 h-10 rounded-xl bg-indigo-50 dark:bg-indigo-500/10 text-indigo-600 dark:text-indigo-400 border border-indigo-200 dark:border-indigo-500/20 flex items-center justify-center shrink-0">
            <Cpu className="w-5 h-5" />
          </div>
          <div>
            <h3 className="text-sm font-bold text-slate-900 dark:text-white flex flex-wrap items-center gap-2">
              <span>Local Open-Source Engines (Zero API Keys • CPU Compatible)</span>
            </h3>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              Ollama text • ComfyUI CPU images • Short Video Maker (FFmpeg MP4).
              {status?.system && (
                <span className="ml-1.5 font-mono text-[11px] text-slate-600 dark:text-slate-300">
                  Host: {status.system.ramTotalGb} GB RAM ({status.system.ramFreeGb} GB free)
                  {status.system.diskFreeGb !== null ? ` • ${status.system.diskFreeGb} GB disk free` : ''}
                </span>
              )}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={refresh}
            disabled={loading}
            className="px-3 py-1.5 rounded-xl bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 text-xs font-semibold flex items-center gap-1.5 transition"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>Check Status</span>
          </button>
          <button
            type="button"
            onClick={() => setShowGuide((v) => !v)}
            className="px-3 py-1.5 rounded-xl bg-indigo-50 dark:bg-indigo-500/10 hover:bg-indigo-100 dark:hover:bg-indigo-500/20 text-indigo-700 dark:text-indigo-300 text-xs font-semibold flex items-center gap-1 transition"
          >
            <Terminal className="w-3.5 h-3.5" />
            <span>{showGuide ? 'Hide Setup' : 'Windows 11 Setup'}</span>
            {showGuide ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
          </button>
        </div>
      </div>

      {/* Status Cards Grid */}
      <div className={`p-4 grid grid-cols-1 ${compact ? 'md:grid-cols-3' : 'lg:grid-cols-3'} gap-3`}>
        {(focusProvider === 'all' || focusProvider === 'ollama') && (
          <div className="p-3.5 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <MessageSquare className="w-4 h-4 text-purple-600 dark:text-purple-400" />
                <span className="text-xs font-bold text-slate-900 dark:text-white">Ollama (Text & Scripts)</span>
              </div>
              <span
                className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[10px] font-bold ${
                  ollamaReady
                    ? 'bg-emerald-100 dark:bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                    : ollamaOnline
                    ? 'bg-amber-100 dark:bg-amber-500/15 text-amber-700 dark:text-amber-300'
                    : 'bg-rose-100 dark:bg-rose-500/15 text-rose-700 dark:text-rose-300'
                }`}
              >
                {ollamaReady ? <CheckCircle2 className="w-3 h-3" /> : <AlertTriangle className="w-3 h-3" />}
                {ollamaReady ? 'Ready' : ollamaOnline ? 'No Model' : 'Offline'}
              </span>
            </div>
            <p className="text-[11px] text-slate-600 dark:text-slate-400">
              {ollamaReady
                ? `Active model: ${status?.ollama.activeModel} (${status?.ollama.installedModels.length} installed)`
                : status?.ollama.error || `Start Ollama on ${status?.ollama.url || 'http://127.0.0.1:11434'}`}
            </p>
            {status?.ollama.hardwareWarning && (
              <p className="text-[11px] text-amber-700 dark:text-amber-300 bg-amber-50 dark:bg-amber-500/10 border border-amber-200 dark:border-amber-500/20 rounded-lg px-2 py-1.5">
                {status.ollama.hardwareWarning}
              </p>
            )}
            {ollamaOnline && (
              <div className="flex items-center gap-1.5 pt-1">
                <select
                  value={pullModelTag}
                  onChange={(e) => setPullModelTag(e.target.value)}
                  className="flex-1 min-w-0 px-2 py-1 rounded-lg bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 text-[11px] text-slate-800 dark:text-slate-200"
                >
                  {status?.ollama.recommendedModels.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.id} ({m.sizeApprox})
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  onClick={handlePullModel}
                  disabled={isPulling}
                  className="px-2.5 py-1 rounded-lg bg-purple-600 hover:bg-purple-500 text-white text-[11px] font-semibold flex items-center gap-1 disabled:opacity-50 shrink-0"
                >
                  <Download className={`w-3 h-3 ${isPulling ? 'animate-bounce' : ''}`} />
                  <span>{isPulling ? 'Pulling...' : 'Pull'}</span>
                </button>
              </div>
            )}
          </div>
        )}

        {(focusProvider === 'all' || focusProvider === 'comfyui') && (
          <div className="p-3.5 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <ImageIcon className="w-4 h-4 text-pink-600 dark:text-pink-400" />
                <span className="text-xs font-bold text-slate-900 dark:text-white">ComfyUI (Images CPU)</span>
              </div>
              <span
                className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[10px] font-bold ${
                  comfyReady
                    ? 'bg-emerald-100 dark:bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                    : comfyOnline
                    ? 'bg-amber-100 dark:bg-amber-500/15 text-amber-700 dark:text-amber-300'
                    : 'bg-rose-100 dark:bg-rose-500/15 text-rose-700 dark:text-rose-300'
                }`}
              >
                {comfyReady ? <CheckCircle2 className="w-3 h-3" /> : <AlertTriangle className="w-3 h-3" />}
                {comfyReady ? 'Ready' : comfyOnline ? 'No Checkpoint' : 'Offline'}
              </span>
            </div>
            <p className="text-[11px] text-slate-600 dark:text-slate-400">
              {comfyReady
                ? `${status?.comfyui.checkpoints.length} checkpoint(s) • Default: ${status?.comfyui.defaultCheckpoint}`
                : status?.comfyui.error || `Start ComfyUI CPU at ${status?.comfyui.url || 'http://127.0.0.1:8188'}`}
            </p>
            {status?.comfyui.hardwareWarning && (
              <p className="text-[11px] text-amber-700 dark:text-amber-300 bg-amber-50 dark:bg-amber-500/10 border border-amber-200 dark:border-amber-500/20 rounded-lg px-2 py-1.5">
                {status.comfyui.hardwareWarning}
              </p>
            )}
          </div>
        )}

        {(focusProvider === 'all' || focusProvider === 'video') && (
          <div className="p-3.5 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Film className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
                <span className="text-xs font-bold text-slate-900 dark:text-white">
                  Short Video Maker (FFmpeg)
                </span>
              </div>
              <span
                className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[10px] font-bold ${
                  ffmpegReady
                    ? 'bg-emerald-100 dark:bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                    : 'bg-rose-100 dark:bg-rose-500/15 text-rose-700 dark:text-rose-300'
                }`}
              >
                {ffmpegReady ? <CheckCircle2 className="w-3 h-3" /> : <AlertTriangle className="w-3 h-3" />}
                {ffmpegReady ? 'Ready' : 'FFmpeg Missing'}
              </span>
            </div>
            <p className="text-[11px] text-slate-600 dark:text-slate-400">
              {ffmpegReady
                ? `FFmpeg local MP4 composition ready (scenes, Ken Burns, captions, audio${
                    status?.videoEngine.ttsAvailable ? ' + eSpeak TTS' : ''
                  }).`
                : status?.videoEngine.notes}
            </p>
          </div>
        )}
      </div>

      {pullFeedback && (
        <div
          className={`mx-4 mb-4 p-3 rounded-xl border text-xs ${
            pullFeedback.type === 'success'
              ? 'bg-emerald-50 dark:bg-emerald-500/10 border-emerald-200 dark:border-emerald-500/20 text-emerald-800 dark:text-emerald-300'
              : 'bg-rose-50 dark:bg-rose-500/10 border-rose-200 dark:border-rose-500/20 text-rose-800 dark:text-rose-300'
          }`}
        >
          {pullFeedback.message}
        </div>
      )}

      {/* Windows 11 8GB RAM CPU Setup Guide */}
      {showGuide && (
        <div className="p-4 sm:p-5 bg-slate-50 dark:bg-slate-950 border-t border-slate-200 dark:border-slate-800 space-y-4 text-xs">
          <div className="flex items-center gap-2 font-bold text-slate-900 dark:text-white">
            <HardDrive className="w-4 h-4 text-indigo-600 dark:text-indigo-400" />
            <span>Windows 11 Setup Guide (8 GB RAM • Python 3.11.4 • No Dedicated GPU • Zero API Keys)</span>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div className="p-3.5 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-2">
              <p className="font-bold text-purple-700 dark:text-purple-300">1. Ollama (Text & Scripts)</p>
              <p className="text-slate-600 dark:text-slate-400">
                Install Ollama for Windows and pull a compact 8 GB RAM model:
              </p>
              <pre className="p-2.5 rounded-lg bg-slate-100 dark:bg-slate-950 text-slate-800 dark:text-slate-200 font-mono text-[11px] overflow-x-auto">
{`winget install Ollama.Ollama
ollama pull qwen2.5:1.5b
ollama serve`}
              </pre>
              <p className="text-[11px] text-slate-500">
                Automatically connects to default <code className="font-mono">http://127.0.0.1:11434</code> and selects lightweight installed models.
              </p>
            </div>

            <div className="p-3.5 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-2">
              <p className="font-bold text-pink-700 dark:text-pink-300">2. ComfyUI (CPU Image Engine)</p>
              <p className="text-slate-600 dark:text-slate-400">
                Clone ComfyUI with Python 3.11.4 CPU PyTorch & add an SD 1.5 checkpoint:
              </p>
              <pre className="p-2.5 rounded-lg bg-slate-100 dark:bg-slate-950 text-slate-800 dark:text-slate-200 font-mono text-[11px] overflow-x-auto">
{`git clone https://github.com/Comfy-Org/ComfyUI
cd ComfyUI && pip install -r requirements.txt
python main.py --cpu --lowvram --port 8188`}
              </pre>
              <p className="text-[11px] text-slate-500">
                Place <code className="font-mono">v1-5-pruned-emaonly-fp16.safetensors</code> inside <code className="font-mono">ComfyUI/models/checkpoints/</code>.
              </p>
            </div>

            <div className="p-3.5 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-2">
              <p className="font-bold text-emerald-700 dark:text-emerald-300">3. Short Video Maker (FFmpeg)</p>
              <p className="text-slate-600 dark:text-slate-400">
                Renders scene plates, ComfyUI images, Ken Burns zoom/pan, captions & AAC audio locally via FFmpeg:
              </p>
              <pre className="p-2.5 rounded-lg bg-slate-100 dark:bg-slate-950 text-slate-800 dark:text-slate-200 font-mono text-[11px] overflow-x-auto">
{`winget install Gyan.FFmpeg
# Optional local voice narration:
winget install eSpeak-NG.eSpeak-NG`}
              </pre>
              <p className="text-[11px] text-slate-500">
                Already bundled in this server runtime when FFmpeg is in PATH.
              </p>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
