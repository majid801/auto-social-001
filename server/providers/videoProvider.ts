import fs from 'fs';
import os from 'os';
import path from 'path';
import { execFile } from 'child_process';
import { promisify } from 'util';
import { collectSystemDiagnostics } from './systemDiagnostics';
import { validateMediaMagicBytes } from '../authMediaSecurity';

const execFileAsync = promisify(execFile);

export type VideoMotionType = 'zoom_in' | 'zoom_out' | 'pan_left' | 'pan_right' | 'static';
export type VideoTransitionType = 'fade' | 'slideleft' | 'wipeup' | 'none';
export type CaptionStyleType = 'bottom_pill' | 'centered_bold' | 'minimal' | 'none';
export type MusicModeType = 'none' | 'ambient' | 'custom';

export interface ShortVideoSceneInput {
  headline?: string;
  subtitleText: string;
  imagePath?: string; // validated local filesystem path on disk
  durationSeconds?: number;
  motion?: VideoMotionType;
  bgColor?: string;
}

export interface ShortVideoRenderOptions {
  prompt: string;
  scenes?: ShortVideoSceneInput[];
  aspectRatio: '9:16' | '1:1' | '16:9';
  resolution: '480p' | '720p' | '1080p';
  transition?: VideoTransitionType;
  captionStyle?: CaptionStyleType;
  musicMode?: MusicModeType;
  customMusicPath?: string;
  voiceoverText?: string;
  outputDir: string;
  baseFilename: string;
  onProgress?: (progress: number, stage: string) => void;
}

export interface VideoEngineStatus {
  available: boolean;
  engine: 'short-video-maker-ffmpeg';
  ffmpegVersion?: string;
  ffprobeAvailable: boolean;
  ttsAvailable: boolean;
  ttsEngine?: string;
  fontPath?: string;
  notes: string;
  referenceRepo: string;
  checkedAt: string;
}

const FONT_CANDIDATES = [
  '/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf',
  '/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf',
  '/usr/share/fonts/truetype/liberation/LiberationSans-Bold.ttf',
  '/usr/share/fonts/truetype/noto/NotoSans-Bold.ttf',
  'C:/Windows/Fonts/arialbd.ttf',
  'C:/Windows/Fonts/segoeui.ttf',
  '/System/Library/Fonts/Helvetica.ttc',
];

const SCENE_PALETTES = [
  { bg: '0x1E1B4B', accent: '0x9333EA' },
  { bg: '0x0F172A', accent: '0xEC4899' },
  { bg: '0x172554', accent: '0x0EA5E9' },
  { bg: '0x3B0764', accent: '0xF43F5E' },
  { bg: '0x064E3B', accent: '0x10B981' },
];

export function discoverSystemFontPath(): string | undefined {
  for (const candidate of FONT_CANDIDATES) {
    try {
      if (fs.existsSync(candidate)) return candidate;
    } catch {
      // ignore
    }
  }
  return undefined;
}

export async function getVideoEngineStatus(): Promise<VideoEngineStatus> {
  const diag = await collectSystemDiagnostics();
  const fontPath = discoverSystemFontPath();
  return {
    available: diag.ffmpeg.available,
    engine: 'short-video-maker-ffmpeg',
    ffmpegVersion: diag.ffmpeg.version,
    ffprobeAvailable: diag.ffprobe.available,
    ttsAvailable: diag.ttsBinary.available,
    ttsEngine: diag.ttsBinary.path,
    fontPath,
    notes: diag.ffmpeg.available
      ? 'FFmpeg scene & motion renderer ready (images, Ken Burns motion, burned-in captions, transitions & audio mixing).'
      : 'FFmpeg binary not found in PATH. Install FFmpeg to render MP4 videos locally.',
    referenceRepo: 'https://github.com/gyoridavid/short-video-maker',
    checkedAt: new Date().toISOString(),
  };
}

