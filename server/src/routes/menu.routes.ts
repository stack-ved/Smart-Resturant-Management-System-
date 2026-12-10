import crypto from 'node:crypto';
import { Router } from 'express';
import type { DatabaseSync } from 'node:sqlite';
import type { Server as SocketIOServer } from 'socket.io';
import {
  CreateCategorySchema,
  ReorderCategoriesSchema,
  SaveMenuItemSchema,
  UpdateCategorySchema,
  UpdateMenuItemSchema,
  type FoodCategory,
  type MenuItem,
  type MenuItemAddon,
  type MenuItemSize,
  type SpiceLevel,
} from '@rms/shared';
import type { AppConfig } from '../config/env.js';
import type { AuthenticatedRequest } from '../middleware/auth.js';
import { recordAuditLog } from '../services/audit.service.js';
import { bumpMenuVersion } from '../services/idempotency.service.js';
import {
  deleteUploadedAssetIfLocal,
  imageMemoryUpload,
  saveValidatedImage,
} from '../security/upload.js';

function parseSpiceLevels(raw: unknown): SpiceLevel[] {
  try {
    const arr = JSON.parse(String(raw ?? '[]'));
    if (Array.isArray(arr)) {
      return arr.filter((v): v is SpiceLevel =>
        v === 'MILD' || v === 'MEDIUM' || v === 'HOT' || v === 'EXTRA_HOT'
      );
    }
  } catch {
    // ignore malformed json
  }
  return ['MILD', 'MEDIUM', 'HOT'];
}

export function listCategoriesFromDb(db: DatabaseSync, activeOnly = false): FoodCategory[] {
  const sql = `
    SELECT
      c.*,
      (SELECT COUNT(*) FROM menu_items m WHERE m.category_id = c.id AND m.is_active = 1) AS item_count
    FROM food_categories c
    ${activeOnly ? 'WHERE c.is_active = 1' : ''}
    ORDER BY c.sort_order ASC, c.name_en ASC
  `;
  const rows = db.prepare(sql).all() as Array<Record<string, unknown>>;
  return rows.map((r) => ({
    id: String(r.id),
    nameEn: String(r.name_en),
    nameNe: String(r.name_ne ?? ''),
    descriptionEn: String(r.description_en ?? ''),
    descriptionNe: String(r.description_ne ?? ''),
    imageUrl: r.image_url ? String(r.image_url) : null,
    sortOrder: Number(r.sort_order ?? 0),
    isActive: Number(r.is_active) === 1,
    itemCount: Number(r.item_count ?? 0),
    createdAt: String(r.created_at),
    updatedAt: String(r.updated_at),
  }));
}

