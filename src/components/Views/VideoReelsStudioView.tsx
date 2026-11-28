import React, { useState, useEffect, useRef } from 'react';
import {
  Film,
  Sparkles,
  Music,
  TrendingUp,
  Upload,
  Copy,
  Check,
  FolderPlus,
  PenSquare,
  AlertTriangle,
  RefreshCw,
  Video,
  FolderOpen,
  Download,
  Plus,
  Trash2,
  Wand2,
  ArrowUp,
  ArrowDown,
} from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { collection, addDoc } from 'firebase/firestore';
import { db, handleFirestoreError, OperationType } from '../../lib/firebase';
import {
  generateReelVideoPlan,
  generateAIVideo,
  fetchAIVideoStatus,
  uploadMedia,
  fetchMediaList,
  ProvidersStatusResponse,
  ShortVideoScenePayload,
} from '../../services/api';
import { NavTab } from '../Sidebar';
import { LocalProvidersPanel } from '../LocalProvidersPanel';

interface VideoReelsStudioViewProps {
  onNavigate: (tab: NavTab) => void;
}

const DEFAULT_SCENES: ShortVideoScenePayload[] = [
  {
    headline: 'HOOK',
    subtitleText: 'Stop scrolling — 3 creator habits that double output.',
    durationSeconds: 3.5,
    motion: 'zoom_in',
  },
  {
    headline: 'INSIGHT 1',
    subtitleText: 'Batch-script hooks using local open-source templates.',
    durationSeconds: 3.5,
    motion: 'pan_left',
  },
  {
    headline: 'TAKEAWAY',
    subtitleText: 'Save this workflow and publish consistently.',
    durationSeconds: 3.0,
    motion: 'zoom_out',
  },
];

