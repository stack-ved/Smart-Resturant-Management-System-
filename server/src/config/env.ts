import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const serverRoot = path.resolve(__dirname, '../..');
const repoRoot = path.resolve(serverRoot, '..');

const DEV_QR_SECRET_RAW = 'rms-dev-qr-secret-change-in-prod';
const DEV_QR_SECRET_HASH = crypto
  .createHash('sha256')
  .update(DEV_QR_SECRET_RAW)
  .digest('hex');

const KNOWN_WEAK_SECRETS = new Set<string>([
  DEV_QR_SECRET_RAW,
  DEV_QR_SECRET_HASH,
  'changeme',
  'secret',
  'dev-secret',
  'test-secret',
  'default',
  'replace-me',
  'change-this-to-a-strong-random-secret',
]);

const KNOWN_WEAK_PINS = new Set<string>([
  '0000',
  '1111',
  '1234',
  '2222',
  '3333',
  '4444',
  '5555',
  '6666',
  '7777',
  '8888',
  '9999',
  '12345',
  '54321',
  '012345',
  '123456',
  '654321',
  '1234567',
  '12345678',
  '87654321',
]);

const DEV_ONLY_HOSTNAMES = new Set<string>(['localhost', '127.0.0.1', '::1', '[::1]', '0.0.0.0']);

export interface AppConfig {
  port: number;
  nodeEnv: string;
  dbPath: string;
  uploadDir: string;
  clientDistPath: string;
  clientOrigin: string;
  sessionTtlHours: number;
  qrSecret: string;
  bootstrapOwnerUsername: string | null;
  bootstrapOwnerPin: string | null;
  isTest: boolean;
  isProduction: boolean;
  allowLocalProductionOrigin: boolean;
}

function isWeakQrSecret(secret: string): boolean {
  const trimmed = secret.trim();
  if (trimmed.length < 32) {
    return true;
  }
  if (KNOWN_WEAK_SECRETS.has(trimmed.toLowerCase())) {
    return true;
  }
  if (new Set(trimmed).size < 8) {
    return true;
  }
  return false;
}

function isWeakProductionPin(pin: string): boolean {
  if (!/^\d{6,8}$/.test(pin)) {
    return true;
  }
  if (KNOWN_WEAK_PINS.has(pin)) {
    return true;
  }
  if (new Set(pin).size === 1) {
    return true;
  }
  return false;
}

function validateProductionOrigin(origin: string, allowLocalProductionOrigin: boolean): string {
  const trimmed = origin.trim();
  if (!trimmed) {
    throw new Error('Invalid production configuration: CLIENT_ORIGIN must be explicitly set.');
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error('Invalid production configuration: CLIENT_ORIGIN must be a valid URL origin.');
  }

  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error(
      'Invalid production configuration: CLIENT_ORIGIN must use http:// or https://.'
    );
  }

  if (parsed.pathname !== '/' || parsed.search || parsed.hash || parsed.username || parsed.password) {
    throw new Error(
      'Invalid production configuration: CLIENT_ORIGIN must be a bare origin without path, query, or credentials.'
    );
  }

  const host = parsed.hostname.toLowerCase();
  const isDevHost =
    DEV_ONLY_HOSTNAMES.has(host) ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.startsWith('127.');

  if (isDevHost && !allowLocalProductionOrigin) {
    throw new Error(
      'Invalid production configuration: development-only CLIENT_ORIGIN hostnames (localhost/127.0.0.1/.local) are rejected unless ALLOW_LOCAL_PRODUCTION_ORIGIN=true is explicitly set.'
    );
  }

  if (parsed.protocol !== 'https:' && !(isDevHost && allowLocalProductionOrigin)) {
    throw new Error(
      'Invalid production configuration: CLIENT_ORIGIN must use https:// in production.'
    );
  }

  return parsed.origin;
}

