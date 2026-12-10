import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { createApp, type AppInstance } from '../app.js';
import { loadConfig } from '../config/env.js';
import { openDatabase } from '../db/connection.js';
import { runMigrations } from '../db/migrator.js';
import { seedBootstrapData } from '../db/seed.js';
import { AppError, createErrorHandler, type SafeErrorLogEntry } from '../middleware/errorHandler.js';
import { hashPin, verifyPin } from '../security/pin.js';

const STRONG_PROD_QR_SECRET = 'prod-qr-secret-9f8e7d6c5b4a3210-extra-entropy-xyz';
const VALID_PROD_ORIGIN = 'https://pos.himalayadining.com';

describe('Phase 1 Remediation — Production Env, Static SPA Path & Safe Errors', () => {
  let tempDirs: string[] = [];
  let instances: AppInstance[] = [];
  const savedEnv = { ...process.env };

  function makeTempDir(prefix: string): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
    tempDirs.push(dir);
    return dir;
  }

  function makeTempClientDist(): string {
    const dist = makeTempDir('rms-p1-client-dist-');
    fs.mkdirSync(path.join(dist, 'assets'), { recursive: true });
    fs.writeFileSync(
      path.join(dist, 'index.html'),
      '<!doctype html><html><head><title>RMS Prod SPA</title></head><body><div id="root"></div></body></html>'
    );
    fs.writeFileSync(path.join(dist, 'assets', 'bundle.js'), 'console.log("rms-prod-bundle");');
    return dist;
  }

  beforeEach(() => {
    process.env = { ...savedEnv };
  });

  afterEach(async () => {
    process.env = { ...savedEnv };
    for (const inst of instances) {
      await inst.close().catch(() => undefined);
    }
    instances = [];
    for (const dir of tempDirs) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
    tempDirs = [];
  });

  describe('Production environment validation', () => {
    it('rejects missing, short, low-entropy, and default/dev QR_SECRET values in production without leaking secrets', () => {
      delete process.env.QR_SECRET;
      process.env.NODE_ENV = 'production';
      process.env.CLIENT_ORIGIN = VALID_PROD_ORIGIN;

      expect(() => loadConfig()).toThrow(/QR_SECRET/);

      const devSecret = 'rms-dev-qr-secret-change-in-prod';
      const weakCandidates = [
        devSecret,
        crypto.createHash('sha256').update(devSecret).digest('hex'),
        'too-short-secret',
        'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
        'changeme',
      ];

      for (const candidate of weakCandidates) {
        expect(() =>
          loadConfig({
            nodeEnv: 'production',
            clientOrigin: VALID_PROD_ORIGIN,
            qrSecret: candidate,
          })
        ).toThrow(/QR_SECRET/);

        try {
          loadConfig({
            nodeEnv: 'production',
            clientOrigin: VALID_PROD_ORIGIN,
            qrSecret: candidate,
          });
        } catch (err) {
          expect(err instanceof Error ? err.message : '').not.toContain(candidate);
        }
      }
    });

    it('rejects missing, invalid, insecure HTTP, and localhost CLIENT_ORIGIN values in production', () => {
      delete process.env.CLIENT_ORIGIN;
      expect(() =>
        loadConfig({
          nodeEnv: 'production',
          qrSecret: STRONG_PROD_QR_SECRET,
        })
      ).toThrow(/CLIENT_ORIGIN/);

      const invalidOrigins = [
        '',
        'not-a-url',
        'http://localhost:5173',
        'https://localhost:5173',
        'http://127.0.0.1:4000',
        'http://shop.local:5173',
        'http://pos.himalayadining.com',
        'https://pos.himalayadining.com/app',
        'ftp://pos.himalayadining.com',
      ];

      for (const badOrigin of invalidOrigins) {
        expect(() =>
          loadConfig({
            nodeEnv: 'production',
            qrSecret: STRONG_PROD_QR_SECRET,
            clientOrigin: badOrigin,
          })
        ).toThrow(/CLIENT_ORIGIN/);
      }

      // Explicit opt-in exception allows controlled local-production verification
      const localProdCfg = loadConfig({
        nodeEnv: 'production',
        qrSecret: STRONG_PROD_QR_SECRET,
        clientOrigin: 'http://localhost:4000',
        allowLocalProductionOrigin: true,
      });
      expect(localProdCfg.clientOrigin).toBe('http://localhost:4000');
    });

    it('rejects default/weak bootstrap Owner credentials in production and keeps development usable', () => {
      expect(() =>
        loadConfig({
          nodeEnv: 'production',
          qrSecret: STRONG_PROD_QR_SECRET,
          clientOrigin: VALID_PROD_ORIGIN,
          bootstrapOwnerUsername: 'owner',
          bootstrapOwnerPin: '847291',
        })
      ).toThrow(/BOOTSTRAP_OWNER_USERNAME/);

      expect(() =>
        loadConfig({
          nodeEnv: 'production',
          qrSecret: STRONG_PROD_QR_SECRET,
          clientOrigin: VALID_PROD_ORIGIN,
          bootstrapOwnerUsername: 'chief_owner',
          bootstrapOwnerPin: '1234',
        })
      ).toThrow(/BOOTSTRAP_OWNER_PIN/);

      expect(() =>
        loadConfig({
          nodeEnv: 'production',
          qrSecret: STRONG_PROD_QR_SECRET,
          clientOrigin: VALID_PROD_ORIGIN,
          bootstrapOwnerUsername: 'chief_owner',
          bootstrapOwnerPin: '123456',
        })
      ).toThrow(/BOOTSTRAP_OWNER_PIN/);

      expect(() =>
        loadConfig({
          nodeEnv: 'production',
          qrSecret: STRONG_PROD_QR_SECRET,
          clientOrigin: VALID_PROD_ORIGIN,
          bootstrapOwnerUsername: 'chief_owner',
          bootstrapOwnerPin: null,
        })
      ).toThrow(/BOOTSTRAP_OWNER_USERNAME and BOOTSTRAP_OWNER_PIN/);

      // Development defaults remain usable for local dev/test
      delete process.env.QR_SECRET;
      delete process.env.CLIENT_ORIGIN;
      delete process.env.BOOTSTRAP_OWNER_USERNAME;
      delete process.env.BOOTSTRAP_OWNER_PIN;
      const devCfg = loadConfig({ nodeEnv: 'development' });
      expect(devCfg.isProduction).toBe(false);
      expect(devCfg.clientOrigin).toBe('http://localhost:5173');
      expect(devCfg.bootstrapOwnerUsername).toBe('owner');
      expect(devCfg.bootstrapOwnerPin).toBe('1234');
      expect(devCfg.clientDistPath).toBe(path.resolve(process.cwd(), '..', 'client', 'dist'));
    });

    it('refuses to bootstrap default Owner on empty production DB and preserves existing Owner credentials untouched', async () => {
      const distDir = makeTempClientDist();
      const emptyDbPath = path.join(makeTempDir('rms-p1-empty-db-'), 'test.db');
      const uploadDir = makeTempDir('rms-p1-empty-up-');

      // Empty DB in production without explicit bootstrap credentials must fail loudly
      expect(() =>
        createApp({
          nodeEnv: 'production',
          isTest: true,
          dbPath: emptyDbPath,
          uploadDir,
          clientDistPath: distDir,
          qrSecret: STRONG_PROD_QR_SECRET,
          clientOrigin: VALID_PROD_ORIGIN,
        })
      ).toThrow(/Primary Owner account does not exist/);

      // Pre-existing DB with existing Owner starts cleanly in production WITHOUT BOOTSTRAP_OWNER_* and preserves PIN hash
      const existingDbPath = path.join(makeTempDir('rms-p1-existing-db-'), 'existing.db');
      const db = openDatabase(existingDbPath);
      runMigrations(db);
      const originalPin = '938472';
      const originalHash = hashPin(originalPin);
      const now = new Date().toISOString();
      db.prepare(`
        INSERT INTO roles (name, description) VALUES ('OWNER', 'Owner')
      `).run();
      db.prepare(`
        INSERT INTO staff (id, username, full_name, role, pin_hash, is_primary_owner, is_active, preferred_language, created_at, updated_at)
        VALUES (?, 'preserved_owner', 'Preserved Owner', 'OWNER', ?, 1, 1, 'en', ?, ?)
      `).run(crypto.randomUUID(), originalHash, now, now);
      db.close();

      const inst = createApp({
        nodeEnv: 'production',
        isTest: true,
        dbPath: existingDbPath,
        uploadDir: makeTempDir('rms-p1-up-'),
        clientDistPath: distDir,
        qrSecret: STRONG_PROD_QR_SECRET,
        clientOrigin: VALID_PROD_ORIGIN,
      });
      instances.push(inst);

      const owners = inst.db
        .prepare('SELECT username, pin_hash FROM staff WHERE is_primary_owner = 1')
        .all() as Array<{ username: string; pin_hash: string }>;
      expect(owners).toHaveLength(1);
      expect(owners[0].username).toBe('preserved_owner');
      expect(owners[0].pin_hash).toBe(originalHash);
      expect(verifyPin(originalPin, owners[0].pin_hash)).toBe(true);

      // Even direct seed call with different bootstrap credentials never overwrites existing Owner
      seedBootstrapData(
        inst.db,
        loadConfig({
          nodeEnv: 'production',
          qrSecret: STRONG_PROD_QR_SECRET,
          clientOrigin: VALID_PROD_ORIGIN,
          bootstrapOwnerUsername: 'other_owner',
          bootstrapOwnerPin: '749261',
        })
      );
      const afterOwners = inst.db
        .prepare('SELECT username, pin_hash FROM staff WHERE is_primary_owner = 1')
        .all() as Array<{ username: string; pin_hash: string }>;
      expect(afterOwners[0].username).toBe('preserved_owner');
      expect(afterOwners[0].pin_hash).toBe(originalHash);
    });
  });

  describe('Production frontend static serving and SPA routing', () => {
    it('fails fast in production when frontend build directory or index.html is missing', () => {
      const missingDir = path.join(os.tmpdir(), `rms-nonexistent-${crypto.randomUUID()}`);
      expect(() =>
        createApp({
          nodeEnv: 'production',
          isTest: true,
          dbPath: ':memory:',
          uploadDir: makeTempDir('rms-p1-up-'),
          clientDistPath: missingDir,
          qrSecret: STRONG_PROD_QR_SECRET,
          clientOrigin: VALID_PROD_ORIGIN,
          bootstrapOwnerUsername: 'real_owner',
          bootstrapOwnerPin: '739184',
        })
      ).toThrow(/frontend build index\.html not found/i);

      const dirWithoutIndex = makeTempDir('rms-p1-no-index-');
      expect(() =>
        createApp({
          nodeEnv: 'production',
          isTest: true,
          dbPath: ':memory:',
          uploadDir: makeTempDir('rms-p1-up2-'),
          clientDistPath: dirWithoutIndex,
          qrSecret: STRONG_PROD_QR_SECRET,
          clientOrigin: VALID_PROD_ORIGIN,
          bootstrapOwnerUsername: 'real_owner',
          bootstrapOwnerPin: '739184',
        })
      ).toThrow(/frontend build index\.html not found/i);
    });

    it('serves frontend assets, index.html, and SPA client routes without intercepting API or upload paths', async () => {
      const distDir = makeTempClientDist();
      const inst = createApp({
        nodeEnv: 'production',
        isTest: true,
        dbPath: ':memory:',
        uploadDir: makeTempDir('rms-p1-up-'),
        clientDistPath: distDir,
        qrSecret: STRONG_PROD_QR_SECRET,
        clientOrigin: VALID_PROD_ORIGIN,
        bootstrapOwnerUsername: 'real_owner',
        bootstrapOwnerPin: '739184',
      });
      instances.push(inst);

      const rootRes = await request(inst.app).get('/');
      expect(rootRes.status).toBe(200);
      expect(rootRes.text).toContain('RMS Prod SPA');

      const assetRes = await request(inst.app).get('/assets/bundle.js');
      expect(assetRes.status).toBe(200);
      expect(assetRes.text).toContain('rms-prod-bundle');

      const spaRouteRes = await request(inst.app).get('/admin/orders');
      expect(spaRouteRes.status).toBe(200);
      expect(spaRouteRes.text).toContain('RMS Prod SPA');

      const apiHealthRes = await request(inst.app).get('/api/health');
      expect(apiHealthRes.status).toBe(200);
      expect(apiHealthRes.body.status).toBe('ok');

      const apiMissingRes = await request(inst.app).get('/api/nonexistent-endpoint');
      expect(apiMissingRes.status).toBe(404);
      expect(apiMissingRes.body.error).toBe('API route not found');
      expect(apiMissingRes.text).not.toContain('RMS Prod SPA');

      const uploadMissingRes = await request(inst.app).get('/uploads/missing.png');
      expect(uploadMissingRes.status).toBe(404);
      expect(uploadMissingRes.text).not.toContain('RMS Prod SPA');
    });
  });

  describe('Safe HTTP error handling in production vs development', () => {
    it('hides unexpected 500 internal details in production while preserving 4xx app & validation errors and safe server logs', async () => {
      const logs: SafeErrorLogEntry[] = [];
      const app = express();
      app.use(express.json());

      app.get('/boom', () => {
        throw new Error('SQLITE_ERROR: near C:\\private\\restaurant.db with Bearer secretToken123 and scrypt$abcd$1234');
      });
      app.get('/app-error', () => {
        throw new AppError(409, 'Order version conflict', { conflict: { conflictType: 'VERSION_MISMATCH' } });
      });
      app.post('/validate', (req, res) => {
        z.object({ tableCode: z.string().min(3) }).parse(req.body);
        res.json({ ok: true });
      });

      app.use(createErrorHandler(true, (entry) => logs.push(entry)));

      // 1. Unexpected internal error
      const boomRes = await request(app)
        .get('/boom?token=sensitive-query-token')
        .set('Authorization', 'Bearer header-secret');
      expect(boomRes.status).toBe(500);
      expect(boomRes.body).toEqual({ error: 'Internal server error' });
      expect(boomRes.text).not.toContain('SQLITE_ERROR');
      expect(boomRes.text).not.toContain('restaurant.db');
      expect(boomRes.text).not.toContain('stack');

      expect(logs).toHaveLength(1);
      expect(logs[0].path).toBe('/boom');
      expect(logs[0].message).not.toContain('secretToken123');
      expect(logs[0].message).not.toContain('scrypt$abcd$1234');
      expect(logs[0].stack).toBeUndefined();

      // 2. Known application error preserves status and safe body
      const appErrRes = await request(app).get('/app-error');
      expect(appErrRes.status).toBe(409);
      expect(appErrRes.body).toEqual({
        error: 'Order version conflict',
        conflict: { conflictType: 'VERSION_MISMATCH' },
      });

      // 3. Structured Zod validation error & malformed JSON payload
      const zodRes = await request(app).post('/validate').send({ tableCode: 'a' });
      expect(zodRes.status).toBe(400);
      expect(zodRes.body.error).toBe('Validation failed');
      expect(zodRes.body.details).toBeDefined();

      const badJsonRes = await request(app)
        .post('/validate')
        .set('Content-Type', 'application/json')
        .send('{"broken":');
      expect(badJsonRes.status).toBe(400);
      expect(badJsonRes.body).toEqual({ error: 'Invalid JSON request body' });
    });

    it('returns generic 500 from real production createApp instance when an unhandled internal exception occurs', async () => {
      const distDir = makeTempClientDist();
      const inst = createApp({
        nodeEnv: 'production',
        isTest: true,
        dbPath: ':memory:',
        uploadDir: makeTempDir('rms-p1-up-'),
        clientDistPath: distDir,
        qrSecret: STRONG_PROD_QR_SECRET,
        clientOrigin: VALID_PROD_ORIGIN,
        bootstrapOwnerUsername: 'real_owner',
        bootstrapOwnerPin: '739184',
      });
      instances.push(inst);

      // Malformed JSON triggers 400 safe error through full createApp middleware
      const badJsonRes = await request(inst.app)
        .post('/api/auth/login')
        .set('Content-Type', 'application/json')
        .send('{"username":');
      expect(badJsonRes.status).toBe(400);
      expect(badJsonRes.body).toEqual({ error: 'Invalid JSON request body' });

      // Closing SQLite handle triggers a genuine internal DB error on /api/health
      inst.db.close();
      const healthBoomRes = await request(inst.app).get('/api/health');
      expect(healthBoomRes.status).toBe(500);
      expect(healthBoomRes.body).toEqual({ error: 'Internal server error' });
      expect(healthBoomRes.text).not.toContain('database');
    });

    it('preserves development error diagnostics when not in production', async () => {
      const devApp = express();
      devApp.get('/boom', () => {
        throw new Error('Detailed dev diagnostic message');
      });
      devApp.use(createErrorHandler(false, () => undefined));

      const res = await request(devApp).get('/boom');
      expect(res.status).toBe(500);
      expect(res.body).toEqual({ error: 'Detailed dev diagnostic message' });
    });
  });
});