export function resolveShortVideoDimensions(
  aspectRatio: '9:16' | '1:1' | '16:9',
  resolution: '480p' | '720p' | '1080p'
): { width: number; height: number } {
  if (resolution === '1080p') {
    if (aspectRatio === '9:16') return { width: 1080, height: 1920 };
    if (aspectRatio === '1:1') return { width: 1080, height: 1080 };
    return { width: 1920, height: 1080 };
  }
  if (resolution === '720p') {
    if (aspectRatio === '9:16') return { width: 720, height: 1280 };
    if (aspectRatio === '1:1') return { width: 720, height: 720 };
    return { width: 1280, height: 720 };
  }
  // 480p (fastest CPU rendering)
  if (aspectRatio === '9:16') return { width: 480, height: 854 };
  if (aspectRatio === '1:1') return { width: 480, height: 480 };
  return { width: 854, height: 480 };
}

function wrapText(text: string, maxChars: number): string {
  const cleaned = (text || '').replace(/\s+/g, ' ').trim();
  if (!cleaned) return '';
  const words = cleaned.split(' ');
  const lines: string[] = [];
  let current = '';
  for (const w of words) {
    if (current.length + w.length + 1 > maxChars && current.length > 0) {
      lines.push(current);
      current = w;
    } else {
      current = current ? `${current} ${w}` : w;
    }
  }
  if (current) lines.push(current);
  return lines.slice(0, 5).join('\n');
}

export function splitPromptIntoScenes(
  prompt: string,
  totalDurationSec: number = 12
): ShortVideoSceneInput[] {
  const sentences = prompt
    .split(/(?<=[.!?])\s+|\n+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 2);

  const chunks =
    sentences.length >= 2
      ? sentences.slice(0, 6)
      : (() => {
          const words = prompt.trim().split(/\s+/);
          if (words.length <= 8) {
            return [prompt.trim(), 'Key takeaway & visual showcase', 'Follow for more updates'];
          }
          const mid = Math.ceil(words.length / 3);
          return [
            words.slice(0, mid).join(' '),
            words.slice(mid, mid * 2).join(' '),
            words.slice(mid * 2).join(' '),
          ].filter(Boolean);
        })();

  const perScene = Math.max(2.5, Math.min(6, Number((totalDurationSec / chunks.length).toFixed(1))));
  const motions: VideoMotionType[] = ['zoom_in', 'pan_left', 'zoom_out', 'pan_right'];

  return chunks.map((chunk, idx) => ({
    headline: idx === 0 ? 'REEL INTRO' : idx === chunks.length - 1 ? 'TAKEAWAY' : `SCENE ${idx + 1}`,
    subtitleText: chunk,
    durationSeconds: perScene,
    motion: motions[idx % motions.length],
  }));
}

function toFfmpegPath(filePath: string): string {
  return filePath.replace(/\\/g, '/').replace(/:/g, '\\:');
}

async function runFfmpeg(args: string[], timeoutMs: number = 180000): Promise<void> {
  try {
    await execFileAsync('ffmpeg', args, { timeout: timeoutMs, maxBuffer: 10 * 1024 * 1024 });
  } catch (err: any) {
    const stderr = String(err?.stderr || err?.message || 'FFmpeg error');
    const tail = stderr.split(/\r?\n/).slice(-8).join(' | ');
    throw new Error(`FFmpeg processing failed: ${tail}`);
  }
}

