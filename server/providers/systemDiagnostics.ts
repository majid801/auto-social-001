import os from 'os';
import fs from 'fs';
import path from 'path';
import { execFile } from 'child_process';
import { promisify } from 'util';

const execFileAsync = promisify(execFile);

export interface BinaryCheckResult {
  available: boolean;
  path?: string;
  version?: string;
}

export interface SystemDiagnostics {
  platform: string;
  arch: string;
  cpuModel: string;
  cpuCores: number;
  ramTotalGb: number;
  ramFreeGb: number;
  diskFreeGb: number | null;
  nodeVersion: string;
  python: BinaryCheckResult;
  ffmpeg: BinaryCheckResult;
  ffprobe: BinaryCheckResult;
  ttsBinary: BinaryCheckResult;
  windowsRecommendedProfile: '8gb_cpu_lightweight' | '16gb_cpu_standard' | 'low_ram';
  checkedAt: string;
}

async function checkBinary(
  candidates: string[],
  versionArgs: string[] = ['--version']
): Promise<BinaryCheckResult> {
  for (const bin of candidates) {
    try {
      const { stdout, stderr } = await execFileAsync(bin, versionArgs, { timeout: 2500 });
      const raw = (stdout || stderr || '').trim();
      const firstLine = raw.split(/\r?\n/)[0]?.slice(0, 120) || 'installed';
      return { available: true, path: bin, version: firstLine };
    } catch {
      // try next candidate
    }
  }
  return { available: false };
}

export function getFreeDiskGb(targetDir: string): number | null {
  try {
    const resolved = fs.existsSync(targetDir) ? targetDir : path.dirname(targetDir);
    if (typeof (fs as any).statfsSync === 'function') {
      const stat = (fs as any).statfsSync(resolved);
      const bytesFree = Number(stat.bavail) * Number(stat.bsize);
      if (Number.isFinite(bytesFree)) {
        return Number((bytesFree / (1024 ** 3)).toFixed(2));
      }
    }
  } catch {
    // ignore statfs unsupported
  }
  return null;
}

export async function collectSystemDiagnostics(workDir: string = process.cwd()): Promise<SystemDiagnostics> {
  const ramTotalGb = Number((os.totalmem() / 1024 ** 3).toFixed(2));
  const ramFreeGb = Number((os.freemem() / 1024 ** 3).toFixed(2));
  const cpus = os.cpus();

  const [python, ffmpeg, ffprobe, ttsBinary] = await Promise.all([
    checkBinary(['python3', 'python'], ['--version']),
    checkBinary(['ffmpeg'], ['-version']),
    checkBinary(['ffprobe'], ['-version']),
    checkBinary(['espeak-ng', 'espeak'], ['--version']),
  ]);

  const windowsRecommendedProfile: SystemDiagnostics['windowsRecommendedProfile'] =
    ramTotalGb >= 14
      ? '16gb_cpu_standard'
      : ramTotalGb >= 7
      ? '8gb_cpu_lightweight'
      : 'low_ram';

  return {
    platform: `${os.platform()} ${os.release()}`,
    arch: os.arch(),
    cpuModel: cpus[0]?.model || 'CPU',
    cpuCores: cpus.length || 1,
    ramTotalGb,
    ramFreeGb,
    diskFreeGb: getFreeDiskGb(workDir),
    nodeVersion: process.version,
    python,
    ffmpeg,
    ffprobe,
    ttsBinary,
    windowsRecommendedProfile,
    checkedAt: new Date().toISOString(),
  };
}
