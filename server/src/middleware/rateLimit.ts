import rateLimit from 'express-rate-limit';

export function createLoginRateLimiter(isTest: boolean) {
  return rateLimit({
    windowMs: 15 * 60 * 1000,
    max: isTest ? 200 : 15,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    message: { error: 'Too many login attempts. Please wait and try again.' },
  });
}

export function createSensitiveEndpointRateLimiter(isTest: boolean) {
  return rateLimit({
    windowMs: 60 * 1000,
    max: isTest ? 500 : 60,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    message: { error: 'Too many requests. Please slow down.' },
  });
}
