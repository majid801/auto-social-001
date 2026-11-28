import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { Request, Response, NextFunction } from 'express';

export interface AuthenticatedUser {
  uid: string;
  email?: string;
}

export interface AuthenticatedRequest extends Request {
  authUser?: AuthenticatedUser;
}

export interface MediaManifestEntry {
  filename: string;
  ownerId: string;
  mediaType: 'image' | 'video' | 'audio';
  source: 'uploaded' | 'ai_generated';
  model?: string;
  sizeBytes?: number;
  createdAt: string;
}

const COOKIE_NAME = 'autosocial_media_session';

// Cache Google X509 certificates for Firebase ID token verification
let cachedCerts: Record<string, string> = {};
let certsExpiresAt = 0;

function getFirebaseProjectId(): string {
  try {
    const cfgPath = path.resolve(process.cwd(), 'firebase-applet-config.json');
    if (fs.existsSync(cfgPath)) {
      const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf-8'));
      if (cfg?.projectId) return String(cfg.projectId);
    }
  } catch {
    // ignore
  }
  return process.env.FIREBASE_PROJECT_ID || 'sublime-ruler-kt3g1';
}

const cachedSessionSecrets = new Map<string, string>();

export function ensureServerSessionSecret(dataDir: string): string {
  const resolvedDir = path.resolve(dataDir);
  const cached = cachedSessionSecrets.get(resolvedDir);
  if (cached && cached.length >= 32) {
    return cached;
  }

  const secretPath = path.join(resolvedDir, '.session-secret');
  try {
    if (fs.existsSync(secretPath)) {
      const existing = fs.readFileSync(secretPath, 'utf-8').trim();
      if (existing.length >= 32) {
        cachedSessionSecrets.set(resolvedDir, existing);
        return existing;
      }
    }
    fs.mkdirSync(resolvedDir, { recursive: true });
    const generated = crypto.randomBytes(32).toString('hex');
    fs.writeFileSync(secretPath, generated, { mode: 0o600 });
    cachedSessionSecrets.set(resolvedDir, generated);
    return generated;
  } catch {
    const ephemeral = crypto.randomBytes(32).toString('hex');
    cachedSessionSecrets.set(resolvedDir, ephemeral);
    return ephemeral;
  }
}

function getSessionSecret(dataDir: string): string {
  return ensureServerSessionSecret(dataDir);
}

async function fetchGooglePublicKeys(): Promise<Record<string, string>> {
  if (Date.now() < certsExpiresAt && Object.keys(cachedCerts).length > 0) {
    return cachedCerts;
  }
  const res = await fetch(
    'https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com'
  );
  if (!res.ok) {
    throw new Error(`Failed to fetch Firebase public keys (HTTP ${res.status})`);
  }
  const cacheControl = res.headers.get('cache-control') || '';
  const maxAgeMatch = cacheControl.match(/max-age=(\d+)/);
  const maxAgeSec = maxAgeMatch ? Number(maxAgeMatch[1]) : 3600;
  const certs = (await res.json()) as Record<string, string>;
  cachedCerts = certs;
  certsExpiresAt = Date.now() + Math.max(60, maxAgeSec) * 1000;
  return certs;
}

function base64UrlDecode(segment: string): Buffer {
  const normalized = segment.replace(/-/g, '+').replace(/_/g, '/');
  const pad = normalized.length % 4 === 0 ? '' : '='.repeat(4 - (normalized.length % 4));
  return Buffer.from(normalized + pad, 'base64');
}

