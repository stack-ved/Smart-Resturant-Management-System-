import crypto from 'node:crypto';

const PIN_REGEX = /^\d{4,8}$/;
const SCRYPT_KEYLEN = 64;
const SCRYPT_COST = { N: 16384, r: 8, p: 1 };

export function validatePinFormat(pin: string): boolean {
  return PIN_REGEX.test(pin);
}

export function hashPin(pin: string): string {
  if (!validatePinFormat(pin)) {
    throw new Error('PIN must be 4 to 8 numeric digits');
  }
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(pin, salt, SCRYPT_KEYLEN, SCRYPT_COST).toString('hex');
  return `scrypt$${salt}$${derived}`;
}

export function verifyPin(pin: string, storedHash: string): boolean {
  if (!validatePinFormat(pin)) {
    return false;
  }
  const parts = storedHash.split('$');
  if (parts.length !== 3 || parts[0] !== 'scrypt') {
    return false;
  }
  const [, salt, expectedHex] = parts;
  if (!salt || !expectedHex) {
    return false;
  }
  const expectedBuf = Buffer.from(expectedHex, 'hex');
  const actualBuf = crypto.scryptSync(pin, salt, expectedBuf.length, SCRYPT_COST);
  if (actualBuf.length !== expectedBuf.length) {
    return false;
  }
  return crypto.timingSafeEqual(actualBuf, expectedBuf);
}

export function generateOpaqueToken(bytes = 32): string {
  return crypto.randomBytes(bytes).toString('base64url');
}

export function hashToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

export function signQrTokenPayload(tableId: string, secret: string): string {
  const nonce = crypto.randomBytes(12).toString('base64url');
  const sig = crypto
    .createHmac('sha256', secret)
    .update(`${tableId}.${nonce}`)
    .digest('base64url')
    .slice(0, 22);
  return `${nonce}.${sig}`;
}
