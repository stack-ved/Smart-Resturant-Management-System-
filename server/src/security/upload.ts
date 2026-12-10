import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import multer from 'multer';

export type SafeImageFormat = 'png' | 'jpg' | 'webp';
export type UploadSubdir = 'logos' | 'categories' | 'menu' | 'payment_qr';

export const MAX_LOGO_BYTES = 2 * 1024 * 1024; // 2 MB
export const MAX_IMAGE_BYTES = 3 * 1024 * 1024; // 3 MB

/**
 * Inspects file magic bytes instead of trusting client filename or Content-Type.
 * Explicitly rejects SVG, HTML, scripts, and unknown binary formats.
 */
export function detectSafeImageFormat(buffer: Buffer): SafeImageFormat | null {
  if (buffer.length < 12) {
    return null;
  }

  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47 &&
    buffer[4] === 0x0d &&
    buffer[5] === 0x0a &&
    buffer[6] === 0x1a &&
    buffer[7] === 0x0a
  ) {
    return 'png';
  }

  // JPEG: FF D8 FF
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return 'jpg';
  }

  // WebP: RIFF....WEBP
  if (
    buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buffer.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return 'webp';
  }

  return null;
}

export const logoMemoryUpload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: MAX_LOGO_BYTES,
    files: 1,
  },
});

export const imageMemoryUpload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: MAX_IMAGE_BYTES,
    files: 1,
  },
});

export function saveValidatedImage(
  uploadDir: string,
  subdir: UploadSubdir,
  buffer: Buffer
): { relativeUrl: string; format: SafeImageFormat } | null {
  const format = detectSafeImageFormat(buffer);
  if (!format) {
    return null;
  }

  const targetDir = path.join(uploadDir, subdir);
  fs.mkdirSync(targetDir, { recursive: true });

  const prefix =
    subdir === 'logos'
      ? 'logo'
      : subdir === 'categories'
        ? 'cat'
        : subdir === 'payment_qr'
          ? 'pqr'
          : 'item';
  const filename = `${prefix}-${crypto.randomUUID()}.${format}`;
  const fullPath = path.join(targetDir, filename);
  fs.writeFileSync(fullPath, buffer);

  return {
    relativeUrl: `/uploads/${subdir}/${filename}`,
    format,
  };
}

export function saveValidatedLogo(
  uploadDir: string,
  buffer: Buffer
): { relativeUrl: string; format: SafeImageFormat } | null {
  return saveValidatedImage(uploadDir, 'logos', buffer);
}

/**
 * Stores customer payment evidence outside public /uploads so it can only be served
 * through RBAC/session-authorized API routes.
 */
export function getPrivateEvidenceDir(uploadDir: string): string {
  return path.resolve(uploadDir, '..', 'private_evidence');
}

export function savePrivateEvidenceImage(
  uploadDir: string,
  buffer: Buffer
): { apiUrl: string; filename: string; format: SafeImageFormat } | null {
  const format = detectSafeImageFormat(buffer);
  if (!format) {
    return null;
  }
  const dir = getPrivateEvidenceDir(uploadDir);
  fs.mkdirSync(dir, { recursive: true });
  const filename = `evd-${crypto.randomUUID()}.${format}`;
  fs.writeFileSync(path.join(dir, filename), buffer);
  return {
    apiUrl: `/api/evidence/${filename}`,
    filename,
    format,
  };
}

export function deleteUploadedAssetIfLocal(uploadDir: string, urlPath: string | null): void {
  if (!urlPath || !urlPath.startsWith('/uploads/')) {
    return;
  }
  const rel = urlPath.slice('/uploads/'.length);
  const resolvedRoot = path.resolve(uploadDir);
  const targetPath = path.resolve(resolvedRoot, rel);
  if (!targetPath.startsWith(resolvedRoot + path.sep)) {
    return;
  }
  if (fs.existsSync(targetPath)) {
    fs.unlinkSync(targetPath);
  }
}