export function listMenuItemsFromDb(
  db: DatabaseSync,
  options: { includeArchived?: boolean; publicOnly?: boolean } = {}
): MenuItem[] {
  const whereClauses: string[] = [];
  if (!options.includeArchived) {
    whereClauses.push('m.is_active = 1');
  }
  if (options.publicOnly) {
    whereClauses.push('c.is_active = 1');
  }
  const whereSql = whereClauses.length > 0 ? `WHERE ${whereClauses.join(' AND ')}` : '';

  const itemRows = db
    .prepare(`
      SELECT m.*, c.name_en AS category_name_en, c.name_ne AS category_name_ne
      FROM menu_items m
      JOIN food_categories c ON c.id = m.category_id
      ${whereSql}
      ORDER BY c.sort_order ASC, m.sort_order ASC, m.name_en ASC
    `)
    .all() as Array<Record<string, unknown>>;

  if (itemRows.length === 0) {
    return [];
  }

  const sizeRows = db
    .prepare('SELECT * FROM menu_item_sizes ORDER BY is_default DESC, price_delta ASC, name_en ASC')
    .all() as Array<Record<string, unknown>>;
  const addonRows = db
    .prepare('SELECT * FROM menu_item_addons ORDER BY group_name_en ASC, price ASC, name_en ASC')
    .all() as Array<Record<string, unknown>>;

  const sizesByItem = new Map<string, MenuItemSize[]>();
  for (const s of sizeRows) {
    const itemId = String(s.menu_item_id);
    const list = sizesByItem.get(itemId) ?? [];
    list.push({
      id: String(s.id),
      menuItemId: itemId,
      nameEn: String(s.name_en),
      nameNe: String(s.name_ne ?? ''),
      priceDelta: Number(s.price_delta ?? 0),
      isDefault: Number(s.is_default) === 1,
    });
    sizesByItem.set(itemId, list);
  }

  const addonsByItem = new Map<string, MenuItemAddon[]>();
  for (const a of addonRows) {
    const itemId = String(a.menu_item_id);
    if (options.publicOnly && Number(a.is_available) !== 1) {
      continue;
    }
    const list = addonsByItem.get(itemId) ?? [];
    list.push({
      id: String(a.id),
      menuItemId: itemId,
      groupNameEn: String(a.group_name_en ?? 'Add-ons'),
      groupNameNe: String(a.group_name_ne ?? 'थप सामग्री'),
      nameEn: String(a.name_en),
      nameNe: String(a.name_ne ?? ''),
      price: Number(a.price ?? 0),
      isAvailable: Number(a.is_available) === 1,
    });
    addonsByItem.set(itemId, list);
  }

  return itemRows.map((r) => {
    const id = String(r.id);
    return {
      id,
      categoryId: String(r.category_id),
      categoryNameEn: String(r.category_name_en ?? ''),
      categoryNameNe: String(r.category_name_ne ?? ''),
      nameEn: String(r.name_en),
      nameNe: String(r.name_ne ?? ''),
      descriptionEn: String(r.description_en ?? ''),
      descriptionNe: String(r.description_ne ?? ''),
      basePrice: Number(r.base_price),
      imageUrl: r.image_url ? String(r.image_url) : null,
      prepTimeMinutes: Number(r.prep_time_minutes ?? 15),
      spiceEnabled: Number(r.spice_enabled ?? 1) === 1,
      allowedSpiceLevels: parseSpiceLevels(r.allowed_spice_levels),
      isAvailable: Number(r.is_available) === 1,
      isActive: Number(r.is_active) === 1,
      sortOrder: Number(r.sort_order ?? 0),
      sizes: sizesByItem.get(id) ?? [],
      addons: addonsByItem.get(id) ?? [],
      createdAt: String(r.created_at),
      updatedAt: String(r.updated_at),
    };
  });
}

function getSingleMenuItem(db: DatabaseSync, id: string): MenuItem | null {
  return listMenuItemsFromDb(db, { includeArchived: true }).find((m) => m.id === id) ?? null;
}

