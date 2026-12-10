import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import cookieParser from 'cookie-parser';
import { Server as SocketIOServer } from 'socket.io';
import type { DatabaseSync } from 'node:sqlite';
import { loadConfig, type AppConfig } from './config/env.js';
import { openDatabase } from './db/connection.js';
import { runMigrations } from './db/migrator.js';
import { seedBootstrapData } from './db/seed.js';
import { createAuthMiddleware, resolveSessionFromDb, SESSION_COOKIE_NAME } from './middleware/auth.js';
import { createErrorHandler } from './middleware/errorHandler.js';
import { createLoginRateLimiter, createSensitiveEndpointRateLimiter } from './middleware/rateLimit.js';
import { createAuthRouter } from './routes/auth.routes.js';
import { createHealthRouter } from './routes/health.routes.js';
import { createSystemRouter } from './routes/system.routes.js';
import { createAdminSettingsRouter } from './routes/settings.routes.js';
import { createAdminStaffRouter } from './routes/staff.routes.js';
import { createAdminTablesRouter, createPublicTablesRouter } from './routes/tables.routes.js';
import { createAdminMenuRouter } from './routes/menu.routes.js';
import {
  createPublicCustomerRouter,
  resolveCustomerSessionByToken,
} from './routes/customer.routes.js';
import { createKitchenRouter } from './routes/kitchen.routes.js';
import { createWaiterRouter } from './routes/waiter.routes.js';
import { createAdminOrdersRouter } from './routes/admin-orders.routes.js';
import {
  createAdminBillingRouter,
  createEvidenceRouter,
  createPublicBillingRouter,
} from './routes/billing.routes.js';
import {
  createAdminReservationRouter,
  createPublicReservationRouter,
  createWaiterReservationRouter,
} from './routes/reservation.routes.js';
import {
  createAdminFeedbackRouter,
  createPublicFeedbackRouter,
} from './routes/feedback.routes.js';
import { createAdminInventoryRouter } from './routes/inventory.routes.js';
import { createAdminReportsRouter } from './routes/reports.routes.js';
import {
  createPublicNotificationRouter,
  createStaffNotificationRouter,
} from './routes/notification.routes.js';
import {
  createPublicOrderRequestRouter,
  createStaffOrderRequestRouter,
} from './routes/order-request.routes.js';
import { createSyncRouter } from './routes/sync.routes.js';
import { resolveReservationByPublicToken } from './services/reservation.service.js';

export interface AppInstance {
  app: express.Express;
  httpServer: http.Server;
  io: SocketIOServer;
  db: DatabaseSync;
  config: AppConfig;
  close: () => Promise<void>;
}

function parseCookieHeader(cookieHeader: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!cookieHeader) return out;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    const val = decodeURIComponent(part.slice(idx + 1).trim());
    out[key] = val;
  }
  return out;
}

