import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApp, type AppInstance } from '../app.js';

// Minimal valid 1x1 PNG buffer (magic bytes + IHDR + IDAT + IEND)
const VALID_PNG_BYTES = Buffer.from(
  '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082',
  'hex'
);

describe('Phase 2 — Core Owner / Admin Dashboard APIs, Security & Audit', () => {
  let instance: AppInstance;
  let tempUploadDir: string;

  beforeEach(() => {
    tempUploadDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rms-phase2-uploads-'));
    instance = createApp({
      dbPath: ':memory:',
      uploadDir: tempUploadDir,
      nodeEnv: 'test',
      isTest: true,
      bootstrapOwnerUsername: 'owner',
      bootstrapOwnerPin: '1234',
    });
  });

  afterEach(async () => {
    await instance.close();
    fs.rmSync(tempUploadDir, { recursive: true, force: true });
  });

  async function loginAs(username: string, pin: string, portal: 'ADMIN' | 'KITCHEN' | 'WAITER' = 'ADMIN') {
    const agent = request.agent(instance.app);
    const res = await agent.post('/api/auth/login').send({ username, pin, portal });
    expect(res.status).toBe(200);
    return agent;
  }

  it('manages restaurant settings, validates inputs, handles safe logo uploads, and enforces RBAC', async () => {
    const ownerAgent = await loginAs('owner', '1234', 'ADMIN');

    // Create a waiter to verify RBAC denial
    const createWaiter = await ownerAgent.post('/api/admin/staff').send({
      username: 'waiter_a',
      fullName: 'Waiter A',
      role: 'WAITER',
      pin: '2222',
    });
    expect(createWaiter.status).toBe(201);

    const waiterAgent = await loginAs('waiter_a', '2222', 'WAITER');
    expect((await waiterAgent.get('/api/admin/settings')).status).toBe(403);
    expect((await waiterAgent.put('/api/admin/settings').send({ restaurantName: 'Hack' })).status).toBe(403);
    expect((await waiterAgent.get('/api/admin/overview')).status).toBe(403);

    // Invalid settings rejected by Zod
    const badSettings = await ownerAgent.put('/api/admin/settings').send({
      restaurantName: '',
      vatPercent: 150,
      serviceChargeEnabled: true,
      serviceChargePercent: 10,
      defaultLanguage: 'en',
    });
    expect(badSettings.status).toBe(400);

    // Valid settings persist in SQLite
    const updated = await ownerAgent.put('/api/admin/settings').send({
      restaurantName: 'Annapurna Heritage Kitchen',
      phone: '+977-1-4400112',
      whatsapp: '+977-9800000001',
      email: 'hello@annapurna.example',
      address: 'Lazimpat, Kathmandu',
      vatPercent: 13,
      serviceChargeEnabled: true,
      serviceChargePercent: 10,
      defaultLanguage: 'ne',
      receiptHeader: 'Namaste!',
      receiptFooter: 'Visit Again',
    });
    expect(updated.status).toBe(200);
    expect(updated.body.restaurantName).toBe('Annapurna Heritage Kitchen');
    expect(updated.body.serviceChargeEnabled).toBe(true);
    expect(updated.body.defaultLanguage).toBe('ne');

    const pub = await request(instance.app).get('/api/public/restaurant');
    expect(pub.status).toBe(200);
    expect(pub.body.restaurantName).toBe('Annapurna Heritage Kitchen');

    // Reject spoofed/unsafe file upload (e.g. SVG/HTML masquerading as PNG)
    const badUpload = await ownerAgent
      .post('/api/admin/settings/logo')
      .attach('logo', Buffer.from('<svg><script>alert(1)</script></svg>'), {
        filename: 'evil.png',
        contentType: 'image/png',
      });
    expect(badUpload.status).toBe(400);

    // Accept valid PNG magic-byte upload and serve it
    const goodUpload = await ownerAgent
      .post('/api/admin/settings/logo')
      .attach('logo', VALID_PNG_BYTES, {
        filename: 'brand.png',
        contentType: 'image/png',
      });
    expect(goodUpload.status).toBe(200);
    expect(goodUpload.body.logoUrl).toMatch(/^\/uploads\/logos\/logo-.*\.png$/);

    const removeLogo = await ownerAgent.delete('/api/admin/settings/logo');
    expect(removeLogo.status).toBe(200);
    expect(removeLogo.body.logoUrl).toBeNull();
  });

  it('enforces staff CRUD, PIN changes, primary owner protection, and admin restrictions', async () => {
    const ownerAgent = await loginAs('owner', '1234', 'ADMIN');

    const listInit = await ownerAgent.get('/api/admin/staff');
    expect(listInit.status).toBe(200);
    const primaryOwner = listInit.body.staff.find((s: { isPrimaryOwner: boolean }) => s.isPrimaryOwner);
    expect(primaryOwner).toBeDefined();
    expect(listInit.body.staff[0].pinHash).toBeUndefined();
    expect(listInit.body.staff[0].pin_hash).toBeUndefined();

    // Owner creates Admin, Secondary Owner, Chef, and Waiter
    const adminRes = await ownerAgent.post('/api/admin/staff').send({
      username: 'manager1',
      fullName: 'Manager One',
      role: 'ADMIN',
      pin: '5555',
    });
    expect(adminRes.status).toBe(201);
    const adminId = adminRes.body.staff.id;

    const owner2Res = await ownerAgent.post('/api/admin/staff').send({
      username: 'coowner',
      fullName: 'Co-Owner',
      role: 'OWNER',
      pin: '6666',
    });
    expect(owner2Res.status).toBe(201);
    const owner2Id = owner2Res.body.staff.id;

    const chefRes = await ownerAgent.post('/api/admin/staff').send({
      username: 'chef1',
      fullName: 'Chef Suman',
      role: 'CHEF',
      pin: '7777',
    });
    expect(chefRes.status).toBe(201);
    const chefId = chefRes.body.staff.id;

    // Secondary owner CANNOT modify primary owner
    const coOwnerAgent = await loginAs('coowner', '6666', 'ADMIN');
    expect(
      (await coOwnerAgent.patch(`/api/admin/staff/${primaryOwner.id}`).send({ isActive: false })).status
    ).toBe(403);

    // Admin CANNOT create OWNER, modify OWNER, disable OWNER, or change OWNER PIN
    const adminAgent = await loginAs('manager1', '5555', 'ADMIN');
    expect(
      (
        await adminAgent.post('/api/admin/staff').send({
          username: 'rogue_owner',
          fullName: 'Rogue',
          role: 'OWNER',
          pin: '9999',
        })
      ).status
    ).toBe(403);

    expect(
      (await adminAgent.patch(`/api/admin/staff/${primaryOwner.id}`).send({ fullName: 'Hacked' })).status
    ).toBe(403);
    expect(
      (await adminAgent.patch(`/api/admin/staff/${owner2Id}`).send({ isActive: false })).status
    ).toBe(403);
    expect(
      (await adminAgent.post(`/api/admin/staff/${primaryOwner.id}/pin`).send({ pin: '0000' })).status
    ).toBe(403);

    // Admin CAN manage CHEF / WAITER accounts and change their PINs
    const chefPatch = await adminAgent.patch(`/api/admin/staff/${chefId}`).send({
      fullName: 'Chef Suman Thapa',
    });
    expect(chefPatch.status).toBe(200);
    expect(chefPatch.body.staff.fullName).toBe('Chef Suman Thapa');

    const chefPinChange = await adminAgent.post(`/api/admin/staff/${chefId}/pin`).send({
      pin: '8888',
    });
    expect(chefPinChange.status).toBe(200);

    // Old PIN fails, new PIN succeeds
    expect(
      (await request(instance.app).post('/api/auth/login').send({ username: 'chef1', pin: '7777' })).status
    ).toBe(401);
    await loginAs('chef1', '8888', 'KITCHEN');

    // Disabling Admin revokes Admin's active session immediately
    const disableAdmin = await ownerAgent.patch(`/api/admin/staff/${adminId}`).send({ isActive: false });
    expect(disableAdmin.status).toBe(200);
    expect((await adminAgent.get('/api/admin/staff')).status).toBe(401);
  });

  it('supports table CRUD, safe merging/separation preserving orders, and unguessable QR lifecycle', async () => {
    const ownerAgent = await loginAs('owner', '1234', 'ADMIN');

    const t1Res = await ownerAgent.post('/api/admin/tables').send({
      tableNumber: '1',
      label: 'Window',
      capacity: 4,
    });
    const t2Res = await ownerAgent.post('/api/admin/tables').send({
      tableNumber: '2',
      label: 'Window',
      capacity: 4,
    });
    const t3Res = await ownerAgent.post('/api/admin/tables').send({
      tableNumber: '3',
      label: 'Patio',
      capacity: 6,
    });
    expect(t1Res.status).toBe(201);
    expect(t2Res.status).toBe(201);
    expect(t3Res.status).toBe(201);

    const t1 = t1Res.body.table;
    const t2 = t2Res.body.table;
    const t3 = t3Res.body.table;

    // Duplicate table number blocked
    expect(
      (await ownerAgent.post('/api/admin/tables').send({ tableNumber: '1', capacity: 2 })).status
    ).toBe(409);

    // QR tokens are unique, unguessable, and do not expose internal table ID
    expect(t1.qrToken).not.toBe(t2.qrToken);
    expect(t1.qrToken).not.toContain(t1.id);
    expect(t1.qrToken.length).toBeGreaterThanOrEqual(24);

    // Tampered numeric / guessable URL does not resolve
    expect((await request(instance.app).get('/api/public/tables/resolve/1')).status).toBe(404);
    expect((await request(instance.app).get(`/api/public/tables/resolve/${t1.id}`)).status).toBe(404);

    // Valid QR resolves to exact table and generates SVG/PNG
    const resolvedT2 = await request(instance.app).get(`/api/public/tables/resolve/${t2.qrToken}`);
    expect(resolvedT2.status).toBe(200);
    expect(resolvedT2.body.tableId).toBe(t2.id);
    expect(resolvedT2.body.tableNumber).toBe('2');

    const qrData = await ownerAgent.get(`/api/admin/tables/${t1.id}/qr?origin=https://menu.example.com`);
    expect(qrData.status).toBe(200);
    expect(qrData.body.svg).toContain('<svg');
    expect(qrData.body.pngDataUrl).toMatch(/^data:image\/png;base64,/);
    expect(qrData.body.targetUrl).toBe(`https://menu.example.com/t/${t1.qrToken}`);

    // Insert an existing active order on Table 2 to prove merge & separation preserve order relationships
    const orderId = crypto.randomUUID();
    const now = new Date().toISOString();
    instance.db
      .prepare(`
        INSERT INTO orders (
          id, order_number, table_id, customer_name, customer_phone, status,
          subtotal, total_amount, created_at, updated_at
        ) VALUES (?, 'ORD-1001', ?, 'Asha Gurung', '9841000000', 'PREPARING', 500, 565, ?, ?)
      `)
      .run(orderId, t2.id, now, now);

    // Invalid self-merge rejected
    expect(
      (
        await ownerAgent.post('/api/admin/tables/merge').send({
          parentTableId: t1.id,
          childTableIds: [t1.id],
        })
      ).status
    ).toBe(400);

    // Merge Table 2 and Table 3 into Table 1
    const mergeRes = await ownerAgent.post('/api/admin/tables/merge').send({
      parentTableId: t1.id,
      childTableIds: [t2.id, t3.id],
    });
    expect(mergeRes.status).toBe(200);

    // Invalid merge of already-merged child Table 2 rejected
    expect(
      (
        await ownerAgent.post('/api/admin/tables/merge').send({
          parentTableId: t3.id,
          childTableIds: [t2.id],
        })
      ).status
    ).toBe(400);

    // Resolving Table 2 QR still works and points effectiveTableNumber to parent Table 1
    const resolvedMerged = await request(instance.app).get(`/api/public/tables/resolve/${t2.qrToken}`);
    expect(resolvedMerged.status).toBe(200);
    expect(resolvedMerged.body.effectiveTableId).toBe(t1.id);
    expect(resolvedMerged.body.effectiveTableNumber).toBe('1');
    expect(resolvedMerged.body.mergedIntoTableNumber).toBe('1');

    // Separate merged tables; Table 2 keeps its active order and restores to OCCUPIED, Table 3 becomes AVAILABLE
    const sepRes = await ownerAgent.post(`/api/admin/tables/${t1.id}/separate`).send({});
    expect(sepRes.status).toBe(200);
    const afterT2 = sepRes.body.tables.find((tb: { id: string }) => tb.id === t2.id);
    const afterT3 = sepRes.body.tables.find((tb: { id: string }) => tb.id === t3.id);
    expect(afterT2.status).toBe('OCCUPIED');
    expect(afterT2.mergedIntoTableId).toBeNull();
    expect(afterT3.status).toBe('AVAILABLE');

    const preservedOrder = instance.db
      .prepare('SELECT table_id, status FROM orders WHERE id = ?')
      .get(orderId) as { table_id: string; status: string };
    expect(preservedOrder.table_id).toBe(t2.id);
    expect(preservedOrder.status).toBe('PREPARING');

    // Deactivating Table 3 blocks its QR resolution
    const deactT3 = await ownerAgent.patch(`/api/admin/tables/${t3.id}`).send({ isActive: false });
    expect(deactT3.status).toBe(200);
    expect((await request(instance.app).get(`/api/public/tables/resolve/${t3.qrToken}`)).status).toBe(403);

    // Regenerating Table 1 QR invalidates old QR token
    const oldT1Token = t1.qrToken;
    const regen = await ownerAgent.post(`/api/admin/tables/${t1.id}/qr/regenerate`);
    expect(regen.status).toBe(200);
    expect(regen.body.table.qrToken).not.toBe(oldT1Token);
    expect((await request(instance.app).get(`/api/public/tables/resolve/${oldT1Token}`)).status).toBe(404);
    expect(
      (await request(instance.app).get(`/api/public/tables/resolve/${regen.body.table.qrToken}`)).status
    ).toBe(200);

    // Verify audit logs recorded key Phase 2 events
    const auditRes = await ownerAgent.get('/api/audit-logs?limit=50');
    expect(auditRes.status).toBe(200);
    const actions = auditRes.body.logs.map((l: { action: string }) => l.action);
    expect(actions).toContain('TABLE_CREATED');
    expect(actions).toContain('TABLES_MERGED');
    expect(actions).toContain('TABLES_SEPARATED');
    expect(actions).toContain('TABLE_DEACTIVATED');
    expect(actions).toContain('TABLE_QR_REGENERATED');

    // Overview reflects live DB state
    const overviewRes = await ownerAgent.get('/api/admin/overview');
    expect(overviewRes.status).toBe(200);
    expect(overviewRes.body.totalOrders).toBe(1);
    expect(overviewRes.body.activeOrders).toBe(1);
    expect(overviewRes.body.totalActiveTables).toBe(2);
  });
});