export const VideoReelsStudioView: React.FC<VideoReelsStudioViewProps> = ({ onNavigate }) => {
  const { user } = useAuth();

  const [providerStatus, setProviderStatus] = useState<ProvidersStatusResponse | null>(null);

  // Reel Script & Storyboard Planner (Ollama)
  const [topic, setTopic] = useState<string>('');
  const [duration, setDuration] = useState<string>('30s');
  const [tone, setTone] = useState<string>('Fast-paced, High-Energy, Educational');
  const [isGeneratingPlan, setIsGeneratingPlan] = useState<boolean>(false);
  const [planError, setPlanError] = useState<string | null>(null);
  const [reelPlan, setReelPlan] = useState<any>(null);

  // Short Video Maker (FFmpeg Local MP4 Creator)
  const [videoPrompt, setVideoPrompt] = useState<string>('');
  const [scenes, setScenes] = useState<ShortVideoScenePayload[]>(DEFAULT_SCENES);
  const [videoAspectRatio, setVideoAspectRatio] = useState<'9:16' | '16:9' | '1:1'>('9:16');
  const [resolution, setResolution] = useState<'480p' | '720p' | '1080p'>('720p');
  const [transition, setTransition] = useState<'fade' | 'slideleft' | 'wipeup' | 'none'>('fade');
  const [captionStyle, setCaptionStyle] = useState<
    'bottom_pill' | 'centered_bold' | 'minimal' | 'none'
  >('bottom_pill');
  const [musicMode, setMusicMode] = useState<'ambient' | 'custom' | 'none'>('ambient');
  const [customMusicUrl, setCustomMusicUrl] = useState<string>('');
  const [voiceoverText, setVoiceoverText] = useState<string>('');

  const [libraryImages, setLibraryImages] = useState<any[]>([]);
  const [libraryAudio, setLibraryAudio] = useState<any[]>([]);
  const [pickerSceneIdx, setPickerSceneIdx] = useState<number | null>(null);

  const [videoJobStatus, setVideoJobStatus] = useState<
    'idle' | 'queued' | 'processing' | 'completed' | 'failed'
  >('idle');
  const [jobProgress, setJobProgress] = useState<number>(0);
  const [jobStage, setJobStage] = useState<string>('');
  const [activeJobId, setActiveJobId] = useState<string | null>(null);
  const [videoError, setVideoError] = useState<{
    error: string;
    suggestion?: string;
    errorCode?: string;
  } | null>(null);
  const [activeVideoUrl, setActiveVideoUrl] = useState<string | null>(null);
  const [videoMeta, setVideoMeta] = useState<any>(null);

  const [copiedScript, setCopiedScript] = useState<boolean>(false);
  const [savedSuccess, setSavedSuccess] = useState<boolean>(false);

  const pollTimerRef = useRef<number | null>(null);

  useEffect(() => {
    loadMediaLibrary();

    const rawCtx = sessionStorage.getItem('autosocial_command_context');
    if (rawCtx) {
      try {
        const ctx = JSON.parse(rawCtx);
        if (ctx.topic && Date.now() - (ctx.timestamp || 0) < 30000) {
          setTopic(ctx.topic);
          setVideoPrompt(ctx.topic);
          sessionStorage.removeItem('autosocial_command_context');
          if (ctx.autoRun) {
            runGeneratePlan(ctx.topic);
          }
        }
      } catch {
        // ignore
      }
    }

    return () => {
      if (pollTimerRef.current) window.clearInterval(pollTimerRef.current);
    };
  }, []);

  const loadMediaLibrary = async () => {
    try {
      const res = await fetchMediaList();
      const files = res.files || [];
      setLibraryImages(files.filter((f: any) => f.mediaType === 'image'));
      setLibraryAudio(files.filter((f: any) => f.mediaType === 'audio'));
    } catch {
      // ignore
    }
  };

  const runGeneratePlan = async (overrideTopic?: string) => {
    const activeTopic = (overrideTopic ?? topic).trim();
    if (!activeTopic) return;

    setIsGeneratingPlan(true);
    setPlanError(null);
    setSavedSuccess(false);

    try {
      const res = await generateReelVideoPlan({ topic: activeTopic, duration, tone });
      if (res.success && res.plan) {
        setReelPlan(res.plan);
        if (res.plan.videoGenPrompt && !videoPrompt) {
          setVideoPrompt(res.plan.videoGenPrompt);
        }
      } else {
        setPlanError(res.error || 'Failed to generate Reel storyboard via local Ollama.');
      }
    } catch (err: any) {
      setPlanError(err?.message || 'Reel storyboard generation error.');
    } finally {
      setIsGeneratingPlan(false);
    }
  };

  const handleLoadPlanIntoScenes = () => {
    if (!reelPlan || !Array.isArray(reelPlan.storyboard)) return;
    const motions: Array<ShortVideoScenePayload['motion']> = [
      'zoom_in',
      'pan_left',
      'zoom_out',
      'pan_right',
    ];
    const mapped: ShortVideoScenePayload[] = reelPlan.storyboard.slice(0, 8).map((s: any, i: number) => {
      const parsedDur = parseFloat(String(s.duration || '3.5').replace(/[^0-9.]/g, ''));
      return {
        headline: i === 0 ? 'HOOK' : `SCENE ${i + 1}`,
        subtitleText: (s.onScreenText || s.voiceover || s.visualPrompt || '').slice(0, 140),
        durationSeconds: Number.isFinite(parsedDur) ? Math.min(Math.max(parsedDur, 2), 8) : 3.5,
        motion: motions[i % motions.length],
      };
    });
    if (mapped.length > 0) {
      setScenes(mapped);
      if (reelPlan.audioVoiceover) {
        setVoiceoverText(String(reelPlan.audioVoiceover).slice(0, 500));
      }
      if (!videoPrompt.trim() && topic.trim()) {
        setVideoPrompt(topic.trim());
      }
    }
  };

  const handleSplitScriptIntoScenes = () => {
    const src = (videoPrompt || topic).trim();
    if (!src) return;
    const parts = src
      .split(/(?<=[.!?])\s+|\n+/)
      .map((s) => s.trim())
      .filter((s) => s.length > 2)
      .slice(0, 6);

    const motions: Array<ShortVideoScenePayload['motion']> = [
      'zoom_in',
      'pan_left',
      'zoom_out',
      'pan_right',
    ];
    const items =
      parts.length >= 2
        ? parts
        : [
            src,
            'Key creator takeaway & visual spotlight',
            'Save and follow for more practical tips',
          ];

    setScenes(
      items.map((text, idx) => ({
        headline: idx === 0 ? 'INTRO' : idx === items.length - 1 ? 'CTA' : `SCENE ${idx + 1}`,
        subtitleText: text,
        durationSeconds: 3.5,
        motion: motions[idx % motions.length],
      }))
    );
  };

  const handleSceneImageUpload = async (idx: number, e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const res = await uploadMedia(file);
      if (res.success && res.file) {
        setScenes((prev) =>
          prev.map((sc, i) => (i === idx ? { ...sc, imageUrl: res.file.url } : sc))
        );
        loadMediaLibrary();
      } else {
        setVideoError({ error: res.error || 'Scene image upload failed' });
      }
    } catch (err: any) {
      setVideoError({ error: err?.message || 'Scene image upload failed' });
    }
  };

  const handleCustomAudioUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const res = await uploadMedia(file);
      if (res.success && res.file) {
        setCustomMusicUrl(res.file.url);
        setMusicMode('custom');
        loadMediaLibrary();
      } else {
        setVideoError({ error: res.error || 'Audio track upload failed (use MP3, WAV, or M4A)' });
      }
    } catch (err: any) {
      setVideoError({ error: err?.message || 'Audio upload error' });
    }
  };

  const handleRenderShortVideo = async () => {
    const cleanScenes = scenes
      .map((s) => ({
        ...s,
        subtitleText: (s.subtitleText || '').trim(),
      }))
      .filter((s) => s.subtitleText.length > 0 || Boolean(s.imageUrl));

    const effectivePrompt = (videoPrompt || cleanScenes[0]?.subtitleText || topic).trim();
    if (!effectivePrompt && cleanScenes.length === 0) return;

    if (pollTimerRef.current) {
      window.clearInterval(pollTimerRef.current);
      pollTimerRef.current = null;
    }

    setVideoJobStatus('queued');
    setJobProgress(8);
    setJobStage('Queueing FFmpeg Short Video Maker job...');
    setVideoError(null);
    setActiveJobId(null);

    try {
      const res = await generateAIVideo({
        prompt: effectivePrompt,
        scenes: cleanScenes.length > 0 ? cleanScenes : undefined,
        aspectRatio: videoAspectRatio,
        resolution,
        transition,
        captionStyle,
        musicMode,
        customMusicUrl: musicMode === 'custom' ? customMusicUrl || undefined : undefined,
        voiceoverText: voiceoverText.trim() || undefined,
      });

      if (res.jobId) setActiveJobId(res.jobId);

      if (!res.success || res.status === 'failed') {
        setVideoJobStatus('failed');
        setVideoError({
          error: res.error || 'Short Video Maker render request failed.',
          suggestion: res.suggestion,
          errorCode: res.errorCode,
        });
        return;
      }

      if (res.status === 'completed' && res.videoUrl) {
        setJobProgress(100);
        setJobStage('Completed');
        await handleVideoCompleted(res.videoUrl, effectivePrompt, res);
        return;
      }

      setVideoJobStatus('processing');
      if (typeof res.progress === 'number') setJobProgress(res.progress);
      if (res.stage) setJobStage(res.stage);

      const jobId = res.jobId;
      pollTimerRef.current = window.setInterval(async () => {
        try {
          const st = await fetchAIVideoStatus(jobId);
          if (typeof st.progress === 'number') setJobProgress(st.progress);
          if (st.stage) setJobStage(st.stage);

          if (st.status === 'completed' && st.videoUrl) {
            if (pollTimerRef.current) window.clearInterval(pollTimerRef.current);
            pollTimerRef.current = null;
            setJobProgress(100);
            setJobStage('Completed');
            await handleVideoCompleted(st.videoUrl, effectivePrompt, st);
          } else if (st.status === 'failed') {
            if (pollTimerRef.current) window.clearInterval(pollTimerRef.current);
            pollTimerRef.current = null;
            setVideoJobStatus('failed');
            setVideoError({
              error: st.error || 'FFmpeg Short Video Maker render failed.',
              suggestion: st.suggestion,
              errorCode: st.errorCode,
            });
          }
        } catch {
          // keep polling briefly
        }
      }, 1500);
    } catch (err: any) {
      setVideoJobStatus('failed');
      setVideoError({ error: err?.message || 'Short Video Maker error.' });
    }
  };

  const handleVideoCompleted = async (url: string, promptUsed: string, meta?: any) => {
    setActiveVideoUrl(url);
    setVideoMeta(meta || null);
    setVideoJobStatus('completed');
    if (user) {
      try {
        await addDoc(collection(db, 'media'), {
          userId: user.uid,
          name: `Short Video: ${promptUsed.slice(0, 36)}`,
          url,
          mediaType: 'video',
          dimensions: videoAspectRatio,
          source: 'ai_generated',
          model: 'short-video-maker-ffmpeg',
          createdAt: new Date().toISOString(),
        });
      } catch {
        // ignore
      }
    }
  };

  const handleVideoUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setVideoError(null);
    try {
      const res = await uploadMedia(file);
      if (res.success && res.file) {
        setActiveVideoUrl(res.file.url);
        setVideoJobStatus('completed');
      } else {
        setVideoError({ error: res.error || 'Upload failed' });
      }
    } catch (err: any) {
      setVideoError({ error: err?.message || 'Upload error' });
    }
  };

  const handleSaveToDrafts = async () => {
    if (!user) return;
    try {
      await addDoc(collection(db, 'posts'), {
        userId: user.uid,
        title: reelPlan?.reelTitle || topic || 'Instagram Reel',
        topic,
        format: 'reel',
        status: 'draft',
        hook: reelPlan?.openingHook || '',
        caption: reelPlan?.caption || videoPrompt || scenes.map((s) => s.subtitleText).join(' '),
        hashtags: reelPlan?.hashtags || '',
        script: reelPlan ? JSON.stringify(reelPlan.storyboard, null, 2) : JSON.stringify(scenes, null, 2),
        musicDescription: reelPlan?.bgMusic || musicMode,
        suggestedDuration: duration,
        mediaUrl: activeVideoUrl || '',
        mediaType: 'video',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      });
      setSavedSuccess(true);
      setTimeout(() => setSavedSuccess(false), 3000);
    } catch (err) {
      handleFirestoreError(err, OperationType.CREATE, 'posts');
    }
  };

  const handleSendToComposer = () => {
    sessionStorage.setItem(
      'autosocial_composer_prefill',
      JSON.stringify({
        title: reelPlan?.reelTitle || topic || 'Instagram Reel',
        topic,
        format: 'reel',
        hook: reelPlan?.openingHook || '',
        caption: reelPlan?.caption || scenes.map((s) => s.subtitleText).join('\n'),
        hashtags: reelPlan?.hashtags || '',
        mediaUrl: activeVideoUrl || '',
        mediaType: 'video',
      })
    );
    onNavigate('composer');
  };

  const moveScene = (idx: number, dir: -1 | 1) => {
    const target = idx + dir;
    if (target < 0 || target >= scenes.length) return;
    const copy = [...scenes];
    const [item] = copy.splice(idx, 1);
    copy.splice(target, 0, item);
    setScenes(copy);
  };

  const totalSceneDuration = scenes.reduce((acc, s) => acc + (Number(s.durationSeconds) || 3), 0);
  const ttsAvailable = Boolean(providerStatus?.videoEngine?.ttsAvailable);

  return (
    <div className="space-y-6 max-w-7xl mx-auto animate-fade-in pb-12">
      {/* Header */}
      <div className="p-6 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-xs">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="w-12 h-12 rounded-2xl bg-purple-50 dark:bg-purple-500/10 text-purple-600 dark:text-purple-400 flex items-center justify-center border border-purple-200 dark:border-purple-500/20">
              <Film className="w-6 h-6" />
            </div>
            <div>
              <h2 className="text-xl font-bold text-slate-900 dark:text-white">
                Short Video Maker & Reels Studio (FFmpeg Local)
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                Build multi-scene 9:16 MP4 Reels from scripts, ComfyUI images, Ken Burns zoom/pan motion, burned-in captions & audio tracks — zero GPU or paid APIs required.
              </p>
            </div>
          </div>
          <span className="px-3 py-1 rounded-lg bg-emerald-50 dark:bg-emerald-500/10 border border-emerald-200 dark:border-emerald-500/25 text-emerald-700 dark:text-emerald-300 text-[11px] font-semibold self-start">
            FFmpeg Scene & Motion Engine (Non-Diffusion)
          </span>
        </div>
      </div>

      {/* Local Providers Status */}
      <LocalProvidersPanel focusProvider="video" onStatusChange={setProviderStatus} />

      {/* Short Video Maker Render Workspace */}
      <div className="p-6 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-xs space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Video className="w-4 h-4 text-pink-600 dark:text-pink-400" />
            <h3 className="text-sm font-bold text-slate-900 dark:text-white">
              Short Video Maker MP4 Composer ({scenes.length} scenes • ~{totalSceneDuration.toFixed(1)}s)
            </h3>
          </div>

          {videoJobStatus !== 'idle' && (
            <span
              className={`px-2.5 py-0.5 rounded-md text-[11px] font-semibold uppercase ${
                videoJobStatus === 'completed'
                  ? 'bg-emerald-100 dark:bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                  : videoJobStatus === 'failed'
                  ? 'bg-rose-100 dark:bg-rose-500/15 text-rose-700 dark:text-rose-300'
                  : 'bg-purple-100 dark:bg-purple-500/15 text-purple-700 dark:text-purple-300'
              }`}
            >
              {videoJobStatus} {videoJobStatus === 'processing' ? `(${jobProgress}%)` : ''}
            </span>
          )}
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          {/* Left 7 Cols: Script, Settings & Scene Stack */}
          <div className="lg:col-span-7 space-y-4">
            <div className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                <label className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                  Reel Script / Concept Prompt
                </label>
                <button
                  type="button"
                  onClick={handleSplitScriptIntoScenes}
                  disabled={!(videoPrompt || topic).trim()}
                  className="text-[11px] font-semibold text-purple-600 dark:text-purple-400 hover:underline flex items-center gap-1 disabled:opacity-40"
                >
                  <Wand2 className="w-3 h-3" />
                  <span>Auto-Split Script into Scenes</span>
                </button>
              </div>
              <textarea
                rows={2}
                value={videoPrompt}
                onChange={(e) => setVideoPrompt(e.target.value)}
                placeholder="Paste a short multi-sentence script to auto-split into timed scenes, or edit scenes directly below..."
                className="w-full px-3.5 py-2.5 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-xs sm:text-sm text-slate-900 dark:text-white resize-none"
              />
            </div>

            {/* Output Settings Row */}
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
              <div>
                <label className="block text-slate-600 dark:text-slate-400 mb-1 font-medium">
                  Aspect Ratio
                </label>
                <select
                  value={videoAspectRatio}
                  onChange={(e) => setVideoAspectRatio(e.target.value as any)}
                  className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-slate-900 dark:text-white"
                >
                  <option value="9:16">9:16 Reels / Story</option>
                  <option value="1:1">1:1 Square Feed</option>
                  <option value="16:9">16:9 Landscape</option>
                </select>
              </div>

              <div>
                <label className="block text-slate-600 dark:text-slate-400 mb-1 font-medium">
                  Resolution
                </label>
                <select
                  value={resolution}
                  onChange={(e) => setResolution(e.target.value as any)}
                  className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-slate-900 dark:text-white"
                >
                  <option value="480p">480p (Fast CPU)</option>
                  <option value="720p">720p (Sharp Reels)</option>
                  <option value="1080p">1080p (Full HD)</option>
                </select>
              </div>

              <div>
                <label className="block text-slate-600 dark:text-slate-400 mb-1 font-medium">
                  Transition
                </label>
                <select
                  value={transition}
                  onChange={(e) => setTransition(e.target.value as any)}
                  className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-slate-900 dark:text-white"
                >
                  <option value="fade">Crossfade</option>
                  <option value="slideleft">Slide Left</option>
                  <option value="wipeup">Wipe Up</option>
                  <option value="none">Hard Cut</option>
                </select>
              </div>

              <div>
                <label className="block text-slate-600 dark:text-slate-400 mb-1 font-medium">
                  Caption Style
                </label>
                <select
                  value={captionStyle}
                  onChange={(e) => setCaptionStyle(e.target.value as any)}
                  className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-slate-900 dark:text-white"
                >
                  <option value="bottom_pill">Bottom Pill Box</option>
                  <option value="centered_bold">Centered Bold</option>
                  <option value="minimal">Minimal Shadow</option>
                  <option value="none">No Captions</option>
                </select>
              </div>
            </div>

            {/* Scene Stack Builder */}
            <div className="space-y-2.5">
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold uppercase tracking-wider text-purple-600 dark:text-purple-400">
                  Timeline Scenes (Up to 8)
                </span>
                <button
                  type="button"
                  disabled={scenes.length >= 8}
                  onClick={() =>
                    setScenes((prev) => [
                      ...prev,
                      {
                        headline: `SCENE ${prev.length + 1}`,
                        subtitleText: 'Add key message or caption for this scene...',
                        durationSeconds: 3.5,
                        motion: 'zoom_in',
                      },
                    ])
                  }
                  className="px-2.5 py-1 rounded-lg bg-purple-50 dark:bg-purple-500/10 text-purple-700 dark:text-purple-300 border border-purple-200 dark:border-purple-500/20 text-xs font-semibold flex items-center gap-1 disabled:opacity-40"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>Add Scene</span>
                </button>
              </div>

              <div className="space-y-2.5 max-h-[380px] overflow-y-auto pr-1">
                {scenes.map((scene, idx) => (
                  <div
                    key={idx}
                    className="p-3.5 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 space-y-2 text-xs"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <span className="px-2 py-0.5 rounded bg-purple-600 text-white font-bold text-[10px]">
                          #{idx + 1}
                        </span>
                        <input
                          type="text"
                          value={scene.headline || ''}
                          onChange={(e) =>
                            setScenes((prev) =>
                              prev.map((s, i) => (i === idx ? { ...s, headline: e.target.value } : s))
                            )
                          }
                          placeholder="Badge (optional)"
                          className="w-28 px-2 py-1 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-[11px] font-bold text-slate-900 dark:text-white"
                        />
                      </div>

                      <div className="flex items-center gap-1.5">
                        <select
                          value={scene.motion || 'zoom_in'}
                          onChange={(e) =>
                            setScenes((prev) =>
                              prev.map((s, i) =>
                                i === idx ? { ...s, motion: e.target.value as any } : s
                              )
                            )
                          }
                          className="px-2 py-1 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-[11px] text-slate-800 dark:text-slate-200"
                        >
                          <option value="zoom_in">Ken Burns Zoom In</option>
                          <option value="zoom_out">Ken Burns Zoom Out</option>
                          <option value="pan_left">Pan Left</option>
                          <option value="pan_right">Pan Right</option>
                          <option value="static">Static Frame</option>
                        </select>

                        <input
                          type="number"
                          min={2}
                          max={10}
                          step={0.5}
                          value={scene.durationSeconds || 3.5}
                          onChange={(e) =>
                            setScenes((prev) =>
                              prev.map((s, i) =>
                                i === idx ? { ...s, durationSeconds: parseFloat(e.target.value) || 3 } : s
                              )
                            )
                          }
                          title="Duration in seconds"
                          className="w-16 px-2 py-1 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-[11px] font-mono text-slate-900 dark:text-white"
                        />
                        <span className="text-[10px] text-slate-500">s</span>

                        <button
                          type="button"
                          onClick={() => moveScene(idx, -1)}
                          disabled={idx === 0}
                          className="p-1 text-slate-500 hover:text-slate-900 dark:hover:text-white disabled:opacity-30"
                        >
                          <ArrowUp className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => moveScene(idx, 1)}
                          disabled={idx === scenes.length - 1}
                          className="p-1 text-slate-500 hover:text-slate-900 dark:hover:text-white disabled:opacity-30"
                        >
                          <ArrowDown className="w-3.5 h-3.5" />
                        </button>
                        {scenes.length > 1 && (
                          <button
                            type="button"
                            onClick={() => setScenes((prev) => prev.filter((_, i) => i !== idx))}
                            className="p-1 text-slate-500 hover:text-rose-600 dark:hover:text-rose-400"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                    </div>

                    <textarea
                      rows={2}
                      value={scene.subtitleText}
                      onChange={(e) =>
                        setScenes((prev) =>
                          prev.map((s, i) =>
                            i === idx ? { ...s, subtitleText: e.target.value } : s
                          )
                        )
                      }
                      placeholder="On-screen caption text for this scene..."
                      className="w-full px-2.5 py-1.5 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-xs text-slate-900 dark:text-white resize-none"
                    />

                    {/* Background image attachment per scene */}
                    <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
                      <div className="flex items-center gap-2 min-w-0">
                        {scene.imageUrl ? (
                          <>
                            <img
                              src={scene.imageUrl}
                              alt="Scene bg"
                              className="w-8 h-8 rounded object-cover border border-slate-300 dark:border-slate-700"
                            />
                            <span className="text-[11px] text-emerald-700 dark:text-emerald-400 truncate max-w-[180px]">
                              Image attached
                            </span>
                            <button
                              type="button"
                              onClick={() =>
                                setScenes((prev) =>
                                  prev.map((s, i) => (i === idx ? { ...s, imageUrl: undefined } : s))
                                )
                              }
                              className="text-[11px] text-rose-600 dark:text-rose-400 hover:underline"
                            >
                              Remove
                            </button>
                          </>
                        ) : (
                          <span className="text-[11px] text-slate-500 dark:text-slate-400">
                            Background: Styled color plate (or attach image)
                          </span>
                        )}
                      </div>

                      <div className="flex items-center gap-2">
                        <label className="text-[11px] font-semibold text-purple-600 dark:text-purple-400 hover:underline cursor-pointer flex items-center gap-1">
                          <Upload className="w-3 h-3" />
                          <span>Upload Image</span>
                          <input
                            type="file"
                            accept="image/png,image/jpeg,image/webp"
                            onChange={(e) => handleSceneImageUpload(idx, e)}
                            className="hidden"
                          />
                        </label>
                        <button
                          type="button"
                          onClick={() => setPickerSceneIdx(pickerSceneIdx === idx ? null : idx)}
                          className="text-[11px] font-semibold text-slate-700 dark:text-slate-300 hover:underline flex items-center gap-1"
                        >
                          <FolderOpen className="w-3 h-3" />
                          <span>Library</span>
                        </button>
                      </div>
                    </div>

                    {pickerSceneIdx === idx && (
                      <div className="grid grid-cols-5 gap-2 p-2 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 max-h-28 overflow-y-auto">
                        {libraryImages.length === 0 ? (
                          <span className="col-span-5 text-[11px] text-slate-500 text-center py-1">
                            No images in Media Library yet. Generate in Image Studio or upload one.
                          </span>
                        ) : (
                          libraryImages.map((img) => (
                            <button
                              key={img.url}
                              type="button"
                              onClick={() => {
                                setScenes((prev) =>
                                  prev.map((s, i) => (i === idx ? { ...s, imageUrl: img.url } : s))
                                );
                                setPickerSceneIdx(null);
                              }}
                              className="aspect-square rounded overflow-hidden border border-slate-200 dark:border-slate-700 hover:border-purple-500"
                            >
                              <img src={img.url} alt={img.filename} className="w-full h-full object-cover" />
                            </button>
                          ))
                        )}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </div>

            {/* Audio & Optional Local Narration */}
            <div className="p-3.5 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 space-y-2.5 text-xs">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-400 mb-1">
                    Background Audio Track
                  </label>
                  <select
                    value={musicMode}
                    onChange={(e) => setMusicMode(e.target.value as any)}
                    className="w-full px-2.5 py-2 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-slate-900 dark:text-white"
                  >
                    <option value="ambient">Synthesized Ambient Pad (Built-in)</option>
                    <option value="custom">Custom Uploaded MP3 / WAV / M4A</option>
                    <option value="none">Silent AAC Track</option>
                  </select>
                </div>

                {musicMode === 'custom' && (
                  <div className="space-y-1">
                    <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-400">
                      Audio File ({customMusicUrl ? 'Ready' : 'Upload or select'})
                    </label>
                    <div className="flex items-center gap-2">
                      <label className="px-3 py-2 rounded-lg bg-purple-600 text-white font-semibold cursor-pointer flex items-center gap-1 shrink-0">
                        <Upload className="w-3 h-3" />
                        <span>Upload Audio</span>
                        <input
                          type="file"
                          accept="audio/mpeg,audio/mp3,audio/wav,audio/mp4,audio/x-m4a,.mp3,.wav,.m4a"
                          onChange={handleCustomAudioUpload}
                          className="hidden"
                        />
                      </label>
                      {libraryAudio.length > 0 && (
                        <select
                          value={customMusicUrl}
                          onChange={(e) => setCustomMusicUrl(e.target.value)}
                          className="flex-1 min-w-0 px-2 py-2 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-[11px]"
                        >
                          <option value="">Pick uploaded audio...</option>
                          {libraryAudio.map((a) => (
                            <option key={a.url} value={a.url}>
                              {a.filename}
                            </option>
                          ))}
                        </select>
                      )}
                    </div>
                  </div>
                )}
              </div>

              <div>
                <div className="flex items-center justify-between mb-1">
                  <label className="text-[11px] font-semibold text-slate-600 dark:text-slate-400">
                    Optional Spoken Narration
                  </label>
                  <span className="text-[10px] text-slate-500">
                    {ttsAvailable
                      ? 'Local eSpeak TTS detected'
                      : 'Voice TTS binary not installed (renders music/captions only)'}
                  </span>
                </div>
                <input
                  type="text"
                  value={voiceoverText}
                  onChange={(e) => setVoiceoverText(e.target.value)}
                  disabled={!ttsAvailable}
                  placeholder={
                    ttsAvailable
                      ? 'Optional spoken voiceover text for eSpeak synthesis...'
                      : 'Install eSpeak-NG on Windows 11 to enable offline voiceover synthesis'
                  }
                  className="w-full px-3 py-1.5 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-xs text-slate-900 dark:text-white disabled:opacity-60"
                />
              </div>
            </div>

            <div className="flex flex-wrap gap-2.5 pt-1">
              <button
                type="button"
                onClick={handleRenderShortVideo}
                disabled={videoJobStatus === 'queued' || videoJobStatus === 'processing'}
                className="px-5 py-2.5 rounded-xl bg-gradient-to-r from-pink-600 to-purple-600 hover:from-pink-500 hover:to-purple-500 text-white text-xs font-bold flex items-center gap-1.5 disabled:opacity-50"
              >
                {videoJobStatus === 'queued' || videoJobStatus === 'processing' ? (
                  <>
                    <RefreshCw className="w-4 h-4 animate-spin" />
                    <span>Rendering MP4 ({jobProgress}%)...</span>
                  </>
                ) : (
                  <>
                    <Sparkles className="w-4 h-4" />
                    <span>Render Short Video (MP4)</span>
                  </>
                )}
              </button>

              <label className="px-4 py-2.5 rounded-xl bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-800 dark:text-slate-200 text-xs font-semibold cursor-pointer flex items-center gap-1.5">
                <Upload className="w-4 h-4" />
                <span>Upload Existing MP4</span>
                <input
                  type="file"
                  onChange={handleVideoUpload}
                  accept="video/mp4,video/quicktime,video/webm"
                  className="hidden"
                />
              </label>
            </div>

            {(videoJobStatus === 'queued' || videoJobStatus === 'processing') && (
              <div className="p-3.5 rounded-xl bg-purple-50 dark:bg-purple-500/10 border border-purple-200 dark:border-purple-500/20 space-y-2">
                <div className="flex items-center justify-between text-[11px] text-purple-800 dark:text-purple-200">
                  <span className="font-semibold">{jobStage || 'Rendering MP4 via FFmpeg...'}</span>
                  <span className="font-mono">{jobProgress}%</span>
                </div>
                <div className="w-full h-1.5 rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden">
                  <div
                    className="h-full bg-gradient-to-r from-pink-500 to-purple-500 transition-all duration-300"
                    style={{ width: `${Math.max(5, Math.min(100, jobProgress))}%` }}
                  />
                </div>
                {activeJobId && (
                  <div className="text-[10px] font-mono text-purple-700 dark:text-purple-300/80 break-all">
                    Job: {activeJobId}
                  </div>
                )}
              </div>
            )}

            {videoError && (
              <div className="p-4 rounded-xl bg-amber-50 dark:bg-amber-500/10 border border-amber-200 dark:border-amber-500/30 text-xs space-y-1.5">
                <p className="font-bold text-amber-800 dark:text-amber-300 flex items-center gap-1.5">
                  <AlertTriangle className="w-4 h-4 shrink-0" />
                  <span>
                    Short Video Maker Notice {videoError.errorCode ? `(${videoError.errorCode})` : ''}
                  </span>
                </p>
                <p className="text-slate-700 dark:text-slate-200 leading-relaxed">{videoError.error}</p>
                {videoError.suggestion && (
                  <p className="text-purple-700 dark:text-purple-300 font-medium">
                    {videoError.suggestion}
                  </p>
                )}
              </div>
            )}
          </div>

          {/* Right 5 Cols: Video Preview */}
          <div className="lg:col-span-5 flex flex-col items-center justify-center rounded-2xl bg-slate-100 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 p-4 min-h-[360px]">
            {activeVideoUrl ? (
              <div className="w-full space-y-3">
                <video
                  src={activeVideoUrl}
                  controls
                  className="w-full max-h-[400px] rounded-xl bg-black mx-auto"
                />
                {videoMeta?.durationSeconds && (
                  <div className="flex flex-wrap gap-2 text-[11px] text-slate-600 dark:text-slate-400 justify-center">
                    <span>{videoMeta.dimensions}</span>
                    <span>•</span>
                    <span>{videoMeta.durationSeconds}s</span>
                    <span>•</span>
                    <span>{videoMeta.sceneCount} scenes</span>
                    {videoMeta.audioMode && (
                      <>
                        <span>•</span>
                        <span>Audio: {videoMeta.audioMode}</span>
                      </>
                    )}
                  </div>
                )}
                <div className="flex flex-wrap gap-2 justify-between">
                  <button
                    type="button"
                    onClick={handleSendToComposer}
                    className="px-3.5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold flex items-center gap-1.5"
                  >
                    <PenSquare className="w-3.5 h-3.5" />
                    <span>Use in Post Composer</span>
                  </button>
                  <a
                    href={activeVideoUrl}
                    download="autosocial-short-video.mp4"
                    className="px-3.5 py-2 rounded-xl bg-purple-600 hover:bg-purple-500 text-white text-xs font-semibold flex items-center gap-1.5"
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>Download MP4</span>
                  </a>
                </div>
              </div>
            ) : (
              <div className="text-center text-slate-500 dark:text-slate-400 space-y-2 max-w-xs">
                <Film className="w-10 h-10 mx-auto text-slate-400" />
                <p className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                  Rendered MP4 Reel Preview
                </p>
                <p className="text-[11px]">
                  Configure scenes on the left and click <strong>Render Short Video (MP4)</strong> to compile an H.264 Instagram Reel via local FFmpeg.
                </p>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Reel Script & Storyboard Builder (Ollama Local Text) */}
      <div className="p-6 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-xs space-y-4">
        <div className="flex items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-bold text-slate-900 dark:text-white">
              Ollama Reel Storyboard, Hooks & Script Planner
            </h3>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              Generate a scene-by-scene Reel plan with local Ollama, then load those scenes directly into the Short Video Maker timeline above.
            </p>
          </div>
        </div>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            runGeneratePlan();
          }}
          className="space-y-4"
        >
          <input
            type="text"
            value={topic}
            onChange={(e) => setTopic(e.target.value)}
            placeholder="e.g. 5 productivity tools every computer science student should know..."
            className="w-full px-4 py-3 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-slate-900 dark:text-white placeholder-slate-400 text-sm"
          />

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <select
              value={duration}
              onChange={(e) => setDuration(e.target.value)}
              className="px-3 py-2.5 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-xs text-slate-900 dark:text-white"
            >
              <option value="15s">15 Seconds (Rapid Viral Hook)</option>
              <option value="30s">30 Seconds (Optimal Engagement)</option>
              <option value="60s">60 Seconds (Deep Dive Value)</option>
              <option value="90s">90 Seconds (Tutorial)</option>
            </select>

            <input
              type="text"
              value={tone}
              onChange={(e) => setTone(e.target.value)}
              className="px-3 py-2.5 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-xs text-slate-900 dark:text-white"
            />
          </div>

          <button
            type="submit"
            disabled={isGeneratingPlan || !topic.trim()}
            className="px-6 py-3 rounded-xl bg-gradient-to-r from-purple-600 via-pink-600 to-indigo-600 text-white font-semibold text-xs sm:text-sm flex items-center gap-2 disabled:opacity-50"
          >
            <RefreshCw className={`w-4 h-4 ${isGeneratingPlan ? 'animate-spin' : ''}`} />
            <span>
              {isGeneratingPlan ? 'Generating Reel Plan...' : 'Generate Reel Storyboard with Ollama'}
            </span>
          </button>
        </form>

        {planError && (
          <div className="p-3 rounded-xl bg-rose-50 dark:bg-rose-500/10 border border-rose-200 dark:border-rose-500/30 text-rose-800 dark:text-rose-300 text-xs">
            {planError}
          </div>
        )}
      </div>

      {/* Reel Plan Workspace */}
      {reelPlan && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          <div className="lg:col-span-8 space-y-5">
            <div className="p-5 rounded-2xl bg-purple-50 dark:bg-purple-950/30 border border-purple-200 dark:border-purple-500/30 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-bold text-purple-700 dark:text-purple-400 uppercase tracking-wider flex items-center gap-1.5">
                  <TrendingUp className="w-4 h-4" /> 0-3s Retention Hook
                </span>
                <button
                  type="button"
                  onClick={handleLoadPlanIntoScenes}
                  className="px-3 py-1 rounded-lg bg-purple-600 hover:bg-purple-500 text-white text-[11px] font-semibold flex items-center gap-1"
                >
                  <Wand2 className="w-3 h-3" />
                  <span>Load Storyboard into Video Maker</span>
                </button>
              </div>
              <p className="text-sm font-bold text-slate-900 dark:text-white bg-white dark:bg-slate-950/70 p-3 rounded-xl border border-purple-200 dark:border-slate-800">
                "{reelPlan.openingHook}"
              </p>
            </div>

            <div className="p-5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-3">
              <h3 className="font-bold text-slate-900 dark:text-white text-sm">
                Scene-by-Scene Storyboard
              </h3>
              {Array.isArray(reelPlan.storyboard) &&
                reelPlan.storyboard.map((scene: any, idx: number) => (
                  <div
                    key={idx}
                    className="p-4 rounded-xl bg-slate-50 dark:bg-slate-950/70 border border-slate-200 dark:border-slate-800 space-y-1.5 text-xs"
                  >
                    <div className="flex items-center justify-between font-bold text-purple-700 dark:text-purple-400">
                      <span>
                        Scene {idx + 1} • {scene.duration || '4s'}
                      </span>
                    </div>
                    <p className="text-slate-700 dark:text-slate-300">
                      <strong>Visual:</strong> {scene.visualPrompt || scene.visualDescription}
                    </p>
                    <p className="text-slate-700 dark:text-slate-300">
                      <strong>Voiceover:</strong> "{scene.voiceover}"
                    </p>
                    {scene.onScreenText && (
                      <p className="text-indigo-700 dark:text-indigo-400 text-[11px]">
                        Subtitle: {scene.onScreenText}
                      </p>
                    )}
                  </div>
                ))}
            </div>
          </div>

          <div className="lg:col-span-4 space-y-4">
            <div className="p-5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-3">
              <span className="text-xs font-bold uppercase text-purple-700 dark:text-purple-400 flex items-center gap-1.5">
                <Music className="w-4 h-4" /> Audio & Narration
              </span>
              <p className="text-xs text-slate-600 dark:text-slate-300">{reelPlan.bgMusic}</p>
              <button
                type="button"
                onClick={() => {
                  navigator.clipboard.writeText(reelPlan.audioVoiceover || reelPlan.openingHook);
                  setCopiedScript(true);
                  setTimeout(() => setCopiedScript(false), 2000);
                }}
                className="w-full py-2 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-800 dark:text-slate-200 text-xs font-semibold flex items-center justify-center gap-1.5"
              >
                {copiedScript ? (
                  <Check className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                ) : (
                  <Copy className="w-3.5 h-3.5" />
                )}
                <span>{copiedScript ? 'Copied Narration' : 'Copy Full Voiceover'}</span>
              </button>

              <button
                type="button"
                onClick={handleSaveToDrafts}
                className="w-full py-2.5 rounded-xl bg-purple-600 hover:bg-purple-500 text-white text-xs font-semibold flex items-center justify-center gap-1.5"
              >
                <FolderPlus className="w-4 h-4" />
                <span>{savedSuccess ? 'Saved to Drafts!' : 'Save Reel to Drafts'}</span>
              </button>

              <button
                type="button"
                onClick={handleSendToComposer}
                className="w-full py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold flex items-center justify-center gap-1.5"
              >
                <PenSquare className="w-4 h-4" />
                <span>Send Reel to Post Composer</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