export function loadConfig(overrides: Partial<AppConfig> = {}): AppConfig {
  const nodeEnv = (overrides.nodeEnv ?? process.env.NODE_ENV ?? 'development').trim() || 'development';
  const isProduction = overrides.isProduction ?? nodeEnv === 'production';
  const isTest = overrides.isTest ?? nodeEnv === 'test';
  const allowLocalProductionOrigin =
    overrides.allowLocalProductionOrigin ??
    process.env.ALLOW_LOCAL_PRODUCTION_ORIGIN === 'true';

  const port = overrides.port ?? Number(process.env.PORT ?? 4000);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('Invalid configuration: PORT must be an integer between 1 and 65535.');
  }

  const sessionTtlHours =
    overrides.sessionTtlHours ?? Number(process.env.SESSION_TTL_HOURS ?? 24);
  if (!Number.isFinite(sessionTtlHours) || sessionTtlHours <= 0) {
    throw new Error('Invalid configuration: SESSION_TTL_HOURS must be a positive number.');
  }

  const rawQrSecret = overrides.qrSecret ?? process.env.QR_SECRET;
  let qrSecret: string;
  if (isProduction) {
    if (!rawQrSecret || isWeakQrSecret(rawQrSecret)) {
      throw new Error(
        'Invalid production configuration: QR_SECRET must be explicitly configured with at least 32 characters and high entropy (no default/dev placeholders).'
      );
    }
    qrSecret = rawQrSecret.trim();
  } else {
    qrSecret = rawQrSecret && rawQrSecret.trim().length > 0 ? rawQrSecret : DEV_QR_SECRET_HASH;
  }

  const rawClientOrigin = overrides.clientOrigin ?? process.env.CLIENT_ORIGIN;
  let clientOrigin: string;
  if (isProduction) {
    if (!rawClientOrigin) {
      throw new Error(
        'Invalid production configuration: CLIENT_ORIGIN must be explicitly configured.'
      );
    }
    clientOrigin = validateProductionOrigin(rawClientOrigin, allowLocalProductionOrigin);
  } else {
    clientOrigin = rawClientOrigin ?? 'http://localhost:5173';
  }

  const rawBootstrapUsername =
    overrides.bootstrapOwnerUsername !== undefined
      ? overrides.bootstrapOwnerUsername
      : process.env.BOOTSTRAP_OWNER_USERNAME;
  const rawBootstrapPin =
    overrides.bootstrapOwnerPin !== undefined
      ? overrides.bootstrapOwnerPin
      : process.env.BOOTSTRAP_OWNER_PIN;

  let bootstrapOwnerUsername: string | null;
  let bootstrapOwnerPin: string | null;

  if (isProduction) {
    const trimmedUser = rawBootstrapUsername?.trim() ?? '';
    const trimmedPin = rawBootstrapPin?.trim() ?? '';

    if ((trimmedUser && !trimmedPin) || (!trimmedUser && trimmedPin)) {
      throw new Error(
        'Invalid production configuration: BOOTSTRAP_OWNER_USERNAME and BOOTSTRAP_OWNER_PIN must either both be provided or both be omitted.'
      );
    }

    if (trimmedUser && trimmedPin) {
      if (trimmedUser.toLowerCase() === 'owner') {
        throw new Error(
          'Invalid production configuration: BOOTSTRAP_OWNER_USERNAME cannot use the default development username.'
        );
      }
      if (isWeakProductionPin(trimmedPin)) {
        throw new Error(
          'Invalid production configuration: BOOTSTRAP_OWNER_PIN must be 6-8 non-trivial numeric digits.'
        );
      }
      bootstrapOwnerUsername = trimmedUser;
      bootstrapOwnerPin = trimmedPin;
    } else {
      bootstrapOwnerUsername = null;
      bootstrapOwnerPin = null;
    }
  } else {
    bootstrapOwnerUsername = rawBootstrapUsername?.trim() || 'owner';
    bootstrapOwnerPin = rawBootstrapPin?.trim() || '1234';
  }

  return {
    port,
    nodeEnv,
    isTest,
    isProduction,
    allowLocalProductionOrigin,
    dbPath:
      overrides.dbPath ??
      process.env.DB_PATH ??
      path.join(serverRoot, 'data', 'restaurant.db'),
    uploadDir:
      overrides.uploadDir ??
      process.env.UPLOAD_DIR ??
      path.join(serverRoot, 'uploads'),
    clientDistPath:
      overrides.clientDistPath ??
      process.env.CLIENT_DIST_PATH ??
      path.join(repoRoot, 'client', 'dist'),
    clientOrigin,
    sessionTtlHours,
    qrSecret,
    bootstrapOwnerUsername,
    bootstrapOwnerPin,
  };
}