export async function verifyFirebaseIdToken(idToken: string): Promise<AuthenticatedUser> {
  const parts = idToken.split('.');
  if (parts.length !== 3) {
    throw new Error('Malformed JWT');
  }
  const [headerB64, payloadB64, sigB64] = parts;
  const header = JSON.parse(base64UrlDecode(headerB64).toString('utf-8'));
  const payload = JSON.parse(base64UrlDecode(payloadB64).toString('utf-8'));

  if (header.alg !== 'RS256' || !header.kid) {
    throw new Error('Unsupported JWT algorithm or missing kid');
  }

  const nowSec = Math.floor(Date.now() / 1000);
  const projectId = getFirebaseProjectId();
  const expectedIssuer = `https://securetoken.google.com/${projectId}`;

  if (payload.aud !== projectId) {
    throw new Error('Invalid Firebase token audience');
  }
  if (payload.iss !== expectedIssuer) {
    throw new Error('Invalid Firebase token issuer');
  }
  if (!payload.sub || typeof payload.sub !== 'string') {
    throw new Error('Missing Firebase user subject');
  }
  if (typeof payload.exp !== 'number' || payload.exp <= nowSec) {
    throw new Error('Firebase token expired');
  }
  if (typeof payload.iat !== 'number' || payload.iat > nowSec + 300) {
    throw new Error('Firebase token issued in the future');
  }

  const certs = await fetchGooglePublicKeys();
  const certPem = certs[header.kid];
  if (!certPem) {
    // Force refresh once on unknown kid
    certsExpiresAt = 0;
    const refreshed = await fetchGooglePublicKeys();
    if (!refreshed[header.kid]) {
      throw new Error('Unknown Firebase signing key');
    }
    const verifier = crypto.createVerify('RSA-SHA256');
    verifier.update(`${headerB64}.${payloadB64}`);
    const valid = verifier.verify(refreshed[header.kid], base64UrlDecode(sigB64));
    if (!valid) throw new Error('Invalid Firebase token signature');
  } else {
    const verifier = crypto.createVerify('RSA-SHA256');
    verifier.update(`${headerB64}.${payloadB64}`);
    const valid = verifier.verify(certPem, base64UrlDecode(sigB64));
    if (!valid) throw new Error('Invalid Firebase token signature');
  }

  return {
    uid: payload.sub,
    email: typeof payload.email === 'string' ? payload.email : undefined,
  };
}

export function createSignedMediaCookie(user: AuthenticatedUser, dataDir: string): string {
  const secret = getSessionSecret(dataDir);
  const payload = {
    uid: user.uid,
    email: user.email || '',
    exp: Math.floor(Date.now() / 1000) + 60 * 60 * 12,
  };
  const encoded = Buffer.from(JSON.stringify(payload), 'utf-8').toString('base64url');
  const sig = crypto.createHmac('sha256', secret).update(encoded).digest('base64url');
  return `${encoded}.${sig}`;
}

export function verifySignedMediaCookie(cookieValue: string, dataDir: string): AuthenticatedUser | null {
  const [encoded, sig] = cookieValue.split('.');
  if (!encoded || !sig) return null;
  const secret = getSessionSecret(dataDir);
  const expectedSig = crypto.createHmac('sha256', secret).update(encoded).digest('base64url');
  const a = Buffer.from(sig);
  const b = Buffer.from(expectedSig);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const parsed = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf-8'));
    if (!parsed?.uid || typeof parsed.exp !== 'number' || parsed.exp <= Math.floor(Date.now() / 1000)) {
      return null;
    }
    return { uid: parsed.uid, email: parsed.email || undefined };
  } catch {
    return null;
  }
}

export function parseCookieHeader(cookieHeader: string | undefined, name: string): string | null {
  if (!cookieHeader) return null;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    if (key === name) {
      return decodeURIComponent(part.slice(idx + 1).trim());
    }
  }
  return null;
}

export async function authenticateRequest(
  req: AuthenticatedRequest,
  dataDir: string
): Promise<AuthenticatedUser | null> {
  const authHeader = req.headers.authorization;
  if (authHeader && authHeader.startsWith('Bearer ')) {
    const token = authHeader.slice(7).trim();
    if (token) {
      return await verifyFirebaseIdToken(token);
    }
  }
  const cookieVal = parseCookieHeader(req.headers.cookie, COOKIE_NAME);
  if (cookieVal) {
    return verifySignedMediaCookie(cookieVal, dataDir);
  }
  return null;
}

export function createRequireAuthMiddleware(dataDir: string) {
  return async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    try {
      const user = await authenticateRequest(req, dataDir);
      if (!user) {
        return res.status(401).json({
          success: false,
          errorCode: 'UNAUTHORIZED',
          error: 'Authentication required. Sign in with your account to access this resource.',
        });
      }
      req.authUser = user;
      return next();
    } catch (err: any) {
      return res.status(401).json({
        success: false,
        errorCode: 'INVALID_AUTH_TOKEN',
        error: err?.message || 'Invalid or expired authentication session.',
      });
    }
  };
}

export const MEDIA_SESSION_COOKIE_NAME = COOKIE_NAME;