export async function renderShortVideoWithFfmpeg(
  options: ShortVideoRenderOptions
): Promise<{
  fileName: string;
  filePath: string;
  sizeBytes: number;
  durationSeconds: number;
  width: number;
  height: number;
  sceneCount: number;
  audioMode: string;
}> {
  const status = await getVideoEngineStatus();
  if (!status.available) {
    throw new Error('FFmpeg binary is not available on this host. Install FFmpeg to render MP4 reels.');
  }

  const fps = 24;
  const { width, height } = resolveShortVideoDimensions(options.aspectRatio, options.resolution);
  const scenes =
    options.scenes && options.scenes.length > 0
      ? options.scenes.slice(0, 8)
      : splitPromptIntoScenes(options.prompt, 10);

  const transition: VideoTransitionType =
    scenes.length > 1 ? options.transition || 'fade' : 'none';
  const transitionDur = transition === 'none' ? 0 : 0.4;
  const captionStyle: CaptionStyleType = options.captionStyle || 'bottom_pill';
  const fontPath = status.fontPath;
  const fontParam = fontPath ? `fontfile='${toFfmpegPath(fontPath)}':` : `font='Sans':`;

  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'autosocial-svm-'));
  const clipPaths: string[] = [];
  const clipDurations: number[] = [];

  try {
    options.onProgress?.(10, `Preparing ${scenes.length} Short Video Maker scene(s)...`);

    for (let i = 0; i < scenes.length; i++) {
      const scene = scenes[i];
      const dur = Math.min(Math.max(Number(scene.durationSeconds) || 3.5, 2), 10);
      const frames = Math.max(24, Math.round(dur * fps));
      const motion: VideoMotionType = scene.motion || 'zoom_in';
      const palette = SCENE_PALETTES[i % SCENE_PALETTES.length];
      const bgHex = scene.bgColor || palette.bg;

      const clipOut = path.join(tempDir, `scene-${i}.mp4`);
      const subtitleFile = path.join(tempDir, `sub-${i}.txt`);
      const headlineFile = path.join(tempDir, `head-${i}.txt`);

      const subWrapped = wrapText(scene.subtitleText || options.prompt, width < 600 ? 24 : 30);
      const headWrapped = wrapText(scene.headline || '', 22);
      fs.writeFileSync(subtitleFile, subWrapped || ' ', 'utf-8');
      fs.writeFileSync(headlineFile, headWrapped || ' ', 'utf-8');

      const fontSizeMain = Math.max(22, Math.round(width * 0.052));
      const fontSizeHead = Math.max(16, Math.round(width * 0.035));

      let zoomExpr = `z='min(1.0+0.15*on/${frames},1.18)':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)'`;
      if (motion === 'zoom_out') {
        zoomExpr = `z='max(1.18-0.15*on/${frames},1.0)':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)'`;
      } else if (motion === 'pan_left') {
        zoomExpr = `z='1.12':x='(iw-iw/zoom)*(1-on/${frames})':y='ih/2-(ih/zoom/2)'`;
      } else if (motion === 'pan_right') {
        zoomExpr = `z='1.12':x='(iw-iw/zoom)*(on/${frames})':y='ih/2-(ih/zoom/2)'`;
      } else if (motion === 'static') {
        zoomExpr = `z='1.0':x='0':y='0'`;
      }

      const textFilters: string[] = [];
      if (headWrapped && captionStyle !== 'none') {
        textFilters.push(
          `drawtext=${fontParam}textfile='${toFfmpegPath(headlineFile)}':fontcolor=0xE9D5FF:fontsize=${fontSizeHead}:x=(w-text_w)/2:y=${Math.round(height * 0.14)}:box=1:boxcolor=${palette.accent}@0.85:boxborderw=12`
        );
      }
      if (subWrapped && captionStyle !== 'none') {
        const yExpr =
          captionStyle === 'centered_bold'
            ? '(h-text_h)/2'
            : String(Math.round(height * 0.72));
        const boxPart =
          captionStyle === 'minimal'
            ? 'shadowcolor=black@0.85:shadowx=2:shadowy=2'
            : `box=1:boxcolor=black@0.68:boxborderw=18`;
        textFilters.push(
          `drawtext=${fontParam}textfile='${toFfmpegPath(subtitleFile)}':fontcolor=white:fontsize=${fontSizeMain}:line_spacing=8:x=(w-text_w)/2:y=${yExpr}:${boxPart}`
        );
      }

      const hasValidImage = Boolean(scene.imagePath && fs.existsSync(scene.imagePath));

      if (hasValidImage && scene.imagePath) {
        const vfChain = [
          `scale=${width * 2}:${height * 2}:force_original_aspect_ratio=increase`,
          `crop=${width * 2}:${height * 2}`,
          `setsar=1`,
          `zoompan=${zoomExpr}:d=${frames}:s=${width}x${height}:fps=${fps}`,
          ...textFilters,
          `format=yuv420p`,
        ].join(',');

        await runFfmpeg([
          '-y',
          '-loop',
          '1',
          '-i',
          scene.imagePath,
          '-t',
          String(dur),
          '-vf',
          vfChain,
          '-r',
          String(fps),
          '-c:v',
          'libx264',
          '-preset',
          'veryfast',
          '-pix_fmt',
          'yuv420p',
          clipOut,
        ]);
      } else {
        // Typographic scene plate (explicitly non-diffusion FFmpeg composition)
        const accentStripY = Math.round(height * 0.08);
        const cardY = Math.round(height * 0.25);
        const cardH = Math.round(height * 0.42);
        const vfChain = [
          `drawbox=x=0:y=0:w=${width}:h=${accentStripY}:color=${palette.accent}@0.9:t=fill`,
          `drawbox=x=${Math.round(width * 0.07)}:y=${cardY}:w=${Math.round(width * 0.86)}:h=${cardH}:color=white@0.06:t=fill`,
          ...textFilters,
          `format=yuv420p`,
        ].join(',');

        await runFfmpeg([
          '-y',
          '-f',
          'lavfi',
          '-i',
          `color=c=${bgHex}:s=${width}x${height}:r=${fps}:d=${dur}`,
          '-vf',
          vfChain,
          '-c:v',
          'libx264',
          '-preset',
          'veryfast',
          '-pix_fmt',
          'yuv420p',
          clipOut,
        ]);
      }

      clipPaths.push(clipOut);
      clipDurations.push(dur);

      const pct = 15 + Math.round(((i + 1) / scenes.length) * 45);
      options.onProgress?.(pct, `Rendered scene ${i + 1}/${scenes.length} (${width}x${height})...`);
    }

    // Join clips cleanly
    options.onProgress?.(68, 'Joining scenes & applying transitions...');
    const joinedVideoPath = path.join(tempDir, 'joined.mp4');
    let totalDuration = clipDurations.reduce((a, b) => a + b, 0);

    if (clipPaths.length === 1) {
      fs.copyFileSync(clipPaths[0], joinedVideoPath);
    } else if (transition !== 'none') {
      try {
        const inputs: string[] = [];
        clipPaths.forEach((p) => inputs.push('-i', p));

        const filterParts: string[] = [];
        let lastLabel = '[0:v]';
        let offset = clipDurations[0] - transitionDur;

        for (let i = 1; i < clipPaths.length; i++) {
          const outLabel = i === clipPaths.length - 1 ? '[vout]' : `[v${i}]`;
          const xfadeName = transition === 'slideleft' ? 'slideleft' : transition === 'wipeup' ? 'wipeup' : 'fade';
          filterParts.push(
            `${lastLabel}[${i}:v]xfade=transition=${xfadeName}:duration=${transitionDur}:offset=${Math.max(0.2, Number(offset.toFixed(2)))}${outLabel}`
          );
          lastLabel = outLabel;
          offset += clipDurations[i] - transitionDur;
        }
        totalDuration = Math.max(2, totalDuration - transitionDur * (clipPaths.length - 1));

        await runFfmpeg([
          '-y',
          ...inputs,
          '-filter_complex',
          filterParts.join(';'),
          '-map',
          '[vout]',
          '-c:v',
          'libx264',
          '-preset',
          'veryfast',
          '-pix_fmt',
          'yuv420p',
          joinedVideoPath,
        ]);
      } catch {
        // Safe concat fallback if xfade hits version/fps mismatch
        totalDuration = clipDurations.reduce((a, b) => a + b, 0);
        const concatTxt = path.join(tempDir, 'concat.txt');
        fs.writeFileSync(
          concatTxt,
          clipPaths.map((p) => `file '${p.replace(/'/g, "'\\''")}'`).join('\n'),
          'utf-8'
        );
        await runFfmpeg([
          '-y',
          '-f',
          'concat',
          '-safe',
          '0',
          '-i',
          concatTxt,
          '-c:v',
          'libx264',
          '-preset',
          'veryfast',
          '-pix_fmt',
          'yuv420p',
          joinedVideoPath,
        ]);
      }
    } else {
      const concatTxt = path.join(tempDir, 'concat.txt');
      fs.writeFileSync(
        concatTxt,
        clipPaths.map((p) => `file '${p.replace(/'/g, "'\\''")}'`).join('\n'),
        'utf-8'
      );
      await runFfmpeg([
        '-y',
        '-f',
        'concat',
        '-safe',
        '0',
        '-i',
        concatTxt,
        '-c:v',
        'libx264',
        '-preset',
        'veryfast',
        '-pix_fmt',
        'yuv420p',
        joinedVideoPath,
      ]);
    }

    // Audio track creation (custom BGM / ambient bed / local espeak TTS / silent AAC)
    options.onProgress?.(82, 'Synthesizing & mixing audio track...');
    const finalFileName = `${options.baseFilename}.mp4`;
    const finalFilePath = path.join(options.outputDir, finalFileName);
    let audioMode = 'silent_aac';

    let ttsWavPath: string | null = null;
    if (options.voiceoverText?.trim() && status.ttsAvailable && status.ttsEngine) {
      try {
        const candidateWav = path.join(tempDir, 'narration.wav');
        await execFileAsync(status.ttsEngine, [
          '-w',
          candidateWav,
          '-s',
          '155',
          options.voiceoverText.trim().slice(0, 600),
        ], { timeout: 25000 });
        if (fs.existsSync(candidateWav) && fs.statSync(candidateWav).size > 200) {
          ttsWavPath = candidateWav;
        }
      } catch {
        ttsWavPath = null;
      }
    }

    const fadeOutStart = Math.max(0.5, Number((totalDuration - 0.7).toFixed(2)));
    const musicMode = options.musicMode || 'ambient';

    if (musicMode === 'custom' && options.customMusicPath && fs.existsSync(options.customMusicPath)) {
      if (ttsWavPath) {
        await runFfmpeg([
          '-y',
          '-i',
          joinedVideoPath,
          '-stream_loop',
          '-1',
          '-i',
          options.customMusicPath,
          '-i',
          ttsWavPath,
          '-filter_complex',
          `[1:a]volume=0.28,afade=t=in:d=0.4,afade=t=out:st=${fadeOutStart}:d=0.6[bgm];[2:a]volume=1.0[tts];[bgm][tts]amix=inputs=2:duration=first:dropout_transition=2[aout]`,
          '-map',
          '0:v',
          '-map',
          '[aout]',
          '-t',
          String(totalDuration),
          '-c:v',
          'copy',
          '-c:a',
          'aac',
          '-b:a',
          '128k',
          '-movflags',
          '+faststart',
          finalFilePath,
        ]);
        audioMode = 'custom_bgm_plus_tts';
      } else {
        await runFfmpeg([
          '-y',
          '-i',
          joinedVideoPath,
          '-stream_loop',
          '-1',
          '-i',
          options.customMusicPath,
          '-filter_complex',
          `[1:a]volume=0.55,afade=t=in:d=0.4,afade=t=out:st=${fadeOutStart}:d=0.6[aout]`,
          '-map',
          '0:v',
          '-map',
          '[aout]',
          '-t',
          String(totalDuration),
          '-c:v',
          'copy',
          '-c:a',
          'aac',
          '-b:a',
          '128k',
          '-movflags',
          '+faststart',
          finalFilePath,
        ]);
        audioMode = 'custom_bgm';
      }
    } else if (musicMode === 'ambient') {
      // Soft ambient warm chord pad generated cleanly via FFmpeg aevalsrc
      const ambientInput = `aevalsrc=0.14*sin(2*PI*220*t)+0.10*sin(2*PI*277.18*t)+0.10*sin(2*PI*329.63*t):s=44100:d=${totalDuration.toFixed(2)}`;
      if (ttsWavPath) {
        await runFfmpeg([
          '-y',
          '-i',
          joinedVideoPath,
          '-f',
          'lavfi',
          '-i',
          ambientInput,
          '-i',
          ttsWavPath,
          '-filter_complex',
          `[1:a]lowpass=f=850,volume=0.35,afade=t=in:d=0.5,afade=t=out:st=${fadeOutStart}:d=0.6[bgm];[2:a]volume=1.0[tts];[bgm][tts]amix=inputs=2:duration=first:dropout_transition=2[aout]`,
          '-map',
          '0:v',
          '-map',
          '[aout]',
          '-t',
          String(totalDuration),
          '-c:v',
          'copy',
          '-c:a',
          'aac',
          '-b:a',
          '128k',
          '-movflags',
          '+faststart',
          finalFilePath,
        ]);
        audioMode = 'ambient_plus_tts';
      } else {
        await runFfmpeg([
          '-y',
          '-i',
          joinedVideoPath,
          '-f',
          'lavfi',
          '-i',
          ambientInput,
          '-filter_complex',
          `[1:a]lowpass=f=850,volume=0.45,afade=t=in:d=0.5,afade=t=out:st=${fadeOutStart}:d=0.6[aout]`,
          '-map',
          '0:v',
          '-map',
          '[aout]',
          '-t',
          String(totalDuration),
          '-c:v',
          'copy',
          '-c:a',
          'aac',
          '-b:a',
          '128k',
          '-movflags',
          '+faststart',
          finalFilePath,
        ]);
        audioMode = 'synthesized_ambient';
      }
    } else if (ttsWavPath) {
      await runFfmpeg([
        '-y',
        '-i',
        joinedVideoPath,
        '-i',
        ttsWavPath,
        '-map',
        '0:v',
        '-map',
        '1:a',
        '-t',
        String(totalDuration),
        '-c:v',
        'copy',
        '-c:a',
        'aac',
        '-b:a',
        '128k',
        '-movflags',
        '+faststart',
        finalFilePath,
      ]);
      audioMode = 'local_tts_only';
    } else {
      await runFfmpeg([
        '-y',
        '-i',
        joinedVideoPath,
        '-f',
        'lavfi',
        '-i',
        'anullsrc=channel_layout=stereo:sample_rate=44100',
        '-map',
        '0:v',
        '-map',
        '1:a',
        '-t',
        String(totalDuration),
        '-c:v',
        'copy',
        '-c:a',
        'aac',
        '-b:a',
        '96k',
        '-movflags',
        '+faststart',
        finalFilePath,
      ]);
      audioMode = 'silent_aac';
    }

    const headBuf = Buffer.alloc(16);
    const fd = fs.openSync(finalFilePath, 'r');
    const bytesRead = fs.readSync(fd, headBuf, 0, 16, 0);
    fs.closeSync(fd);
    const check = validateMediaMagicBytes(headBuf.subarray(0, bytesRead), 'video/mp4');
    if (!check.valid) {
      throw new Error(check.error || 'Final MP4 verification failed.');
    }

    const stats = fs.statSync(finalFilePath);
    options.onProgress?.(98, 'Finalizing MP4 reel...');

    return {
      fileName: finalFileName,
      filePath: finalFilePath,
      sizeBytes: stats.size,
      durationSeconds: Number(totalDuration.toFixed(1)),
      width,
      height,
      sceneCount: scenes.length,
      audioMode,
    };
  } finally {
    try {
      fs.rmSync(tempDir, { recursive: true, force: true });
    } catch {
      // ignore temp cleanup failure
    }
  }
}
