import { Router } from 'express';
import type { DatabaseSync } from 'node:sqlite';

export function createHealthRouter(db: DatabaseSync) {
  const router = Router();

  router.get('/health', (_req, res) => {
    const row = db.prepare('SELECT 1 AS ok').get() as { ok: number } | undefined;
    const settings = db
      .prepare('SELECT restaurant_name, default_language FROM restaurant_settings WHERE id = ?')
      .get('default') as { restaurant_name: string; default_language: string } | undefined;

    res.json({
      status: row?.ok === 1 ? 'ok' : 'error',
      timestamp: new Date().toISOString(),
      restaurantName: settings?.restaurant_name ?? 'Our Restaurant',
      defaultLanguage: settings?.default_language ?? 'en',
    });
  });

  return router;
}
