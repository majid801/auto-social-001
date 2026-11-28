import React, { useState, useEffect } from 'react';
import {
  Sparkles,
  Download,
  FolderPlus,
  RefreshCw,
  AlertTriangle,
  Upload,
  Image as ImageIcon,
  Check,
  PenSquare,
  FolderOpen,
  SlidersHorizontal,
  Wand2,
} from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { collection, addDoc } from 'firebase/firestore';
import { db, handleFirestoreError, OperationType } from '../../lib/firebase';
import {
  generateAIImage,
  uploadMedia,
  fetchMediaList,
  ProvidersStatusResponse,
} from '../../services/api';
import { NavTab } from '../Sidebar';
import { LocalProvidersPanel } from '../LocalProvidersPanel';

interface ImageGeneratorViewProps {
  onNavigate: (tab: NavTab) => void;
}

export const ImageGeneratorView: React.FC<ImageGeneratorViewProps> = ({ onNavigate }) => {
  const { user } = useAuth();

  const [providerStatus, setProviderStatus] = useState<ProvidersStatusResponse | null>(null);
  const [prompt, setPrompt] = useState<string>('');
  const [negativePrompt, setNegativePrompt] = useState<string>(
    'blurry, watermark, signature, low quality, distorted, deformed'
  );
  const [aspectRatio, setAspectRatio] = useState<'1:1' | '4:5' | '9:16' | '16:9'>('1:1');
  const [stylePreset, setStylePreset] = useState<string>('Photographic');
  const [quality, setQuality] = useState<'fast' | 'standard' | 'hd'>('standard');
  const [selectedCheckpoint, setSelectedCheckpoint] = useState<string>('');

  const [mode, setMode] = useState<'t2i' | 'edit' | 'remix'>('t2i');
  const [denoise, setDenoise] = useState<number>(0.65);
  const [steps, setSteps] = useState<number>(16);
  const [cfg, setCfg] = useState<number>(7.0);
  const [seed, setSeed] = useState<string>('-1');
  const [variations, setVariations] = useState<number>(1);

  const [referenceImageUrl, setReferenceImageUrl] = useState<string>('');
  const [libraryImages, setLibraryImages] = useState<any[]>([]);
  const [showRefPicker, setShowRefPicker] = useState<boolean>(false);
  const [showAdvanced, setShowAdvanced] = useState<boolean>(false);

  const [isGenerating, setIsGenerating] = useState<boolean>(false);
  const [generatedImages, setGeneratedImages] = useState<
    Array<{ imageUrl: string; filename?: string; width?: number; height?: number; modelUsed?: string }>
  >([]);
  const [currentImage, setCurrentImage] = useState<string | null>(null);
  const [errorDetails, setErrorDetails] = useState<any>(null);
  const [savedToLibrary, setSavedToLibrary] = useState<boolean>(false);
  const [history, setHistory] = useState<Array<{ url: string; prompt: string; ratio: string; date: string }>>([]);

  const stylePresets = [
    'Photographic',
    'Cinematic',
    'Digital Art',
    'Minimalist Editorial',
    'Warm Natural Daylight',
    'High-Contrast Product Studio',
  ];

  useEffect(() => {
    loadLibrary();
    const rawCtx = sessionStorage.getItem('autosocial_command_context');
    if (rawCtx) {
      try {
        const ctx = JSON.parse(rawCtx);
        if (ctx.topic && Date.now() - (ctx.timestamp || 0) < 30000) {
          setPrompt(ctx.topic);
          if (['1:1', '4:5', '9:16', '16:9'].includes(ctx.aspectRatio)) {
            setAspectRatio(ctx.aspectRatio);
          }
          if (ctx.visualStyle) {
            setStylePreset(ctx.visualStyle);
          }
          sessionStorage.removeItem('autosocial_command_context');
          if (ctx.autoRun) {
            runGenerateImage(ctx.topic);
          }
        }
      } catch {
        // ignore
      }
    }
  }, []);

  useEffect(() => {
    const ckpts = providerStatus?.comfyui?.checkpoints || [];
    if (ckpts.length > 0 && (!selectedCheckpoint || !ckpts.includes(selectedCheckpoint))) {
      setSelectedCheckpoint(providerStatus?.comfyui?.defaultCheckpoint || ckpts[0]);
    }
  }, [providerStatus]);

  const loadLibrary = async () => {
    try {
      const res = await fetchMediaList();
      setLibraryImages((res.files || []).filter((f: any) => f.mediaType === 'image'));
    } catch {
      // ignore
    }
  };

  const runGenerateImage = async (overridePrompt?: string) => {
    const activePrompt = (overridePrompt ?? prompt).trim();
    if (!activePrompt) return;

    if (mode !== 't2i' && !referenceImageUrl) {
      setErrorDetails({
        errorCode: 'REFERENCE_REQUIRED',
        error: `Select or upload a reference image before running ${
          mode === 'edit' ? 'Image-to-Image Edit' : 'Image-to-Image Remix'
        }.`,
      });
      return;
    }

    setIsGenerating(true);
    setErrorDetails(null);
    setSavedToLibrary(false);

    try {
      const parsedSeed = parseInt(seed, 10);
      const effectiveMode = referenceImageUrl ? (mode === 't2i' ? 'edit' : mode) : 't2i';
      const result = await generateAIImage({
        prompt: activePrompt,
        negativePrompt,
        aspectRatio,
        style: stylePreset,
        quality,
        checkpoint: selectedCheckpoint || undefined,
        mode: effectiveMode,
        steps,
        cfg,
        seed: Number.isFinite(parsedSeed) ? parsedSeed : -1,
        denoise,
        variations,
        referenceImageUrl: referenceImageUrl || undefined,
      });

      if (result.success && result.imageUrl) {
        const imgs =
          Array.isArray(result.images) && result.images.length > 0
            ? result.images
            : [{ imageUrl: result.imageUrl }];
        setGeneratedImages(imgs);
        setCurrentImage(imgs[0].imageUrl);
        setHistory((prev) => [
          ...imgs.map((img: any) => ({
            url: img.imageUrl,
            prompt: activePrompt,
            ratio: aspectRatio,
            date: new Date().toLocaleTimeString(),
          })),
          ...prev,
        ]);

        const checkpointName = result.checkpointUsed || selectedCheckpoint || 'comfyui-cpu';
        if (user) {
          for (const img of imgs) {
            try {
              await addDoc(collection(db, 'media'), {
                userId: user.uid,
                name: `ComfyUI: ${activePrompt.slice(0, 36)}`,
                url: img.imageUrl,
                mediaType: 'image',
                dimensions: result.dimensions || aspectRatio,
                source: 'ai_generated',
                model: checkpointName,
                createdAt: new Date().toISOString(),
              });
            } catch {
              // ignore individual auto-save error
            }
          }
          setSavedToLibrary(true);
        }
        loadLibrary();
      } else {
        setErrorDetails(result);
      }
    } catch (err: any) {
      setErrorDetails({ error: err?.message || 'ComfyUI CPU image generation failed.' });
    } finally {
      setIsGenerating(false);
    }
  };

  const handleReferenceUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const res = await uploadMedia(file);
      if (res.success && res.file) {
        setReferenceImageUrl(res.file.url);
        if (mode === 't2i') setMode('edit');
        setErrorDetails(null);
        loadLibrary();
      } else {
        setErrorDetails({ error: res.error || 'Reference upload failed' });
      }
    } catch (err: any) {
      setErrorDetails({ error: err?.message || 'Reference upload failed' });
    }
  };

  const handleManualUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const res = await uploadMedia(file);
      if (res.success && res.file) {
        setCurrentImage(res.file.url);
        setGeneratedImages([{ imageUrl: res.file.url }]);
        setErrorDetails(null);
        loadLibrary();
      } else {
        setErrorDetails({ error: res.error || 'Upload failed' });
      }
    } catch (err: any) {
      setErrorDetails({ error: err?.message || 'Upload failed' });
    }
  };

  const handleSaveToMediaLibrary = async () => {
    if (!user || !currentImage) return;
    try {
      await addDoc(collection(db, 'media'), {
        userId: user.uid,
        name: `ComfyUI: ${prompt.slice(0, 36) || 'Design'}`,
        url: currentImage,
        mediaType: 'image',
        dimensions: aspectRatio,
        source: 'ai_generated',
        model: selectedCheckpoint || 'comfyui-cpu',
        createdAt: new Date().toISOString(),
      });
      setSavedToLibrary(true);
    } catch (err) {
      handleFirestoreError(err, OperationType.CREATE, 'media');
    }
  };

  const handleUseInComposer = () => {
    if (!currentImage) return;
    sessionStorage.setItem(
      'autosocial_composer_prefill',
      JSON.stringify({
        title: prompt.slice(0, 60) || 'AI Visual Post',
        topic: prompt,
        format: aspectRatio === '9:16' ? 'story' : 'post',
        mediaUrl: currentImage,
        mediaType: 'image',
      })
    );
    onNavigate('composer');
  };

  const checkpoints = providerStatus?.comfyui?.checkpoints || [];
  const comfyOnline = Boolean(providerStatus?.comfyui?.online);

  return (
    <div className="space-y-6 max-w-6xl mx-auto animate-fade-in pb-12">
      {/* Header */}
      <div className="p-6 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-xs flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className="w-12 h-12 rounded-2xl bg-pink-50 dark:bg-pink-500/10 text-pink-600 dark:text-pink-400 flex items-center justify-center border border-pink-200 dark:border-pink-500/20">
            <ImageIcon className="w-6 h-6" />
          </div>
          <div>
            <h2 className="text-xl font-bold text-slate-900 dark:text-white">
              ComfyUI CPU Image Studio
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              Text-to-Image & Image-to-Image generation powered locally by ComfyUI (--cpu --lowvram) with zero API keys or watermarks.
            </p>
          </div>
        </div>
      </div>

      {/* Live Local Engine Panel */}
      <LocalProvidersPanel focusProvider="comfyui" onStatusChange={setProviderStatus} />

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* Left Form: 5 Cols */}
        <div className="lg:col-span-5 space-y-5">
          <div className="p-5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-xs space-y-4">
            <form
              onSubmit={(e) => {
                e.preventDefault();
                runGenerateImage();
              }}
              className="space-y-4"
            >
              {/* Mode Selector: T2I / Edit / Remix */}
              <div>
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
                  Generation Mode
                </label>
                <div className="grid grid-cols-3 gap-1.5 p-1 rounded-xl bg-slate-100 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-xs">
                  {[
                    { id: 't2i', label: 'Text-to-Image' },
                    { id: 'edit', label: 'Image-to-Image' },
                    { id: 'remix', label: 'Remix Style' },
                  ].map((m) => (
                    <button
                      key={m.id}
                      type="button"
                      onClick={() => setMode(m.id as any)}
                      className={`py-1.5 rounded-lg font-semibold transition ${
                        mode === m.id
                          ? 'bg-purple-600 text-white shadow-xs'
                          : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                      }`}
                    >
                      {m.label}
                    </button>
                  ))}
                </div>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
                  {mode === 't2i'
                    ? 'Image Prompt'
                    : mode === 'edit'
                    ? 'Edit Instructions (describe changes to reference image)'
                    : 'Remix Prompt (style & scene transformation)'}
                </label>
                <textarea
                  rows={4}
                  value={prompt}
                  onChange={(e) => setPrompt(e.target.value)}
                  placeholder="e.g. Editorial Instagram photo of a minimalist ceramic pour-over coffee setup on oak wood, soft morning window light, 85mm shallow depth of field..."
                  className="w-full px-4 py-3 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-slate-900 dark:text-white placeholder-slate-400 text-xs sm:text-sm focus:outline-hidden focus:border-purple-500 transition resize-none leading-relaxed"
                />
              </div>

              {/* Checkpoint & Variations */}
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
                <div className="sm:col-span-2">
                  <div className="flex items-center justify-between mb-1">
                    <label className="font-semibold text-slate-600 dark:text-slate-400">
                      ComfyUI Checkpoint
                    </label>
                    <span
                      className={`text-[10px] font-semibold ${
                        comfyOnline && checkpoints.length > 0
                          ? 'text-emerald-600 dark:text-emerald-400'
                          : 'text-amber-600 dark:text-amber-400'
                      }`}
                    >
                      {comfyOnline
                        ? checkpoints.length > 0
                          ? `${checkpoints.length} detected`
                          : 'No .safetensors found'
                        : 'ComfyUI Offline'}
                    </span>
                  </div>
                  <select
                    value={selectedCheckpoint}
                    onChange={(e) => setSelectedCheckpoint(e.target.value)}
                    className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-slate-900 dark:text-white"
                  >
                    {checkpoints.length > 0 ? (
                      checkpoints.map((ckpt) => (
                        <option key={ckpt} value={ckpt}>
                          {ckpt}
                        </option>
                      ))
                    ) : (
                      <option value="">Auto-detect default checkpoint (e.g. SD 1.5)</option>
                    )}
                  </select>
                </div>

                <div>
                  <label className="block font-semibold text-slate-600 dark:text-slate-400 mb-1">
                    Variations
                  </label>
                  <select
                    value={variations}
                    onChange={(e) => setVariations(Number(e.target.value))}
                    className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-slate-900 dark:text-white"
                  >
                    <option value={1}>1 Image</option>
                    <option value={2}>2 Images</option>
                    <option value={3}>3 Images</option>
                  </select>
                </div>
              </div>

              {/* Aspect Ratio Selector */}
              <div>
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
                  Instagram Aspect Ratio (8 GB RAM CPU Calibrated)
                </label>
                <div className="grid grid-cols-2 gap-2 text-xs">
                  {[
                    { id: '1:1', label: '1:1 Square', sub: '512×512 Feed (768 HD)' },
                    { id: '4:5', label: '4:5 Portrait', sub: '512×640 Carousel' },
                    { id: '9:16', label: '9:16 Story / Reel', sub: '512×896 Vertical' },
                    { id: '16:9', label: '16:9 Landscape', sub: '896×512 Wide' },
                  ].map((ratio) => (
                    <button
                      key={ratio.id}
                      type="button"
                      onClick={() => setAspectRatio(ratio.id as any)}
                      className={`p-2.5 rounded-xl border text-left transition ${
                        aspectRatio === ratio.id
                          ? 'bg-purple-50 dark:bg-purple-500/10 border-purple-500 text-purple-700 dark:text-purple-300 font-semibold'
                          : 'bg-slate-50 dark:bg-slate-950 border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-400'
                      }`}
                    >
                      <div className="font-semibold text-slate-900 dark:text-white text-xs">
                        {ratio.label}
                      </div>
                      <div className="text-[10px] text-slate-500 dark:text-slate-400">{ratio.sub}</div>
                    </button>
                  ))}
                </div>
              </div>

              {/* Style & Quality */}
              <div className="grid grid-cols-2 gap-3 text-xs">
                <div>
                  <label className="block font-semibold text-slate-600 dark:text-slate-400 mb-1">
                    Visual Preset
                  </label>
                  <select
                    value={stylePreset}
                    onChange={(e) => setStylePreset(e.target.value)}
                    className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-slate-900 dark:text-white"
                  >
                    {stylePresets.map((s) => (
                      <option key={s} value={s}>
                        {s}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block font-semibold text-slate-600 dark:text-slate-400 mb-1">
                    Resolution Mode
                  </label>
                  <select
                    value={quality}
                    onChange={(e) => setQuality(e.target.value as any)}
                    className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-slate-900 dark:text-white"
                  >
                    <option value="fast">Fast Draft (8 GB CPU Speed)</option>
                    <option value="standard">Standard (Balanced CPU)</option>
                    <option value="hd">High Detail (Larger Canvas)</option>
                  </select>
                </div>
              </div>

              {/* Reference Image for Edit / Remix */}
              <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 space-y-2.5 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-semibold text-slate-700 dark:text-slate-300 flex items-center gap-1.5">
                    <Wand2 className="w-3.5 h-3.5 text-purple-600 dark:text-purple-400" />
                    <span>Reference Image ({mode === 't2i' ? 'Optional' : 'Required'})</span>
                  </span>
                  <div className="flex items-center gap-2">
                    <label className="text-purple-600 dark:text-purple-400 hover:underline cursor-pointer flex items-center gap-1 font-semibold">
                      <Upload className="w-3 h-3" />
                      <span>Upload</span>
                      <input
                        type="file"
                        accept="image/png,image/jpeg,image/webp"
                        onChange={handleReferenceUpload}
                        className="hidden"
                      />
                    </label>
                    <button
                      type="button"
                      onClick={() => setShowRefPicker(!showRefPicker)}
                      className="text-purple-600 dark:text-purple-400 hover:underline flex items-center gap-1 font-semibold"
                    >
                      <FolderOpen className="w-3 h-3" />
                      <span>Library</span>
                    </button>
                  </div>
                </div>

                {referenceImageUrl && (
                  <div className="space-y-2">
                    <div className="flex items-center gap-2.5 p-2 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
                      <img
                        src={referenceImageUrl}
                        alt="Reference"
                        className="w-10 h-10 rounded-md object-cover border border-slate-300 dark:border-slate-700 shrink-0"
                      />
                      <span className="truncate text-[11px] text-slate-700 dark:text-slate-300 flex-1">
                        {referenceImageUrl}
                      </span>
                      <button
                        type="button"
                        onClick={() => {
                          setReferenceImageUrl('');
                          if (mode !== 't2i') setMode('t2i');
                        }}
                        className="text-[11px] text-rose-600 dark:text-rose-400 hover:underline shrink-0"
                      >
                        Clear
                      </button>
                    </div>

                    <div>
                      <div className="flex justify-between text-[11px] text-slate-600 dark:text-slate-400 mb-1">
                        <span>Denoise / Edit Strength</span>
                        <span className="font-mono text-purple-700 dark:text-purple-300">
                          {denoise.toFixed(2)}
                        </span>
                      </div>
                      <input
                        type="range"
                        min={0.15}
                        max={1.0}
                        step={0.05}
                        value={denoise}
                        onChange={(e) => setDenoise(parseFloat(e.target.value))}
                        className="w-full accent-purple-600"
                      />
                    </div>
                  </div>
                )}

                {showRefPicker && (
                  <div className="grid grid-cols-4 gap-2 p-2 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 max-h-32 overflow-y-auto">
                    {libraryImages.length === 0 ? (
                      <p className="col-span-4 text-[11px] text-slate-500 text-center py-2">
                        No library images found yet.
                      </p>
                    ) : (
                      libraryImages.map((img) => (
                        <button
                          key={img.url}
                          type="button"
                          onClick={() => {
                            setReferenceImageUrl(img.url);
                            if (mode === 't2i') setMode('edit');
                            setShowRefPicker(false);
                          }}
                          className="aspect-square rounded-lg overflow-hidden border border-slate-200 dark:border-slate-700 hover:border-purple-500"
                        >
                          <img src={img.url} alt={img.filename} className="w-full h-full object-cover" />
                        </button>
                      ))
                    )}
                  </div>
                )}
              </div>

              {/* Advanced Sampling Controls */}
              <div>
                <button
                  type="button"
                  onClick={() => setShowAdvanced(!showAdvanced)}
                  className="text-[11px] font-semibold text-slate-600 dark:text-slate-400 hover:text-purple-600 dark:hover:text-purple-400 flex items-center gap-1"
                >
                  <SlidersHorizontal className="w-3.5 h-3.5" />
                  <span>{showAdvanced ? 'Hide' : 'Show'} Steps, CFG, Seed & Negative Prompt</span>
                </button>

                {showAdvanced && (
                  <div className="mt-2.5 p-3 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 space-y-2.5 text-xs">
                    <div className="grid grid-cols-3 gap-2.5">
                      <div>
                        <label className="block text-[11px] text-slate-600 dark:text-slate-400 mb-1">
                          Steps ({steps})
                        </label>
                        <input
                          type="range"
                          min={2}
                          max={35}
                          value={steps}
                          onChange={(e) => setSteps(Number(e.target.value))}
                          className="w-full accent-purple-600"
                        />
                      </div>
                      <div>
                        <label className="block text-[11px] text-slate-600 dark:text-slate-400 mb-1">
                          CFG ({cfg.toFixed(1)})
                        </label>
                        <input
                          type="range"
                          min={1}
                          max={12}
                          step={0.5}
                          value={cfg}
                          onChange={(e) => setCfg(parseFloat(e.target.value))}
                          className="w-full accent-purple-600"
                        />
                      </div>
                      <div>
                        <label className="block text-[11px] text-slate-600 dark:text-slate-400 mb-1">
                          Seed (-1 rand)
                        </label>
                        <input
                          type="number"
                          value={seed}
                          onChange={(e) => setSeed(e.target.value)}
                          className="w-full px-2.5 py-1.5 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 font-mono text-xs text-slate-900 dark:text-white"
                        />
                      </div>
                    </div>
                    <div>
                      <label className="block text-[11px] text-slate-600 dark:text-slate-400 mb-1">
                        Negative Prompt
                      </label>
                      <input
                        type="text"
                        value={negativePrompt}
                        onChange={(e) => setNegativePrompt(e.target.value)}
                        className="w-full px-2.5 py-1.5 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-xs text-slate-900 dark:text-white"
                      />
                    </div>
                  </div>
                )}
              </div>

              <button
                type="submit"
                disabled={isGenerating || !prompt.trim()}
                className="w-full py-3 rounded-xl bg-gradient-to-r from-purple-600 via-pink-600 to-indigo-600 hover:from-purple-500 hover:to-indigo-500 text-white font-semibold text-xs sm:text-sm shadow-md shadow-purple-600/25 transition flex items-center justify-center gap-2 disabled:opacity-50"
              >
                {isGenerating ? (
                  <>
                    <RefreshCw className="w-4 h-4 animate-spin" />
                    <span>Running ComfyUI CPU Workflow...</span>
                  </>
                ) : (
                  <>
                    <Sparkles className="w-4 h-4" />
                    <span>
                      {mode === 'edit'
                        ? 'Run ComfyUI Image-to-Image Edit'
                        : mode === 'remix'
                        ? 'Remix Image with ComfyUI'
                        : 'Generate Instagram Visual'}
                    </span>
                  </>
                )}
              </button>
            </form>
          </div>
        </div>

        {/* Right Output Preview: 7 Cols */}
        <div className="lg:col-span-7 space-y-5">
          <div className="p-5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-xs flex flex-col items-center justify-center min-h-[420px]">
            {isGenerating ? (
              <div className="p-8 text-center space-y-3">
                <div className="w-16 h-16 mx-auto rounded-2xl bg-purple-100 dark:bg-purple-500/20 text-purple-600 dark:text-purple-400 flex items-center justify-center">
                  <Sparkles className="w-8 h-8 animate-spin" />
                </div>
                <h4 className="text-sm font-semibold text-slate-900 dark:text-white">
                  Running Local ComfyUI CPU Graph...
                </h4>
                <p className="text-xs text-slate-500 dark:text-slate-400 max-w-xs mx-auto">
                  Submitting {mode.toUpperCase()} ({aspectRatio}, {steps} steps) to{' '}
                  {selectedCheckpoint || 'local ComfyUI'}. CPU inference may take 20–90 seconds depending on resolution.
                </p>
              </div>
            ) : currentImage ? (
              <div className="w-full space-y-4">
                <div className="relative rounded-2xl overflow-hidden bg-slate-950 border border-slate-200 dark:border-slate-800 flex items-center justify-center max-h-[460px]">
                  <img
                    src={currentImage}
                    alt={prompt}
                    className="max-h-[460px] w-auto object-contain mx-auto"
                  />
                </div>

                {generatedImages.length > 1 && (
                  <div className="flex gap-2 overflow-x-auto pb-1">
                    {generatedImages.map((img, i) => (
                      <button
                        key={img.imageUrl}
                        type="button"
                        onClick={() => setCurrentImage(img.imageUrl)}
                        className={`w-16 h-16 rounded-xl overflow-hidden border-2 shrink-0 ${
                          currentImage === img.imageUrl
                            ? 'border-purple-500'
                            : 'border-slate-200 dark:border-slate-800'
                        }`}
                      >
                        <img
                          src={img.imageUrl}
                          alt={`Variation ${i + 1}`}
                          className="w-full h-full object-cover"
                        />
                      </button>
                    ))}
                  </div>
                )}

                <div className="flex flex-wrap items-center justify-between gap-2 pt-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={handleUseInComposer}
                      className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold flex items-center gap-1.5"
                    >
                      <PenSquare className="w-3.5 h-3.5" />
                      <span>Use in Post Composer</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setReferenceImageUrl(currentImage);
                        setMode('edit');
                      }}
                      className="px-3 py-2 rounded-xl bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-800 dark:text-slate-200 text-xs font-semibold flex items-center gap-1.5"
                    >
                      <Wand2 className="w-3.5 h-3.5 text-purple-600 dark:text-purple-400" />
                      <span>Edit / Remix This</span>
                    </button>
                  </div>

                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={handleSaveToMediaLibrary}
                      disabled={savedToLibrary}
                      className="px-3.5 py-2 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-800 dark:text-slate-200 text-xs font-semibold flex items-center gap-1.5 disabled:opacity-50"
                    >
                      {savedToLibrary ? (
                        <Check className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                      ) : (
                        <FolderPlus className="w-3.5 h-3.5" />
                      )}
                      <span>{savedToLibrary ? 'Saved to Library' : 'Save to Library'}</span>
                    </button>

                    <a
                      href={currentImage}
                      download={`autosocial-comfyui-${Date.now()}.png`}
                      className="px-4 py-2 rounded-xl bg-purple-600 hover:bg-purple-500 text-white text-xs font-semibold flex items-center gap-1.5"
                    >
                      <Download className="w-3.5 h-3.5" />
                      <span>Download</span>
                    </a>
                  </div>
                </div>
              </div>
            ) : errorDetails ? (
              <div className="p-6 text-center space-y-4 max-w-lg">
                <div className="w-12 h-12 mx-auto rounded-2xl bg-amber-50 dark:bg-amber-500/10 text-amber-600 dark:text-amber-400 flex items-center justify-center border border-amber-200 dark:border-amber-500/30">
                  <AlertTriangle className="w-6 h-6" />
                </div>
                <div className="space-y-1.5">
                  <h4 className="text-sm font-bold text-slate-900 dark:text-white">
                    ComfyUI Engine Notice ({errorDetails.errorCode || 'UNAVAILABLE'})
                  </h4>
                  <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
                    {errorDetails.error}
                  </p>
                  {errorDetails.suggestion && (
                    <p className="text-xs text-purple-700 dark:text-purple-400 font-medium pt-1">
                      {errorDetails.suggestion}
                    </p>
                  )}
                </div>

                <div className="p-4 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 space-y-3">
                  <p className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                    Or Continue with Uploaded / Existing Assets:
                  </p>
                  <div className="flex flex-wrap items-center justify-center gap-2">
                    <label className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-purple-600 hover:bg-purple-500 text-white text-xs font-semibold cursor-pointer">
                      <Upload className="w-3.5 h-3.5" />
                      <span>Upload Image File</span>
                      <input
                        type="file"
                        onChange={handleManualUpload}
                        accept="image/*"
                        className="hidden"
                      />
                    </label>
                    <button
                      type="button"
                      onClick={() => onNavigate('media')}
                      className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-slate-200 dark:bg-slate-800 text-slate-800 dark:text-slate-200 text-xs font-semibold hover:bg-slate-300 dark:hover:bg-slate-700"
                    >
                      <FolderOpen className="w-3.5 h-3.5" />
                      <span>Open Media Library</span>
                    </button>
                  </div>
                </div>
              </div>
            ) : (
              <div className="p-8 text-center text-slate-500 dark:text-slate-400 space-y-2">
                <ImageIcon className="w-12 h-12 mx-auto text-slate-400" />
                <h4 className="text-sm font-semibold text-slate-800 dark:text-slate-200">
                  Ready for Local ComfyUI CPU Inference
                </h4>
                <p className="text-xs max-w-sm mx-auto">
                  Start local ComfyUI (<code className="font-mono">python main.py --cpu --lowvram --port 8188</code>) with an SD 1.5 checkpoint, or upload/pick an image to edit.
                </p>
              </div>
            )}
          </div>

          {history.length > 0 && (
            <div className="p-5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-xs space-y-3">
              <span className="text-xs font-bold uppercase tracking-wider text-purple-600 dark:text-purple-400">
                Session Generation History ({history.length})
              </span>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                {history.map((h, i) => (
                  <div
                    key={`${h.url}-${i}`}
                    onClick={() => setCurrentImage(h.url)}
                    className="cursor-pointer group relative rounded-xl overflow-hidden aspect-square border border-slate-200 dark:border-slate-800 bg-slate-950"
                  >
                    <img
                      src={h.url}
                      alt={h.prompt}
                      className="w-full h-full object-cover group-hover:scale-105 transition"
                    />
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