export function createApp(overrides: Partial<AppConfig> = {}): AppInstance {
  const config = loadConfig(overrides);
  const clientDistPath = path.resolve(config.clientDistPath);
  const clientIndexPath = path.join(clientDistPath, 'index.html');

  if (config.isProduction && (!fs.existsSync(clientDistPath) || !fs.existsSync(clientIndexPath))) {
    throw new Error(
      `Invalid production deployment: frontend build index.html not found at ${clientIndexPath}. Run "npm run build" before starting the server in production.`
    );
  }

  fs.mkdirSync(config.uploadDir, { recursive: true });

  const db = openDatabase(config.dbPath);
  try {
    runMigrations(db);
    seedBootstrapData(db, config);
  } catch (err) {
    db.close();
    throw err;
  }

  const app = express();
  app.set('trust proxy', 1);

  app.use(
    helmet({
      crossOriginResourcePolicy: { policy: 'cross-origin' },
    })
  );
  app.use(
    cors({
      origin: config.clientOrigin,
      credentials: true,
    })
  );
  app.use(express.json({ limit: '2mb' }));
  app.use(cookieParser());

  const auth = createAuthMiddleware(db);
  const loginRateLimiter = createLoginRateLimiter(config.isTest);
  const publicRateLimiter = createSensitiveEndpointRateLimiter(config.isTest);

  app.use(auth.attachSession);

  app.use('/api', createHealthRouter(db));
  app.use('/api/auth', createAuthRouter(db, config, auth, loginRateLimiter));
  app.use('/api', createSystemRouter(db, auth));
  app.use('/api/public/tables', createPublicTablesRouter(db));

  const httpServer = http.createServer(app);
  const io = new SocketIOServer(httpServer, {
    cors: {
      origin: config.clientOrigin,
      credentials: true,
    },
  });

  app.use('/api/public', createPublicCustomerRouter(db, io, publicRateLimiter));
  app.use('/api/public', createPublicBillingRouter(db, config, io, publicRateLimiter));
  app.use('/api/public', createPublicReservationRouter(db, io, publicRateLimiter));
  app.use('/api/public', createPublicFeedbackRouter(db, io, publicRateLimiter));
  app.use('/api/public', createPublicNotificationRouter(db));
  app.use('/api/public', createPublicOrderRequestRouter(db, io, publicRateLimiter));
  app.use('/api/sync', createSyncRouter(db));
  app.use('/api/evidence', createEvidenceRouter(db, config));
  app.use('/api/kitchen', createKitchenRouter(db, io, auth));
  app.use('/api/waiter', createWaiterRouter(db, io, auth));
  app.use('/api/waiter', createWaiterReservationRouter(db, io, auth));
  app.use('/api/staff', createStaffNotificationRouter(db, auth));
  app.use('/api/staff', createStaffOrderRequestRouter(db, io, auth));
  app.use('/api/admin', createAdminSettingsRouter(db, config, io, auth));
  app.use('/api/admin', createAdminOrdersRouter(db, io, auth));
  app.use('/api/admin', createAdminBillingRouter(db, config, io, auth));
  app.use('/api/admin', createAdminReservationRouter(db, io, auth));
  app.use('/api/admin', createAdminFeedbackRouter(db, auth));
  app.use('/api/admin', createAdminInventoryRouter(db, io, auth));
  app.use('/api/admin', createAdminReportsRouter(db, io, auth));
  app.use('/api/admin/staff', createAdminStaffRouter(db, auth));
  app.use('/api/admin/tables', createAdminTablesRouter(db, config, auth));
  app.use('/api/admin/menu', createAdminMenuRouter(db, config, io, auth));

  // Serve uploaded assets safely (no directory listing)
  app.use('/uploads', express.static(config.uploadDir, { index: false }));

  // Ensure unmatched API routes return structured 404 JSON rather than falling through to SPA fallback
  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'API route not found' });
  });

  // Serve built client SPA when index.html is verified present
  if (fs.existsSync(clientDistPath) && fs.existsSync(clientIndexPath)) {
    app.use(express.static(clientDistPath));
    app.get('*', (req, res, next) => {
      if (
        req.path === '/api' ||
        req.path.startsWith('/api/') ||
        req.path === '/socket.io' ||
        req.path.startsWith('/socket.io/') ||
        req.path === '/uploads' ||
        req.path.startsWith('/uploads/')
      ) {
        next();
        return;
      }
      res.sendFile(clientIndexPath);
    });
  }

  app.use(createErrorHandler(config.isProduction));

  io.on('connection', (socket) => {
    const cookies = parseCookieHeader(socket.handshake.headers.cookie);
    const rawToken = cookies[SESSION_COOKIE_NAME];
    if (rawToken) {
      const session = resolveSessionFromDb(db, rawToken);
      if (session) {
        socket.join(`role:${session.staff.role}`);
        socket.join(`staff:${session.staff.id}`);
      }
    }

    const customerToken =
      typeof socket.handshake.auth?.customerSessionToken === 'string'
        ? socket.handshake.auth.customerSessionToken
        : null;
    if (customerToken) {
      const custSession = resolveCustomerSessionByToken(db, customerToken);
      if (custSession) {
        socket.join(`customer:${custSession.id}`);
      }
    }

    const reservationToken =
      typeof socket.handshake.auth?.reservationAccessToken === 'string'
        ? socket.handshake.auth.reservationAccessToken
        : null;
    if (reservationToken) {
      const resRec = resolveReservationByPublicToken(db, reservationToken);
      if (resRec) {
        socket.join(`reservation:${resRec.id}`);
      }
    }
  });

  async function close() {
    await new Promise<void>((resolve) => {
      io.close(() => resolve());
    });
    if (httpServer.listening) {
      await new Promise<void>((resolve, reject) => {
        httpServer.close((err) => (err ? reject(err) : resolve()));
      });
    }
    db.close();
  }

  return { app, httpServer, io, db, config, close };
}
