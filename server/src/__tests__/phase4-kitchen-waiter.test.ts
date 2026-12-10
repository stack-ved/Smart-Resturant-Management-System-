import request from 'supertest';
import { io as createClientSocket } from 'socket.io-client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApp, type AppInstance } from '../app.js';

describe('Phase 4 — Chef Kitchen Kanban, Waiter Operations, Owner Oversight & Real-Time Workflow', () => {
  let instance: AppInstance;

  beforeEach(() => {
    instance = createApp({
      dbPath: ':memory:',
      nodeEnv: 'test',
      isTest: true,
      bootstrapOwnerUsername: 'owner',
      bootstrapOwnerPin: '1234',
    });
  });

  afterEach(async () => {
    await instance.close();
  });

  async function loginAs(
    username: string,
    pin: string,
    portal: 'ADMIN' | 'KITCHEN' | 'WAITER'
  ) {
    const agent = request.agent(instance.app);
    const res = await agent.post('/api/auth/login').send({ username, pin, portal });
    expect(res.status).toBe(200);
    return { agent, cookie: res.headers['set-cookie'] as unknown as string[] };
  }

  async function setupRestaurant() {
    const { agent: ownerAgent } = await loginAs('owner', '1234', 'ADMIN');

    const chef1Res = await ownerAgent.post('/api/admin/staff').send({
      username: 'kitchen',
      fullName: 'Chef A (Terminal)',
      role: 'CHEF',
      pin: '3333',
    });
    const chef2Res = await ownerAgent.post('/api/admin/staff').send({
      username: 'chef_b',
      fullName: 'Chef B',
      role: 'CHEF',
      pin: '4444',
    });
    const waiterRes = await ownerAgent.post('/api/admin/staff').send({
      username: 'waiter1',
      fullName: 'Waiter Ram',
      role: 'WAITER',
      pin: '5555',
    });

    const tableRes = await ownerAgent.post('/api/admin/tables').send({
      tableNumber: 'T1',
      label: 'Hall',
      capacity: 4,
    });
    const catRes = await ownerAgent.post('/api/admin/menu/categories').send({
      nameEn: 'Mains',
    });
    const itemRes = await ownerAgent.post('/api/admin/menu/items').send({
      categoryId: catRes.body.category.id,
      nameEn: 'Thakali Platter',
      basePrice: 500,
      sizes: [{ nameEn: 'Standard', priceDelta: 0, isDefault: true }],
      addons: [{ groupNameEn: 'Extras', nameEn: 'Ghee', price: 50, isAvailable: true }],
    });

    return {
      ownerAgent,
      chef1: chef1Res.body.staff,
      chef2: chef2Res.body.staff,
      waiter: waiterRes.body.staff,
      table: tableRes.body.table,
      item: itemRes.body.item,
    };
  }

  it('enforces chef assignment, manual transitions, priority, rejection validation, and concurrency locks', async () => {
    const { ownerAgent, chef1, chef2, table, item } = await setupRestaurant();

    // Customer places an order
    const sess = await request(instance.app)
      .post('/api/public/customer-sessions')
      .send({ qrToken: table.qrToken, language: 'en' });
    const custToken = sess.body.sessionToken;

    const placed = await request(instance.app)
      .post('/api/public/orders')
      .set('X-Customer-Session', custToken)
      .send({
        customerName: 'Nisha',
        customerPhone: '9841000222',
        items: [{ menuItemId: item.id, quantity: 1, specialInstructions: 'Less salt' }],
      });
    expect(placed.status).toBe(201);
    const orderId = placed.body.order.id;

    // Shared kitchen terminal login as Chef A
    const { agent: kitchenAgent } = await loginAs('kitchen', '3333', 'KITCHEN');
    const allOrders = await kitchenAgent.get('/api/kitchen/orders');
    expect(allOrders.status).toBe(200);
    expect(allOrders.body.orders).toHaveLength(1);

    // Invalid jump NEW -> READY blocked
    const invalidJump = await kitchenAgent
      .post(`/api/kitchen/orders/${orderId}/transition`)
      .send({ nextStatus: 'READY' });
    expect(invalidJump.status).toBe(400);

    // Chef A claims order & prioritizes it
    const claimed = await kitchenAgent.post(`/api/kitchen/orders/${orderId}/claim`);
    expect(claimed.status).toBe(200);
    expect(claimed.body.order.assignedChefId).toBe(chef1.id);

    const prio = await kitchenAgent
      .patch(`/api/kitchen/orders/${orderId}/priority`)
      .send({ priorityRank: 2 });
    expect(prio.status).toBe(200);
    expect(prio.body.order.priorityRank).toBe(2);

    // Switch active chef to Chef B on shared kitchen login
    const switched = await kitchenAgent
      .post('/api/auth/kitchen/select-chef')
      .send({ chefId: chef2.id, pin: '4444' });
    expect(switched.status).toBe(200);

    // Chef B can still VIEW all orders, but CANNOT modify Chef A's assigned order
    expect((await kitchenAgent.get('/api/kitchen/orders')).status).toBe(200);
    const forbiddenModify = await kitchenAgent
      .post(`/api/kitchen/orders/${orderId}/transition`)
      .send({ nextStatus: 'ACCEPTED' });
    expect(forbiddenModify.status).toBe(403);

    // Switch back to Chef A and advance manually: NEW -> ACCEPTED -> PREPARING -> READY -> COMPLETED
    await kitchenAgent
      .post('/api/auth/kitchen/select-chef')
      .send({ chefId: chef1.id, pin: '3333' });

    const acc = await kitchenAgent
      .post(`/api/kitchen/orders/${orderId}/transition`)
      .send({ nextStatus: 'ACCEPTED', expectedVersion: prio.body.order.version });
    expect(acc.status).toBe(200);
    expect(acc.body.order.status).toBe('ACCEPTED');

    // Stale expectedVersion rejected (409) and duplicate ACCEPTED rejected (409)
    expect(
      (
        await kitchenAgent
          .post(`/api/kitchen/orders/${orderId}/transition`)
          .send({ nextStatus: 'PREPARING', expectedVersion: prio.body.order.version })
      ).status
    ).toBe(409);
    expect(
      (
        await kitchenAgent
          .post(`/api/kitchen/orders/${orderId}/transition`)
          .send({ nextStatus: 'ACCEPTED' })
      ).status
    ).toBe(409);

    const prep = await kitchenAgent
      .post(`/api/kitchen/orders/${orderId}/transition`)
      .send({ nextStatus: 'PREPARING' });
    expect(prep.status).toBe(200);

    const ready = await kitchenAgent
      .post(`/api/kitchen/orders/${orderId}/transition`)
      .send({ nextStatus: 'READY' });
    expect(ready.status).toBe(200);
    expect(ready.body.order.status).toBe('READY');
    expect(ready.body.order.readyAt).toBeTruthy();

    // Owner/Admin oversight can reassign & inspect activity logs
    const secondOrder = await request(instance.app)
      .post('/api/public/orders')
      .set('X-Customer-Session', custToken)
      .send({
        customerName: 'Nisha',
        customerPhone: '9841000222',
        items: [{ menuItemId: item.id, quantity: 1 }],
      });
    const order2Id = secondOrder.body.order.id;

    // Rejection requires mandatory reason
    expect(
      (
        await kitchenAgent
          .post(`/api/kitchen/orders/${order2Id}/reject`)
          .send({ reason: 'x' })
      ).status
    ).toBe(400);

    const reassign = await ownerAgent
      .post(`/api/admin/orders/${order2Id}/assign`)
      .send({ chefId: chef2.id });
    expect(reassign.status).toBe(200);
    expect(reassign.body.order.assignedChefId).toBe(chef2.id);

    // Now Chef A cannot reject Chef B's order; Chef B can reject with valid reason
    expect(
      (
        await kitchenAgent
          .post(`/api/kitchen/orders/${order2Id}/reject`)
          .send({ reason: 'Out of stock' })
      ).status
    ).toBe(403);

    await kitchenAgent
      .post('/api/auth/kitchen/select-chef')
      .send({ chefId: chef2.id, pin: '4444' });
    const rejected = await kitchenAgent
      .post(`/api/kitchen/orders/${order2Id}/reject`)
      .send({ reason: 'Out of fresh vegetables' });
    expect(rejected.status).toBe(200);
    expect(rejected.body.order.status).toBe('REJECTED');
    expect(rejected.body.order.rejectionReason).toBe('Out of fresh vegetables');

    const activity = await ownerAgent.get(`/api/admin/orders/${order2Id}/activity`);
    expect(activity.status).toBe(200);
    expect(activity.body.activity.length).toBeGreaterThanOrEqual(3);

    const workload = await ownerAgent.get('/api/admin/kitchen/workload');
    expect(workload.status).toBe(200);
    expect(workload.body.workload).toHaveLength(2);
  });

  it('supports waiter operations, serving attribution, table actions, and strict permission boundaries', async () => {
    const { waiter, table, item } = await setupRestaurant();
    const { agent: waiterAgent } = await loginAs('waiter1', '5555', 'WAITER');
    const { agent: kitchenAgent } = await loginAs('kitchen', '3333', 'KITCHEN');

    // Waiter is strictly denied owner/admin and kitchen endpoints
    expect((await waiterAgent.get('/api/admin/orders')).status).toBe(403);
    expect((await waiterAgent.get('/api/reports/summary')).status).toBe(403);
    expect((await waiterAgent.get('/api/admin/settings')).status).toBe(403);
    expect((await waiterAgent.post('/api/admin/tables').send({ tableNumber: 'X', capacity: 2 })).status).toBe(403);

    // Waiter places proxy order for customer using shared server validation
    const proxyRes = await waiterAgent.post('/api/waiter/orders').send({
      tableId: table.id,
      customerName: 'Walk-in Guest',
      customerPhone: '9800001111',
      items: [{ menuItemId: item.id, addonIds: [item.addons[0].id], quantity: 1 }],
    });
    expect(proxyRes.status).toBe(201);
    const orderId = proxyRes.body.order.id;
    expect(proxyRes.body.order.placedByStaffId).toBe(waiter.id);
    expect(proxyRes.body.order.subtotal).toBe(550);

    // Waiter cannot serve an order that is not READY yet
    expect((await waiterAgent.post(`/api/waiter/orders/${orderId}/serve`)).status).toBe(400);

    // Kitchen manually moves NEW -> ACCEPTED -> PREPARING -> READY
    await kitchenAgent.post(`/api/kitchen/orders/${orderId}/transition`).send({ nextStatus: 'ACCEPTED' });
    await kitchenAgent.post(`/api/kitchen/orders/${orderId}/transition`).send({ nextStatus: 'PREPARING' });
    await kitchenAgent.post(`/api/kitchen/orders/${orderId}/transition`).send({ nextStatus: 'READY' });

    // Waiter marks READY order as SERVED with staff identity & timestamp
    const served = await waiterAgent.post(`/api/waiter/orders/${orderId}/serve`);
    expect(served.status).toBe(200);
    expect(served.body.order.status).toBe('SERVED');
    expect(served.body.order.servedByStaffId).toBe(waiter.id);
    expect(served.body.order.servedAt).toBeTruthy();

    // Duplicate serve blocked
    expect((await waiterAgent.post(`/api/waiter/orders/${orderId}/serve`)).status).toBe(409);

    // Waiter table occupancy, assignment & merge request
    const assignTable = await waiterAgent.post(`/api/waiter/tables/${table.id}/assign-waiter`).send({});
    expect(assignTable.status).toBe(200);
    expect(assignTable.body.assignedWaiterId).toBe(waiter.id);

    const occ = await waiterAgent
      .patch(`/api/waiter/tables/${table.id}/occupancy`)
      .send({ status: 'OCCUPIED' });
    expect(occ.status).toBe(200);

    const mergeReq = await waiterAgent.post('/api/waiter/tables/merge-request').send({
      requestType: 'MERGE',
      parentTableId: table.id,
      note: 'Party of 8 arriving',
    });
    expect(mergeReq.status).toBe(201);

    const overview = await waiterAgent.get('/api/waiter/overview');
    expect(overview.status).toBe(200);
    expect(overview.body.recentlyServedCount).toBe(1);
  });

  it('delivers real-time updates across customer, kitchen, and waiter while preserving customer isolation', async () => {
    const { table, item } = await setupRestaurant();

    await new Promise<void>((resolve) => instance.httpServer.listen(0, '127.0.0.1', resolve));
    const addr = instance.httpServer.address() as { port: number };
    const baseUrl = `http://127.0.0.1:${addr.port}`;

    const { cookie: kitchenCookie } = await loginAs('kitchen', '3333', 'KITCHEN');
    const { cookie: waiterCookie } = await loginAs('waiter1', '5555', 'WAITER');

    const sessA = await request(instance.app)
      .post('/api/public/customer-sessions')
      .send({ qrToken: table.qrToken });
    const sessB = await request(instance.app)
      .post('/api/public/customer-sessions')
      .send({ qrToken: table.qrToken });

    const kitchenSocket = createClientSocket(baseUrl, {
      extraHeaders: { cookie: kitchenCookie.join('; ') },
    });
    const waiterSocket = createClientSocket(baseUrl, {
      extraHeaders: { cookie: waiterCookie.join('; ') },
    });
    const custASocket = createClientSocket(baseUrl, {
      auth: { customerSessionToken: sessA.body.sessionToken },
    });
    const custBSocket = createClientSocket(baseUrl, {
      auth: { customerSessionToken: sessB.body.sessionToken },
    });

    await Promise.all([
      new Promise<void>((r) => kitchenSocket.on('connect', () => r())),
      new Promise<void>((r) => waiterSocket.on('connect', () => r())),
      new Promise<void>((r) => custASocket.on('connect', () => r())),
      new Promise<void>((r) => custBSocket.on('connect', () => r())),
    ]);

    const kitchenCreated: string[] = [];
    const custAStatuses: string[] = [];
    const custBStatuses: string[] = [];
    const waiterReadyIds: string[] = [];

    kitchenSocket.on('order:created', (o) => kitchenCreated.push(o.id));
    custASocket.on('order:updated', (o) => custAStatuses.push(o.status));
    custBSocket.on('order:updated', (o) => custBStatuses.push(o.status));
    waiterSocket.on('order:ready', (o) => waiterReadyIds.push(o.id));

    try {
      const ordA = await request(instance.app)
        .post('/api/public/orders')
        .set('X-Customer-Session', sessA.body.sessionToken)
        .send({
          customerName: 'Alice',
          customerPhone: '9800001000',
          items: [{ menuItemId: item.id, quantity: 1 }],
        });
      const orderId = ordA.body.order.id;

      const { agent: kitchenAgent } = await loginAs('kitchen', '3333', 'KITCHEN');
      await kitchenAgent.post(`/api/kitchen/orders/${orderId}/transition`).send({ nextStatus: 'ACCEPTED' });
      await kitchenAgent.post(`/api/kitchen/orders/${orderId}/transition`).send({ nextStatus: 'PREPARING' });
      await kitchenAgent.post(`/api/kitchen/orders/${orderId}/transition`).send({ nextStatus: 'READY' });

      const { agent: waiterAgent } = await loginAs('waiter1', '5555', 'WAITER');
      await waiterAgent.post(`/api/waiter/orders/${orderId}/serve`);

      await new Promise((r) => setTimeout(r, 150));

      expect(kitchenCreated).toEqual([orderId]);
      expect(custAStatuses).toEqual(['ACCEPTED', 'PREPARING', 'READY', 'SERVED']);
      expect(custBStatuses).toEqual([]); // Customer B isolated!
      expect(waiterReadyIds).toEqual([orderId]);
    } finally {
      kitchenSocket.disconnect();
      waiterSocket.disconnect();
      custASocket.disconnect();
      custBSocket.disconnect();
    }
  });
});
