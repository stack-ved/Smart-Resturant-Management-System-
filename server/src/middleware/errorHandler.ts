import type { NextFunction, Request, Response } from 'express';
import { ZodError } from 'zod';

export class AppError extends Error {
  status: number;
  details?: unknown;
  conflict?: unknown;
  expose: boolean;

  constructor(
    status: number,
    message: string,
    options?: { details?: unknown; conflict?: unknown; expose?: boolean }
  ) {
    super(message);
    this.name = 'AppError';
    this.status = status;
    this.details = options?.details;
    this.conflict = options?.conflict;
    this.expose = options?.expose ?? status < 500;
  }
}

export interface SafeErrorLogEntry {
  timestamp: string;
  method: string;
  path: string;
  status: number;
  errorName: string;
  message: string;
  stack?: string;
}

const SENSITIVE_TEXT_PATTERN =
  /(scrypt\$[a-f0-9]+\$[a-f0-9]+|Bearer\s+[A-Za-z0-9._-]+|rms_session=[^;\s]+|PASSWORD\s*=\s*['"]?[^'"\s;]+['"]?)/gi;

export function sanitizeLogMessage(text: string): string {
  return text.replace(SENSITIVE_TEXT_PATTERN, '[REDACTED]');
}

interface StatusCarrier {
  status?: unknown;
  type?: unknown;
  expose?: unknown;
  details?: unknown;
  conflict?: unknown;
}

function isKnownClientError(err: unknown): err is Error & {
  status: number;
  details?: unknown;
  conflict?: unknown;
} {
  if (!(err instanceof Error)) return false;
  const candidate = err as Error & StatusCarrier;
  if (typeof candidate.status !== 'number' || candidate.status < 400 || candidate.status >= 500) {
    return false;
  }
  if (candidate instanceof AppError) {
    return candidate.expose;
  }
  return (
    candidate.constructor.name.endsWith('DomainError') ||
    candidate.constructor.name === 'BusinessTimeError'
  );
}

export function createErrorHandler(
  isProduction: boolean,
  logger: (entry: SafeErrorLogEntry) => void = (entry) => {
    console.error('[RMS Server Error]', JSON.stringify(entry));
  }
) {
  return (err: unknown, req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof ZodError) {
      res.status(400).json({
        error: 'Validation failed',
        details: err.flatten(),
      });
      return;
    }

    const carrier = (typeof err === 'object' && err !== null ? err : {}) as StatusCarrier;

    if (
      carrier.type === 'entity.parse.failed' ||
      (err instanceof SyntaxError && carrier.status === 400)
    ) {
      res.status(400).json({ error: 'Invalid JSON request body' });
      return;
    }

    if (carrier.type === 'entity.too.large' || carrier.status === 413) {
      res.status(413).json({ error: 'Request payload too large' });
      return;
    }

    if (isKnownClientError(err)) {
      res.status(err.status).json({
        error: err.message,
        ...(err.details !== undefined ? { details: err.details } : {}),
        ...(err.conflict !== undefined ? { conflict: err.conflict } : {}),
      });
      return;
    }

    const rawMessage = err instanceof Error ? err.message : 'Unexpected server error';
    const rawStack = err instanceof Error ? err.stack : undefined;

    logger({
      timestamp: new Date().toISOString(),
      method: req.method,
      path: req.path,
      status: 500,
      errorName: err instanceof Error ? err.name : 'UnknownError',
      message: sanitizeLogMessage(rawMessage),
      ...(isProduction || !rawStack ? {} : { stack: sanitizeLogMessage(rawStack) }),
    });

    if (isProduction) {
      res.status(500).json({ error: 'Internal server error' });
      return;
    }

    res.status(500).json({ error: rawMessage });
  };
}