// Magic-byte binary validation to prevent disguised HTML/JS/executable uploads
export function validateMediaMagicBytes(
  buf: Buffer,
  declaredMimeOrExt: string
): { valid: boolean; detectedType?: string; error?: string } {
  if (!buf || buf.length < 12) {
    return { valid: false, error: 'File is empty or too small to be valid media.' };
  }

  const isPng =
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47 &&
    buf[4] === 0x0d &&
    buf[5] === 0x0a &&
    buf[6] === 0x1a &&
    buf[7] === 0x0a;
  const isJpeg = buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
  const isGif =
    buf.subarray(0, 6).toString('ascii') === 'GIF87a' ||
    buf.subarray(0, 6).toString('ascii') === 'GIF89a';
  const isWebp =
    buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buf.subarray(8, 12).toString('ascii') === 'WEBP';
  const isMp4OrMov = buf.subarray(4, 8).toString('ascii') === 'ftyp';
  const isWebm = buf[0] === 0x1a && buf[1] === 0x45 && buf[2] === 0xdf && buf[3] === 0xa3;
  const isAvi =
    buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buf.subarray(8, 12).toString('ascii') === 'AVI ';
  const isWav =
    buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buf.subarray(8, 12).toString('ascii') === 'WAVE';
  const isMp3 =
    buf.subarray(0, 3).toString('ascii') === 'ID3' ||
    (buf[0] === 0xff && (buf[1] & 0xe0) === 0xe0);

  const lower = declaredMimeOrExt.toLowerCase();

  const detected = isPng
    ? 'image/png'
    : isJpeg
    ? 'image/jpeg'
    : isGif
    ? 'image/gif'
    : isWebp
    ? 'image/webp'
    : isMp4OrMov
    ? lower.startsWith('audio/')
      ? 'audio/mp4'
      : 'video/mp4'
    : isWebm
    ? 'video/webm'
    : isAvi
    ? 'video/x-msvideo'
    : isWav
    ? 'audio/wav'
    : isMp3
    ? 'audio/mpeg'
    : null;

  if (!detected) {
    return {
      valid: false,
      error:
        'Invalid binary signature: file contents do not match PNG, JPEG, WEBP, GIF, MP4, MOV, WEBM, MP3, WAV, or M4A.',
    };
  }

  if (lower.startsWith('image/') && !detected.startsWith('image/')) {
    return { valid: false, error: `File header (${detected}) does not match declared image MIME (${lower}).` };
  }
  if (lower.startsWith('video/') && !detected.startsWith('video/')) {
    return { valid: false, error: `File header (${detected}) does not match declared video MIME (${lower}).` };
  }
  if (lower.startsWith('audio/') && !detected.startsWith('audio/')) {
    return { valid: false, error: `File header (${detected}) does not match declared audio MIME (${lower}).` };
  }

  return { valid: true, detectedType: detected };
}

// Media Manifest for per-user ownership & model attribution
function loadManifest(manifestPath: string): Record<string, MediaManifestEntry> {
  try {
    if (fs.existsSync(manifestPath)) {
      const parsed = JSON.parse(fs.readFileSync(manifestPath, 'utf-8'));
      if (parsed && typeof parsed === 'object') return parsed;
    }
  } catch {
    // ignore corrupt manifest
  }
  return {};
}

function saveManifest(manifestPath: string, manifest: Record<string, MediaManifestEntry>) {
  fs.mkdirSync(path.dirname(manifestPath), { recursive: true });
  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2), 'utf-8');
}

export function recordMediaOwnership(dataDir: string, entry: MediaManifestEntry) {
  const manifestPath = path.join(dataDir, 'media-manifest.json');
  const manifest = loadManifest(manifestPath);
  manifest[entry.filename] = entry;
  saveManifest(manifestPath, manifest);
}

export function getMediaManifestEntry(dataDir: string, filename: string): MediaManifestEntry | null {
  const manifestPath = path.join(dataDir, 'media-manifest.json');
  const manifest = loadManifest(manifestPath);
  return manifest[filename] || null;
}

export function renameMediaManifestEntry(dataDir: string, oldName: string, newName: string) {
  const manifestPath = path.join(dataDir, 'media-manifest.json');
  const manifest = loadManifest(manifestPath);
  if (manifest[oldName]) {
    manifest[newName] = { ...manifest[oldName], filename: newName };
    delete manifest[oldName];
    saveManifest(manifestPath, manifest);
  }
}

export function deleteMediaManifestEntry(dataDir: string, filename: string) {
  const manifestPath = path.join(dataDir, 'media-manifest.json');
  const manifest = loadManifest(manifestPath);
  if (manifest[filename]) {
    delete manifest[filename];
    saveManifest(manifestPath, manifest);
  }
}

export function canUserAccessMedia(dataDir: string, filename: string, uid: string): boolean {
  const entry = getMediaManifestEntry(dataDir, filename);
  if (!entry) return true; // legacy file created prior to manifest
  return entry.ownerId === uid;
}