export function createAdminMenuRouter(
  db: DatabaseSync,
  config: AppConfig,
  io: SocketIOServer,
  auth: {
    requireRole: ReturnType<typeof import('../middleware/auth.js').createAuthMiddleware>['requireRole'];
    requirePermission: ReturnType<typeof import('../middleware/auth.js').createAuthMiddleware>['requirePermission'];
  }
) {
  const router = Router();

  router.post(
    '/upload-image',
    auth.requireRole('OWNER', 'ADMIN'),
    auth.requirePermission('menu.manage'),
    (req, res, next) => {
      imageMemoryUpload.single('image')(req, res, (err) => {
        if (err) {
          res.status(400).json({ error: err.message || 'Invalid image upload' });
          return;
        }
        next();
      });
    },
    (req: AuthenticatedRequest, res) => {
      if (!req.file || !req.file.buffer) {
        res.status(400).json({ error: 'Image file is required (PNG, JPEG, or WebP, max 3MB)' });
        return;
      }
      const subdir = req.query.type === 'categories' ? 'categories' : 'menu';
      const saved = saveValidatedImage(config.uploadDir, subdir, req.file.buffer);
      if (!saved) {
        res.status(400).json({
          error: 'Unsupported or unsafe file format. Only valid PNG, JPEG, or WebP images are allowed.',
        });
        return;
      }
      recordAuditLog(db, {
        actorStaffId: req.session!.staff.id,
        actorRole: req.session!.staff.role,
        action: 'MENU_IMAGE_UPLOADED',
        entityType: 'menu_image',
        details: { imageUrl: saved.relativeUrl, format: saved.format },
        ipAddress: req.ip ?? null,
      });
      res.status(201).json({ imageUrl: saved.relativeUrl });
    }
  );

  // --- Categories ---
  router.get(
    '/categories',
    auth.requireRole('OWNER', 'ADMIN'),
    auth.requirePermission('menu.read'),
    (_req, res) => {
      res.json({ categories: listCategoriesFromDb(db) });
    }
  );

  router.post(
    '/categories',
    auth.requireRole('OWNER', 'ADMIN'),
    auth.requirePermission('menu.manage'),
    (req: AuthenticatedRequest, res) => {
      const parsed = CreateCategorySchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid category data', details: parsed.error.flatten() });
        return;
      }

      const d = parsed.data;
      const id = crypto.randomUUID();
      const now = new Date().toISOString();

      db.prepare(`
        INSERT INTO food_categories (
          id, name_en, name_ne, description_en, description_ne, image_url, sort_order, is_active, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        id,
        d.nameEn,
        d.nameNe,
        d.descriptionEn,
        d.descriptionNe,
        d.imageUrl ?? null,
        d.sortOrder,
        d.isActive ? 1 : 0,
        now,
        now
      );

      const category = listCategoriesFromDb(db).find((c) => c.id === id)!;
      recordAuditLog(db, {
        actorStaffId: req.session!.staff.id,
        actorRole: req.session!.staff.role,
        action: 'CATEGORY_CREATED',
        entityType: 'food_category',
        entityId: id,
        details: { nameEn: d.nameEn },
        ipAddress: req.ip ?? null,
      });
      bumpMenuVersion(db);
      io.emit('menu:updated', { type: 'category', id });
      res.status(201).json({ category });
    }
  );

  router.patch(
    '/categories/:id',
    auth.requireRole('OWNER', 'ADMIN'),
    auth.requirePermission('menu.manage'),
    (req: AuthenticatedRequest, res) => {
      const parsed = UpdateCategorySchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid category update', details: parsed.error.flatten() });
        return;
      }

      const id = String(req.params.id);
      const existing = listCategoriesFromDb(db).find((c) => c.id === id);
      if (!existing) {
        res.status(404).json({ error: 'Category not found' });
        return;
      }

      const d = parsed.data;
      const now = new Date().toISOString();
      const nextImageUrl = d.imageUrl !== undefined ? d.imageUrl : existing.imageUrl;

      db.prepare(`
        UPDATE food_categories
        SET name_en = ?, name_ne = ?, description_en = ?, description_ne = ?,
            image_url = ?, sort_order = ?, is_active = ?, updated_at = ?
        WHERE id = ?
      `).run(
        d.nameEn ?? existing.nameEn,
        d.nameNe ?? existing.nameNe,
        d.descriptionEn ?? existing.descriptionEn,
        d.descriptionNe ?? existing.descriptionNe,
        nextImageUrl,
        d.sortOrder ?? existing.sortOrder,
        d.isActive !== undefined ? (d.isActive ? 1 : 0) : existing.isActive ? 1 : 0,
        now,
        id
      );

      if (d.imageUrl !== undefined && existing.imageUrl && d.imageUrl !== existing.imageUrl) {
        deleteUploadedAssetIfLocal(config.uploadDir, existing.imageUrl);
      }

      const category = listCategoriesFromDb(db).find((c) => c.id === id)!;
      recordAuditLog(db, {
        actorStaffId: req.session!.staff.id,
        actorRole: req.session!.staff.role,
        action: 'CATEGORY_UPDATED',
        entityType: 'food_category',
        entityId: id,
        details: { nameEn: category.nameEn, isActive: category.isActive },
        ipAddress: req.ip ?? null,
      });
      bumpMenuVersion(db);
      io.emit('menu:updated', { type: 'category', id });
      res.json({ category });
    }
  );

  router.post(
    '/categories/reorder',
    auth.requireRole('OWNER', 'ADMIN'),
    auth.requirePermission('menu.manage'),
    (req: AuthenticatedRequest, res) => {
      const parsed = ReorderCategoriesSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid reorder payload' });
        return;
      }

      const now = new Date().toISOString();
      db.exec('BEGIN IMMEDIATE;');
      try {
        const stmt = db.prepare('UPDATE food_categories SET sort_order = ?, updated_at = ? WHERE id = ?');
        parsed.data.orderedIds.forEach((catId, index) => {
          stmt.run(index, now, catId);
        });
        db.exec('COMMIT;');
      } catch (err) {
        db.exec('ROLLBACK;');
        throw err;
      }

      bumpMenuVersion(db);
      io.emit('menu:updated', { type: 'category_reorder' });
      res.json({ categories: listCategoriesFromDb(db) });
    }
  );

  router.delete(
    '/categories/:id',
    auth.requireRole('OWNER', 'ADMIN'),
    auth.requirePermission('menu.manage'),
    (req: AuthenticatedRequest, res) => {
      const id = String(req.params.id);
      const existing = listCategoriesFromDb(db).find((c) => c.id === id);
      if (!existing) {
        res.status(404).json({ error: 'Category not found' });
        return;
      }

      const usage = db
        .prepare('SELECT COUNT(*) AS cnt FROM menu_items WHERE category_id = ?')
        .get(id) as { cnt: number };

      if (Number(usage.cnt) > 0) {
        res.status(409).json({
          error:
            'Cannot delete a category that still contains food items (including archived items). Deactivate it or move its items first.',
        });
        return;
      }

      db.prepare('DELETE FROM food_categories WHERE id = ?').run(id);
      if (existing.imageUrl) {
        deleteUploadedAssetIfLocal(config.uploadDir, existing.imageUrl);
      }

      recordAuditLog(db, {
        actorStaffId: req.session!.staff.id,
        actorRole: req.session!.staff.role,
        action: 'CATEGORY_DELETED',
        entityType: 'food_category',
        entityId: id,
        details: { nameEn: existing.nameEn },
        ipAddress: req.ip ?? null,
      });
      bumpMenuVersion(db);
      io.emit('menu:updated', { type: 'category_deleted', id });
      res.json({ deleted: true });
    }
  );

  // --- Menu Items ---
  router.get(
    '/items',
    auth.requireRole('OWNER', 'ADMIN'),
    auth.requirePermission('menu.read'),
    (req, res) => {
      const includeArchived = req.query.includeArchived === '1';
      res.json({ items: listMenuItemsFromDb(db, { includeArchived }) });
    }
  );

  router.post(
    '/items',
    auth.requireRole('OWNER', 'ADMIN'),
    auth.requirePermission('menu.manage'),
    (req: AuthenticatedRequest, res) => {
      const parsed = SaveMenuItemSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid food item data', details: parsed.error.flatten() });
        return;
      }

      const d = parsed.data;
      const category = db
        .prepare('SELECT id FROM food_categories WHERE id = ? LIMIT 1')
        .get(d.categoryId) as { id: string } | undefined;
      if (!category) {
        res.status(404).json({ error: 'Selected category does not exist' });
        return;
      }

      const itemId = crypto.randomUUID();
      const now = new Date().toISOString();

      db.exec('BEGIN IMMEDIATE;');
      try {
        db.prepare(`
          INSERT INTO menu_items (
            id, category_id, name_en, name_ne, description_en, description_ne,
            base_price, image_url, prep_time_minutes, spice_enabled, allowed_spice_levels,
            is_available, is_active, sort_order, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(
          itemId,
          d.categoryId,
          d.nameEn,
          d.nameNe,
          d.descriptionEn,
          d.descriptionNe,
          d.basePrice,
          d.imageUrl ?? null,
          d.prepTimeMinutes,
          d.spiceEnabled ? 1 : 0,
          JSON.stringify(d.allowedSpiceLevels),
          d.isAvailable ? 1 : 0,
          d.isActive ? 1 : 0,
          d.sortOrder,
          now,
          now
        );

        const sizeStmt = db.prepare(`
          INSERT INTO menu_item_sizes (id, menu_item_id, name_en, name_ne, price_delta, is_default)
          VALUES (?, ?, ?, ?, ?, ?)
        `);
        d.sizes.forEach((sz, idx) => {
          const isDef = sz.isDefault || (idx === 0 && !d.sizes.some((s) => s.isDefault));
          sizeStmt.run(crypto.randomUUID(), itemId, sz.nameEn, sz.nameNe, sz.priceDelta, isDef ? 1 : 0);
        });

        const addonStmt = db.prepare(`
          INSERT INTO menu_item_addons (id, menu_item_id, group_name_en, group_name_ne, name_en, name_ne, price, is_available)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        `);
        for (const ad of d.addons) {
          addonStmt.run(
            crypto.randomUUID(),
            itemId,
            ad.groupNameEn,
            ad.groupNameNe,
            ad.nameEn,
            ad.nameNe,
            ad.price,
            ad.isAvailable ? 1 : 0
          );
        }

        db.exec('COMMIT;');
      } catch (err) {
        db.exec('ROLLBACK;');
        throw err;
      }

      const item = getSingleMenuItem(db, itemId)!;
      recordAuditLog(db, {
        actorStaffId: req.session!.staff.id,
        actorRole: req.session!.staff.role,
        action: 'MENU_ITEM_CREATED',
        entityType: 'menu_item',
        entityId: itemId,
        details: { nameEn: item.nameEn, basePrice: item.basePrice, categoryId: item.categoryId },
        ipAddress: req.ip ?? null,
      });
      bumpMenuVersion(db);
      io.emit('menu:updated', { type: 'item_created', id: itemId });
      res.status(201).json({ item });
    }
  );

  router.put(
    '/items/:id',
    auth.requireRole('OWNER', 'ADMIN'),
    auth.requirePermission('menu.manage'),
    (req: AuthenticatedRequest, res) => {
      const parsed = SaveMenuItemSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid food item data', details: parsed.error.flatten() });
        return;
      }

      const itemId = String(req.params.id);
      const existing = getSingleMenuItem(db, itemId);
      if (!existing) {
        res.status(404).json({ error: 'Food item not found' });
        return;
      }

      const d = parsed.data;
      const category = db
        .prepare('SELECT id FROM food_categories WHERE id = ? LIMIT 1')
        .get(d.categoryId) as { id: string } | undefined;
      if (!category) {
        res.status(404).json({ error: 'Selected category does not exist' });
        return;
      }

      const now = new Date().toISOString();
      const nextImageUrl = d.imageUrl !== undefined ? d.imageUrl : existing.imageUrl;

      db.exec('BEGIN IMMEDIATE;');
      try {
        db.prepare(`
          UPDATE menu_items
          SET category_id = ?, name_en = ?, name_ne = ?, description_en = ?, description_ne = ?,
              base_price = ?, image_url = ?, prep_time_minutes = ?, spice_enabled = ?,
              allowed_spice_levels = ?, is_available = ?, is_active = ?, sort_order = ?, updated_at = ?
          WHERE id = ?
        `).run(
          d.categoryId,
          d.nameEn,
          d.nameNe,
          d.descriptionEn,
          d.descriptionNe,
          d.basePrice,
          nextImageUrl,
          d.prepTimeMinutes,
          d.spiceEnabled ? 1 : 0,
          JSON.stringify(d.allowedSpiceLevels),
          d.isAvailable ? 1 : 0,
          d.isActive ? 1 : 0,
          d.sortOrder,
          now,
          itemId
        );

        db.prepare('DELETE FROM menu_item_sizes WHERE menu_item_id = ?').run(itemId);
        const sizeStmt = db.prepare(`
          INSERT INTO menu_item_sizes (id, menu_item_id, name_en, name_ne, price_delta, is_default)
          VALUES (?, ?, ?, ?, ?, ?)
        `);
        d.sizes.forEach((sz, idx) => {
          const isDef = sz.isDefault || (idx === 0 && !d.sizes.some((s) => s.isDefault));
          sizeStmt.run(sz.id ?? crypto.randomUUID(), itemId, sz.nameEn, sz.nameNe, sz.priceDelta, isDef ? 1 : 0);
        });

        db.prepare('DELETE FROM menu_item_addons WHERE menu_item_id = ?').run(itemId);
        const addonStmt = db.prepare(`
          INSERT INTO menu_item_addons (id, menu_item_id, group_name_en, group_name_ne, name_en, name_ne, price, is_available)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        `);
        for (const ad of d.addons) {
          addonStmt.run(
            ad.id ?? crypto.randomUUID(),
            itemId,
            ad.groupNameEn,
            ad.groupNameNe,
            ad.nameEn,
            ad.nameNe,
            ad.price,
            ad.isAvailable ? 1 : 0
          );
        }

        db.exec('COMMIT;');
      } catch (err) {
        db.exec('ROLLBACK;');
        throw err;
      }

      if (d.imageUrl !== undefined && existing.imageUrl && d.imageUrl !== existing.imageUrl) {
        deleteUploadedAssetIfLocal(config.uploadDir, existing.imageUrl);
      }

      const item = getSingleMenuItem(db, itemId)!;
      recordAuditLog(db, {
        actorStaffId: req.session!.staff.id,
        actorRole: req.session!.staff.role,
        action: 'MENU_ITEM_UPDATED',
        entityType: 'menu_item',
        entityId: itemId,
        details: { nameEn: item.nameEn, basePrice: item.basePrice, isAvailable: item.isAvailable },
        ipAddress: req.ip ?? null,
      });
      bumpMenuVersion(db);
      io.emit('menu:updated', { type: 'item_updated', id: itemId });
      res.json({ item });
    }
  );

  router.patch(
    '/items/:id/availability',
    auth.requireRole('OWNER', 'ADMIN'),
    auth.requirePermission('menu.manage'),
    (req: AuthenticatedRequest, res) => {
      const parsed = UpdateMenuItemSchema.pick({ isAvailable: true }).safeParse(req.body);
      if (!parsed.success || parsed.data.isAvailable === undefined) {
        res.status(400).json({ error: 'isAvailable boolean is required' });
        return;
      }

      const itemId = String(req.params.id);
      const existing = getSingleMenuItem(db, itemId);
      if (!existing) {
        res.status(404).json({ error: 'Food item not found' });
        return;
      }

      const now = new Date().toISOString();
      db.prepare('UPDATE menu_items SET is_available = ?, updated_at = ? WHERE id = ?').run(
        parsed.data.isAvailable ? 1 : 0,
        now,
        itemId
      );

      const item = getSingleMenuItem(db, itemId)!;
      recordAuditLog(db, {
        actorStaffId: req.session!.staff.id,
        actorRole: req.session!.staff.role,
        action: parsed.data.isAvailable ? 'MENU_ITEM_MARKED_AVAILABLE' : 'MENU_ITEM_MARKED_UNAVAILABLE',
        entityType: 'menu_item',
        entityId: itemId,
        details: { nameEn: item.nameEn },
        ipAddress: req.ip ?? null,
      });
      bumpMenuVersion(db);
      io.emit('menu:updated', { type: 'item_availability', id: itemId, isAvailable: item.isAvailable });
      res.json({ item });
    }
  );

  router.delete(
    '/items/:id',
    auth.requireRole('OWNER', 'ADMIN'),
    auth.requirePermission('menu.manage'),
    (req: AuthenticatedRequest, res) => {
      const itemId = String(req.params.id);
      const existing = getSingleMenuItem(db, itemId);
      if (!existing) {
        res.status(404).json({ error: 'Food item not found' });
        return;
      }

      const orderRef = db
        .prepare('SELECT COUNT(*) AS cnt FROM order_items WHERE menu_item_id = ?')
        .get(itemId) as { cnt: number };

      if (Number(orderRef.cnt) > 0) {
        const now = new Date().toISOString();
        db.prepare(
          'UPDATE menu_items SET is_active = 0, is_available = 0, updated_at = ? WHERE id = ?'
        ).run(now, itemId);

        recordAuditLog(db, {
          actorStaffId: req.session!.staff.id,
          actorRole: req.session!.staff.role,
          action: 'MENU_ITEM_ARCHIVED',
          entityType: 'menu_item',
          entityId: itemId,
          details: { nameEn: existing.nameEn, reason: 'HISTORICAL_ORDER_REFERENCES' },
          ipAddress: req.ip ?? null,
        });
        bumpMenuVersion(db);
        io.emit('menu:updated', { type: 'item_archived', id: itemId });
        res.json({ archived: true, deleted: false, item: getSingleMenuItem(db, itemId) });
        return;
      }

      db.prepare('DELETE FROM menu_items WHERE id = ?').run(itemId);
      if (existing.imageUrl) {
        deleteUploadedAssetIfLocal(config.uploadDir, existing.imageUrl);
      }

      recordAuditLog(db, {
        actorStaffId: req.session!.staff.id,
        actorRole: req.session!.staff.role,
        action: 'MENU_ITEM_DELETED',
        entityType: 'menu_item',
        entityId: itemId,
        details: { nameEn: existing.nameEn },
        ipAddress: req.ip ?? null,
      });
      bumpMenuVersion(db);
      io.emit('menu:updated', { type: 'item_deleted', id: itemId });
      res.json({ archived: false, deleted: true });
    }
  );

  return router;
}
