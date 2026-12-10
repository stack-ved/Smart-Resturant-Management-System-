import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApp, type AppInstance } from '../app.js';

describe('Phase 8 — Offline-First Sync, Idempotency, Conflicts & Security', () => {
  let instance: AppInstance;
  let tempRootDir: string;
  let tempUploadDir: string;

  beforeEach(() => {
    tempRootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rms-phase8-'));
    tempUploadDir = path.join(tempRootDir, 'uploads');
    fs.mkdirSync(tempUploadDir, { recursive: true });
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
    fs.rmSync(tempRootDir, { recursive: true, force: true });
  });

  async function loginAs(username: string, pin: string, portal: 'ADMIN' | 'KITCHEN' | 'WAITER') {
    const agent = request.agent(instance.app);
    const res = await agent.post('/api/auth/login').send({ username, pin, portal });
    expect(res.status).toBe(200);
    return { agent, staff: res.body.staff };
  }

  async function seedEnvironment() {
    const { agent: ownerAgent, staff: ownerStaff } = await loginAs('owner', '1234', 'ADMIN');

    await ownerAgent.put('/api/admin/settings').send({
      restaurantName: 'Himalayan Offline Bistro',
      address: 'Kathmandu',
      phone: '9800000000',
      whatsapp: '9800000000',
      email: 'info@example.com',
      vatPercent: 13,
      serviceChargeEnabled: true,
      serviceChargePercent: 10,
      defaultLanguage: 'en',
      receiptHeader: 'Welcome',
      receiptFooter: 'Thank you',
    });

    const chef1Res = await ownerAgent.post('/api/admin/staff').send({
      username: 'chef1',
      fullName: 'Chef Hari',
      role: 'CHEF',
      pin: '3333',
    });
    const chef2Res = await ownerAgent.post('/api/admin/staff').send({
      username: 'chef2',
      fullName: 'Chef Sita',
      role: 'CHEF',
      pin: '4444',
    });
    const waiterRes = await ownerAgent.post('/api/admin/staff').send({
      username: 'waiter1',
      fullName: 'Waiter Ram',
      role: 'WAITER',
      pin: '5555',
    });

    const t1Res = await ownerAgent.post('/api/admin/tables').send({
      tableNumber: 'T1',
      label: 'Window',
      capacity: 4,
    });
    const qrToken = t1Res.body.table.qrToken as string;

    const catRes = await ownerAgent.post('/api/admin/menu/categories').send({ nameEn: 'Mains' });
    const momoRes = await ownerAgent.post('/api/admin/menu/items').send({
      categoryId: catRes.body.category.id,
      nameEn: 'Steam Momo',
      nameNe: 'मम',
      basePrice: 250,
      prepTimeMinutes: 15,
      isAvailable: true,
      spiceEnabled: true,
      allowedSpiceLevels: ['MILD', 'MEDIUM', 'HOT'],
    });

    const ingRes = await ownerAgent.post('/api/admin/inventory/ingredients').send({
      nameEn: 'Chicken Mince',
      nameNe: 'कुखुराको किमा',
      unit: 'kg',
      currentQuantity: 20,
      minThreshold: 5,
      isActive: true,
    });

    return {
      ownerAgent,
      ownerStaff,
      chef1: chef1Res.body.staff,
      chef2: chef2Res.body.staff,
      waiter: waiterRes.body.staff,
      table1: t1Res.body.table,
      qrToken,
      category: catRes.body.category,
      momo: momoRes.body.item,
      ingredient: ingRes.body.ingredient,
    };
  }

  it('tracks menuVersion increments and enforces customer order idempotency & cross-session guard', async () => {
    const env = await seedEnvironment();

    const menu1 = await request(instance.app).get('/api/public/menu');
    expect(menu1.status).toBe(200);
    const v1 = menu1.body.menuVersion;
    expect(v1).toBeGreaterThanOrEqual(1);

    // Update menu item price -> bumps menuVersion
    const upd = await env.ownerAgent.put(`/api/admin/menu/items/${env.momo.id}`).send({
      categoryId: env.category.id,
      nameEn: 'Steam Momo',
      nameNe: 'मम',
      basePrice: 280,
      prepTimeMinutes: 15,
      isAvailable: true,
      spiceEnabled: true,
      allowedSpiceLevels: ['MILD', 'MEDIUM', 'HOT'],
    });
    expect(upd.status).toBe(200);

    const menu2 = await request(instance.app).get('/api/public/menu');
    expect(menu2.body.menuVersion).toBeGreaterThan(v1);

    // Create two isolated guest sessions at Table 1
    const s1 = await request(instance.app)
      .post('/api/public/customer-sessions')
      .send({ qrToken: env.qrToken, language: 'en' });
    const s2 = await request(instance.app)
      .post('/api/public/customer-sessions')
      .send({ qrToken: env.qrToken, language: 'en' });
    const token1 = s1.body.sessionToken as string;
    const token2 = s2.body.sessionToken as string;

    const mutId = crypto.randomUUID();
    const orderPayload = {
      clientMutationId: mutId,
      expectedMenuVersion: menu2.body.menuVersion,
      expectedItems: [
        {
          menuItemId: env.momo.id,
          expectedUnitPrice: 280,
          expectedAddonsTotal: 0,
          expectedLineTotal: 560,
        },
      ],
      customerName: 'Guest A',
      customerPhone: '9800000001',
      items: [
        {
          menuItemId: env.momo.id,
          sizeId: null,
          spiceLevel: 'MEDIUM',
          addonIds: [],
          quantity: 2,
          specialInstructions: '',
        },
      ],
    };

    const first = await request(instance.app)
      .post('/api/public/orders')
      .set('X-Customer-Session', token1)
      .send(orderPayload);
    expect(first.status).toBe(201);
    expect(first.body.duplicate).toBe(false);

    // Retry with same clientMutationId -> idempotent replay
    const replay = await request(instance.app)
      .post('/api/public/orders')
      .set('X-Customer-Session', token1)
      .send(orderPayload);
    expect(replay.status).toBe(200);
    expect(replay.body.duplicate).toBe(true);
    expect(replay.body.order.id).toBe(first.body.order.id);
    expect(replay.body.order.orderNumber).toBe(first.body.order.orderNumber);

    // Different customer session trying to reuse same clientMutationId -> 409 DUPLICATE_CONFLICT
    const crossSession = await request(instance.app)
      .post('/api/public/orders')
      .set('X-Customer-Session', token2)
      .send(orderPayload);
    expect(crossSession.status).toBe(409);
    expect(crossSession.body.conflict.conflictType).toBe('DUPLICATE_CONFLICT');
  });

  it('detects MENU_PRICE_CHANGED and MENU_ITEM_UNAVAILABLE offline order conflicts without silent writes', async () => {
    const env = await seedEnvironment();

    const s1 = await request(instance.app)
      .post('/api/public/customer-sessions')
      .send({ qrToken: env.qrToken, language: 'en' });
    const token1 = s1.body.sessionToken as string;

    // Price changed while customer was offline (client cached 250, server now 320)
    await env.ownerAgent.put(`/api/admin/menu/items/${env.momo.id}`).send({
      categoryId: env.category.id,
      nameEn: 'Steam Momo',
      nameNe: 'मम',
      basePrice: 320,
      prepTimeMinutes: 15,
      isAvailable: true,
      spiceEnabled: true,
      allowedSpiceLevels: ['MILD', 'MEDIUM', 'HOT'],
    });

    const priceConflictMutId = crypto.randomUUID();
    const priceConflictRes = await request(instance.app)
      .post('/api/public/orders')
      .set('X-Customer-Session', token1)
      .send({
        clientMutationId: priceConflictMutId,
        expectedMenuVersion: 1,
        expectedItems: [
          {
            menuItemId: env.momo.id,
            expectedUnitPrice: 250,
            expectedAddonsTotal: 0,
            expectedLineTotal: 250,
          },
        ],
        customerName: 'Offline Guest',
        customerPhone: '9800000011',
        items: [
          {
            menuItemId: env.momo.id,
            sizeId: null,
            spiceLevel: 'MILD',
            addonIds: [],
            quantity: 1,
            specialInstructions: '',
          },
        ],
      });

    expect(priceConflictRes.status).toBe(409);
    expect(priceConflictRes.body.conflict.conflictType).toBe('MENU_PRICE_CHANGED');
    expect(priceConflictRes.body.conflict.authoritativeState.currentUnitPrice).toBe(320);

    // Verify conflict persisted in offline_sync_records
    const syncRec = instance.db
      .prepare('SELECT status, conflict_reason FROM offline_sync_records WHERE client_mutation_id = ?')
      .get(priceConflictMutId) as { status: string; conflict_reason: string } | undefined;
    expect(syncRec?.status).toBe('CONFLICT');
    expect(syncRec?.conflict_reason).toBe('MENU_PRICE_CHANGED');

    // Mark item unavailable while offline -> MENU_ITEM_UNAVAILABLE
    await env.ownerAgent.patch(`/api/admin/menu/items/${env.momo.id}/availability`).send({
      isAvailable: false,
    });

    const unavailMutId = crypto.randomUUID();
    const unavailRes = await request(instance.app)
      .post('/api/public/orders')
      .set('X-Customer-Session', token1)
      .send({
        clientMutationId: unavailMutId,
        expectedMenuVersion: 1,
        expectedItems: [
          {
            menuItemId: env.momo.id,
            expectedUnitPrice: 320,
            expectedAddonsTotal: 0,
            expectedLineTotal: 320,
          },
        ],
        customerName: 'Offline Guest',
        customerPhone: '9800000011',
        items: [
          {
            menuItemId: env.momo.id,
            sizeId: null,
            spiceLevel: 'MILD',
            addonIds: [],
            quantity: 1,
            specialInstructions: '',
          },
        ],
      });

    expect(unavailRes.status).toBe(409);
    expect(unavailRes.body.conflict.conflictType).toBe('MENU_ITEM_UNAVAILABLE');

    // No orders were created by conflicting attempts
    const ordersList = await request(instance.app)
      .get('/api/public/orders')
      .set('X-Customer-Session', token1);
    expect(ordersList.body.orders).toHaveLength(0);
  });

  it('enforces Kitchen and Waiter idempotency, optimistic version conflicts, and audit conflict resolution', async () => {
    const env = await seedEnvironment();
    const { agent: waiterAgent } = await loginAs('waiter1', '5555', 'WAITER');
    const { agent: chef1Agent } = await loginAs('chef1', '3333', 'KITCHEN');
    const { agent: chef2Agent } = await loginAs('chef2', '4444', 'KITCHEN');

    // Waiter proxy order with idempotency
    const waiterOrderMutId = crypto.randomUUID();
    const waiterOrderPayload = {
      tableId: env.table1.id,
      clientMutationId: waiterOrderMutId,
      customerName: 'Walk-in Guest',
      customerPhone: '9811111111',
      items: [
        {
          menuItemId: env.momo.id,
          sizeId: null,
          spiceLevel: 'MEDIUM',
          addonIds: [],
          quantity: 1,
          specialInstructions: 'No garlic',
        },
      ],
    };

    const wo1 = await waiterAgent.post('/api/waiter/orders').send(waiterOrderPayload);
    expect(wo1.status).toBe(201);
    const wo2 = await waiterAgent.post('/api/waiter/orders').send(waiterOrderPayload);
    expect(wo2.status).toBe(200);
    expect(wo2.body.duplicate).toBe(true);
    expect(wo2.body.order.id).toBe(wo1.body.order.id);

    const orderId = wo1.body.order.id as string;
    const v1 = wo1.body.order.version as number;

    // Chef 1 claims online (version increments)
    const claimMutId = crypto.randomUUID();
    const c1 = await chef1Agent
      .post(`/api/kitchen/orders/${orderId}/claim`)
      .send({ clientMutationId: claimMutId, expectedVersion: v1 });
    expect(c1.status).toBe(200);
    expect(c1.body.order.assignedChefId).toBe(env.chef1.id);

    // Replay same claim mutation -> idempotent
    const c1Replay = await chef1Agent
      .post(`/api/kitchen/orders/${orderId}/claim`)
      .send({ clientMutationId: claimMutId, expectedVersion: v1 });
    expect(c1Replay.status).toBe(200);
    expect(c1Replay.body.duplicate).toBe(true);

    // Chef 2 offline tries to claim using stale version v1 -> 409 VERSION_MISMATCH + persisted conflict
    const staleClaimMutId = crypto.randomUUID();
    const c2Stale = await chef2Agent
      .post(`/api/kitchen/orders/${orderId}/claim`)
      .send({ clientMutationId: staleClaimMutId, expectedVersion: v1 });
    expect(c2Stale.status).toBe(409);
    expect(c2Stale.body.conflict.conflictType).toBe('VERSION_MISMATCH');

    // Chef 1 advances NEW -> ACCEPTED -> PREPARING -> READY
    const tAccept = await chef1Agent
      .post(`/api/kitchen/orders/${orderId}/transition`)
      .send({
        nextStatus: 'ACCEPTED',
        expectedVersion: c1.body.order.version,
        clientMutationId: crypto.randomUUID(),
      });
    expect(tAccept.status).toBe(200);

    const tPrep = await chef1Agent
      .post(`/api/kitchen/orders/${orderId}/transition`)
      .send({
        nextStatus: 'PREPARING',
        expectedVersion: tAccept.body.order.version,
        clientMutationId: crypto.randomUUID(),
      });
    expect(tPrep.status).toBe(200);

    const tReady = await chef1Agent
      .post(`/api/kitchen/orders/${orderId}/transition`)
      .send({
        nextStatus: 'READY',
        expectedVersion: tPrep.body.order.version,
        clientMutationId: crypto.randomUUID(),
      });
    expect(tReady.status).toBe(200);

    // Stale transition from another device -> 409 VERSION_MISMATCH
    const staleTrans = await chef1Agent
      .post(`/api/kitchen/orders/${orderId}/transition`)
      .send({
        nextStatus: 'COMPLETED',
        expectedVersion: tPrep.body.order.version,
        clientMutationId: crypto.randomUUID(),
      });
    expect(staleTrans.status).toBe(409);
    expect(staleTrans.body.conflict.conflictType).toBe('VERSION_MISMATCH');

    // Waiter marks served with idempotency & stale version guard
    const serveMutId = crypto.randomUUID();
    const serve1 = await waiterAgent
      .post(`/api/waiter/orders/${orderId}/serve`)
      .send({ clientMutationId: serveMutId, expectedVersion: tReady.body.order.version });
    expect(serve1.status).toBe(200);
    expect(serve1.body.order.status).toBe('SERVED');

    const serveReplay = await waiterAgent
      .post(`/api/waiter/orders/${orderId}/serve`)
      .send({ clientMutationId: serveMutId, expectedVersion: tReady.body.order.version });
    expect(serveReplay.status).toBe(200);
    expect(serveReplay.body.duplicate).toBe(true);

    // Waiter table occupancy idempotency & conflict
    const occMutId = crypto.randomUUID();
    const occ1 = await waiterAgent
      .patch(`/api/waiter/tables/${env.table1.id}/occupancy`)
      .send({ status: 'AVAILABLE', clientMutationId: occMutId });
    expect(occ1.status).toBe(200);

    const occReplay = await waiterAgent
      .patch(`/api/waiter/tables/${env.table1.id}/occupancy`)
      .send({ status: 'AVAILABLE', clientMutationId: occMutId });
    expect(occReplay.status).toBe(200);
    expect(occReplay.body.duplicate).toBe(true);

    const occConflict = await waiterAgent
      .patch(`/api/waiter/tables/${env.table1.id}/occupancy`)
      .send({ status: 'OCCUPIED', expectedVersion: 1, clientMutationId: crypto.randomUUID() });
    expect(occConflict.status).toBe(409);
    expect(occConflict.body.conflict.conflictType).toBe('TABLE_CONFLICT');

    // Conflict resolution endpoint requires auth, persists resolution & audit log
    const unauthResolve = await request(instance.app)
      .post('/api/sync/conflicts/resolve')
      .send({
        clientMutationId: staleClaimMutId,
        entityType: 'order',
        entityId: orderId,
        operation: 'KITCHEN_CLAIM',
        conflictType: 'VERSION_MISMATCH',
        resolution: 'ACCEPT_SERVER',
        note: 'Chef accepted latest server assignment',
      });
    expect(unauthResolve.status).toBe(401);

    const authResolve = await chef2Agent
      .post('/api/sync/conflicts/resolve')
      .send({
        clientMutationId: staleClaimMutId,
        entityType: 'order',
        entityId: orderId,
        operation: 'KITCHEN_CLAIM',
        conflictType: 'VERSION_MISMATCH',
        resolution: 'ACCEPT_SERVER',
        note: 'Chef accepted latest server assignment',
      });
    expect(authResolve.status).toBe(200);

    const resolvedRow = instance.db
      .prepare('SELECT resolution_choice, resolved_by_staff_id FROM offline_sync_records WHERE client_mutation_id = ?')
      .get(staleClaimMutId) as { resolution_choice: string; resolved_by_staff_id: string } | undefined;
    expect(resolvedRow?.resolution_choice).toBe('ACCEPT_SERVER');
    expect(resolvedRow?.resolved_by_staff_id).toBe(env.chef2.id);

    const auditRow = instance.db
      .prepare("SELECT action FROM audit_logs WHERE action = 'OFFLINE_SYNC_CONFLICT_RESOLVED' AND entity_id = ?")
      .get(orderId) as { action: string } | undefined;
    expect(auditRow?.action).toBe('OFFLINE_SYNC_CONFLICT_RESOLVED');
  });

  it('enforces inventory idempotency, INVENTORY_CONFLICT, reservation idempotency, RBAC, and financial-blocked endpoint', async () => {
    const env = await seedEnvironment();
    const { agent: waiterAgent } = await loginAs('waiter1', '5555', 'WAITER');
    const { agent: adminAgent } = await (async () => {
      await env.ownerAgent.post('/api/admin/staff').send({
        username: 'admin1',
        fullName: 'Manager Admin',
        role: 'ADMIN',
        pin: '2222',
      });
      return loginAs('admin1', '2222', 'ADMIN');
    })();

    // Waiter cannot adjust inventory (403)
    const waiterInv = await waiterAgent
      .post(`/api/admin/inventory/ingredients/${env.ingredient.id}/adjust`)
      .send({
        movementType: 'ADDITION',
        quantity: 2,
        reason: 'Unauthorized attempt',
        clientMutationId: crypto.randomUUID(),
      });
    expect(waiterInv.status).toBe(403);

    // Owner adjusts inventory with clientMutationId -> idempotent replay
    const invMutId = crypto.randomUUID();
    const adj1 = await env.ownerAgent
      .post(`/api/admin/inventory/ingredients/${env.ingredient.id}/adjust`)
      .send({
        movementType: 'ADDITION',
        quantity: 5,
        reason: 'Morning delivery',
        clientMutationId: invMutId,
        expectedVersion: env.ingredient.version,
      });
    expect(adj1.status).toBe(201);
    expect(adj1.body.ingredient.currentQuantity).toBe(25);

    const adjReplay = await env.ownerAgent
      .post(`/api/admin/inventory/ingredients/${env.ingredient.id}/adjust`)
      .send({
        movementType: 'ADDITION',
        quantity: 5,
        reason: 'Morning delivery',
        clientMutationId: invMutId,
        expectedVersion: env.ingredient.version,
      });
    expect(adjReplay.status).toBe(200);
    expect(adjReplay.body.duplicate).toBe(true);
    expect(adjReplay.body.ingredient.currentQuantity).toBe(25);

    // Different staff member reusing same clientMutationId -> 409 DUPLICATE_CONFLICT
    const crossStaffInv = await adminAgent
      .post(`/api/admin/inventory/ingredients/${env.ingredient.id}/adjust`)
      .send({
        movementType: 'ADDITION',
        quantity: 5,
        reason: 'Duplicate ID hijack',
        clientMutationId: invMutId,
      });
    expect(crossStaffInv.status).toBe(409);

    // Stale expectedVersion -> 409 INVENTORY_CONFLICT
    const staleInvMutId = crypto.randomUUID();
    const staleInv = await adminAgent
      .post(`/api/admin/inventory/ingredients/${env.ingredient.id}/adjust`)
      .send({
        movementType: 'REDUCTION',
        quantity: 3,
        reason: 'Offline deduction',
        clientMutationId: staleInvMutId,
        expectedVersion: env.ingredient.version,
      });
    expect(staleInv.status).toBe(409);
    expect(staleInv.body.conflict.conflictType).toBe('INVENTORY_CONFLICT');

    // Public reservation idempotency
    const resMutId = crypto.randomUUID();
    const resPayload = {
      clientMutationId: resMutId,
      customerName: 'Sita Sharma',
      customerPhone: '9841223344',
      reservationDate: '2026-12-20',
      reservationTime: '19:30',
      guestCount: 4,
      occasion: 'Dinner',
      specialNotes: '',
    };
    const r1 = await request(instance.app).post('/api/public/reservations').send(resPayload);
    expect(r1.status).toBe(201);
    const r2 = await request(instance.app).post('/api/public/reservations').send(resPayload);
    expect(r2.status).toBe(200);
    expect(r2.body.duplicate).toBe(true);
    expect(r2.body.reservation.id).toBe(r1.body.reservation.id);

    // Explicit offline financial block guard
    const finBlocked = await request(instance.app).post('/api/sync/financial-blocked').send({});
    expect(finBlocked.status).toBe(403);
    expect(finBlocked.body.conflict.conflictType).toBe('FINANCIAL_BLOCKED');
  });
});
