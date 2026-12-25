export const ANDROID_EXPORT_ZIP_NAME = 'kiranasetu-android-project.zip';
export const ANDROID_EXPORT_ROOT_DIR = 'kiranasetu-android-project';

const EXCLUDED_TOP_DIRS = new Set([
  'node_modules',
  '.git',
  '.aistudio',
  '.playwright-cli',
  'dist',
  'build',
  'coverage',
  '.cache',
  'android',
]);

const EXCLUDED_PATH_PREFIXES = [
  'public/assets/aistudio/',
];

const EXCLUDED_EXTENSIONS = [
  '.log',
  '.pem',
  '.key',
  '.p12',
  '.jks',
  '.keystore',
  '.zip',
  '.tar',
  '.gz',
  '.apk',
  '.aab',
];

/**
 * Normalizes a workspace-relative path to POSIX forward slashes without leading "./" or "/".
 */
export function normalizeExportPath(relPath: string): string {
  return relPath
    .replace(/\\/g, '/')
    .replace(/^(\.\/|\/)+/, '')
    .replace(/\/+/g, '/');
}

/**
 * Returns true if a workspace-relative directory should be skipped completely during export.
 */
export function shouldSkipExportDir(relDir: string): boolean {
  const norm = normalizeExportPath(relDir);
  if (!norm) return false;
  const firstSegment = norm.split('/')[0];
  if (EXCLUDED_TOP_DIRS.has(firstSegment)) return true;
  if (norm === 'public/assets/aistudio' || norm.startsWith('public/assets/aistudio/')) {
    return true;
  }
  return false;
}

/**
 * Returns true if a workspace-relative file is safe and intended to be included
 * in the downloadable offline Android project ZIP archive.
 */
export function shouldIncludeExportFile(relPath: string): boolean {
  const norm = normalizeExportPath(relPath);
  if (!norm || norm.endsWith('/')) return false;

  const segments = norm.split('/');
  const firstSegment = segments[0];
  const fileName = segments[segments.length - 1];
  const lowerName = fileName.toLowerCase();

  if (EXCLUDED_TOP_DIRS.has(firstSegment)) return false;

  if (EXCLUDED_PATH_PREFIXES.some((prefix) => norm.startsWith(prefix))) {
    return false;
  }

  // Exclude all .env files except the safe .env.example template
  if (lowerName === '.env' || (lowerName.startsWith('.env.') && lowerName !== '.env.example')) {
    return false;
  }

  // Exclude secrets, keystores, logs, OS junk, and pre-existing archives
  if (lowerName === '.ds_store' || lowerName === 'thumbs.db' || lowerName === 'service-account.json') {
    return false;
  }

  if (EXCLUDED_EXTENSIONS.some((ext) => lowerName.endsWith(ext))) {
    return false;
  }

  return true;
}

export function formatExportSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 KB';
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb.toFixed(kb < 10 ? 1 : 0)} KB`;
  return `${(kb / 1024).toFixed(1)} MB`;
}

export interface AndroidExportInfo {
  filename: string;
  fileCount: number;
  totalBytes: number;
  estimatedZipLabel: string;
  includesCapacitorConfig: boolean;
  includesWorkflow: boolean;
  includesBuildScripts: boolean;
}

export interface AndroidApkStatus {
  available: boolean;
  source: 'local' | 'env' | 'none';
  filename: string;
  sizeBytes: number;
  sizeLabel: string;
  downloadUrl: string;
}

/**
 * Validates a direct APK download URL. Only allows https:// external URLs
 * (blocks http://, javascript:, data:, file:, etc.) or the internal APK route.
 */
export function validateApkDownloadUrl(raw: string): {
  valid: boolean;
  normalized: string;
  error?: string;
} {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { valid: false, normalized: '', error: 'Enter a direct https:// APK link.' };
  }
  if (trimmed === '/api/export/android-apk') {
    return { valid: true, normalized: trimmed };
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { valid: false, normalized: '', error: 'Please enter a valid URL starting with https://.' };
  }
  if (parsed.protocol !== 'https:') {
    return { valid: false, normalized: '', error: 'Only secure https:// APK download links are allowed.' };
  }
  return { valid: true, normalized: parsed.toString() };
}

/**
 * Builds the PWABuilder packaging URL for a public HTTPS app origin.
 * Returns the base PWABuilder URL when the current origin is local/non-HTTPS.
 */
export function buildPwaBuilderUrl(origin: string): string {
  const check = validateApkDownloadUrl(origin);
  if (!check.valid || check.normalized.startsWith('/')) {
    return 'https://www.pwabuilder.com/';
  }
  try {
    const parsed = new URL(check.normalized);
    if (
      parsed.hostname === 'localhost' ||
      parsed.hostname === '127.0.0.1' ||
      parsed.hostname.endsWith('.local')
    ) {
      return 'https://www.pwabuilder.com/';
    }
    return `https://www.pwabuilder.com/?site=${encodeURIComponent(parsed.origin)}`;
  } catch {
    return 'https://www.pwabuilder.com/';
  }
}

const PRIVATE_HOST_PATTERNS = [
  /^localhost$/i,
  /\.local$/i,
  /\.internal$/i,
  /^127\./,
  /^10\./,
  /^0\./,
  /^169\.254\./,
  /^192\.168\./,
  /^172\.(1[6-9]|2\d|3[0-1])\./,
  /^\[::1\]$/,
  /^::1$/,
];

/**
 * Validates that an app URL is a public HTTPS origin safe to check server-side
 * and pass to the CloudAPK packaging service (prevents SSRF to internal hosts).
 */
export function validatePublicAppOrigin(raw: string): {
  valid: boolean;
  origin: string;
  error?: string;
} {
  const trimmed = raw.trim();
  if (!trimmed) {
    return {
      valid: false,
      origin: '',
      error: 'Publish your app first so a public https:// URL is available to package the APK.',
    };
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { valid: false, origin: '', error: 'Enter a valid https:// app URL.' };
  }
  if (parsed.protocol !== 'https:') {
    return {
      valid: false,
      origin: '',
      error: 'APK packaging requires a public https:// URL (not http:// or localhost).',
    };
  }
  const host = parsed.hostname.toLowerCase();
  if (PRIVATE_HOST_PATTERNS.some((re) => re.test(host))) {
    return {
      valid: false,
      origin: '',
      error: 'Publish your app first — local or private URLs cannot be packaged into an APK.',
    };
  }
  return { valid: true, origin: parsed.origin };
}
