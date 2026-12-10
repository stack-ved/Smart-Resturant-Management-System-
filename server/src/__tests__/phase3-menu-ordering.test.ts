import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { io as createClientSocket } from 'socket.io-client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApp, type AppInstance } from '../app.js';

const VALID_PNG_BYTES = Buffer.from(
  '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082',
  'hex'
);

describe('Phase 3 — Menu Management, Customer QR Ordering, Multi-Customer Isolation & Real-Time', () => {
  let instance: AppInstance;
  let tempUploadDir: string;

  beforeEach(() => {
    tempUploadDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rms-phase3-uploads-'));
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

  async function seedMenuAndTable(ownerAgent: ReturnType<typeof request.agent>) {
    await ownerAgent.put('/api/admin/settings').send({
      restaurantName: 'Himalayan Heritage',
      phone: '9800000000',
      whatsapp: '',
      email: '',
      address: 'Kathmandu',
      vatPercent: 13,
      serviceChargeEnabled: true,
      serviceChargePercent: 10,
      defaultLanguage: 'en',
      receiptHeader: '',
      receiptFooter: 'Thanks',
    });

    const tableRes = await ownerAgent.post('/api/admin/tables').send({
      tableNumber: 'T5',
      label: 'Courtyard',
      capacity: 4,
    });
    expect(tableRes.status).toBe(201);

    const catRes = await ownerAgent.post('/api/admin/menu/categories').send({
      nameEn: 'Signature Momos',
      nameNe: 'म:म:',
      descriptionEn: 'Handcrafted dumplings',
    });
    expect(catRes.status).toBe(201);

    const itemRes = await ownerAgent.post('/api/admin/menu/items').send({
      categoryId: catRes.body.category.id,
      nameEn: 'Chicken Momo',
      nameNe: 'चिकन म:म:',
      descriptionEn: 'Steamed spiced chicken dumplings',
      basePrice: 200,
      prepTimeMinutes: 15,
      spiceEnabled: true,
      allowedSpiceLevels: ['MILD', 'MEDIUM', 'HOT'],
      isAvailable: true,
      sizes: [
        { nameEn: 'Half', priceDelta: -50, isDefault: false },
        { nameEn: 'Regular', priceDelta: 0, isDefault: true },
        { nameEn: 'Large', priceDelta: 100, isDefault: false },
      ],
      addons: [
        { groupNameEn: 'Sauces', nameEn: 'Extra Chutney', price: 30, isAvailable: true },
        { groupNameEn: 'Extras', nameEn: 'Extra Cheese', price: 60, isAvailable: true },
      ],
    });
    expect(itemRes.status).toBe(201);

    const unavailRes = await ownerAgent.post('/api/admin/menu/items').send({
      categoryId: catRes.body.category.id,
      nameEn: 'Sold Out Special',
      basePrice: 350,
      isAvailable: false,
      sizes: [],
      addons: [],
    });
    expect(unavailRes.status).toBe(201);

    return {
      table: tableRes.body.table,
      category: catRes.body.category,
      momo: itemRes.body.item,
      soldOutItem: unavailRes.body.item,
    };
  }

  it('enforces menu CRUD, safe image uploads, safe category deletion, archiving, and RBAC', async () => {
    const ownerAgent = await loginAs('owner', '1234', 'ADMIN');

    // Create waiter & verify menu management is denied to waiter and unauthenticated users
    await ownerAgent.post('/api/admin/staff').send({
      username: 'waiter_m',
      fullName: 'Waiter MenuCheck',
      role: 'WAITER',
      pin: '2222',
    });
    const waiterAgent = await loginAs('waiter_m', '2222', 'WAITER');
    expect((await waiterAgent.post('/api/admin/menu/categories').send({ nameEn: 'Hacked' })).status).toBe(403);
    expect((await request(instance.app).post('/api/admin/menu/items').send({ nameEn: 'Hacked' })).status).toBe(401);

    // Unsafe image upload rejected; valid PNG accepted
    const badUpload = await ownerAgent
      .post('/api/admin/menu/upload-image?type=menu')
      .attach('image', Buffer.from('<html>not an image</html>'), {
        filename: 'fake.png',
        contentType: 'image/png',
      });
    expect(badUpload.status).toBe(400);

    const goodUpload = await ownerAgent
      .post('/api/admin/menu/upload-image?type=menu')
      .attach('image', VALID_PNG_BYTES, { filename: 'momo.png', contentType: 'image/png' });
    expect(goodUpload.status).toBe(201);
    expect(goodUpload.body.imageUrl).toMatch(/^\/uploads\/menu\/item-.*\.png$/);

    const { category, momo } = await seedMenuAndTable(ownerAgent);

    // Cannot delete non-empty category
    const badCatDel = await ownerAgent.delete(`/api/admin/menu/categories/${category.id}`);
    expect(badCatDel.status).toBe(409);

    // Empty category CAN be created, edited, reordered, and deleted
    const cat2 = await ownerAgent.post('/api/admin/menu/categories').send({ nameEn: 'Beverages' });
    expect(cat2.status).toBe(201);
    const cat2Id = cat2.body.category.id;

    const editCat2 = await ownerAgent
      .patch(`/api/admin/menu/categories/${cat2Id}`)
      .send({ nameEn: 'Cold Beverages', sortOrder: 0 });
    expect(editCat2.status).toBe(200);
    expect(editCat2.body.category.nameEn).toBe('Cold Beverages');

    const reorder = await ownerAgent
      .post('/api/admin/menu/categories/reorder')
      .send({ orderedIds: [cat2Id, category.id] });
    expect(reorder.status).toBe(200);
    expect(reorder.body.categories[0].id).toBe(cat2Id);

    const delEmptyCat = await ownerAgent.delete(`/api/admin/menu/categories/${cat2Id}`);
    expect(delEmptyCat.status).toBe(200);

    // Toggle availability
    const toggleOff = await ownerAgent
      .patch(`/api/admin/menu/items/${momo.id}/availability`)
      .send({ isAvailable: false });
    expect(toggleOff.status).toBe(200);
    expect(toggleOff.body.item.isAvailable).toBe(false);

    const toggleOn = await ownerAgent
      .patch(`/api/admin/menu/items/${momo.id}/availability`)
      .send({ isAvailable: true });
    expect(toggleOn.status).toBe(200);

    // Edit item pricing & add-ons
    const editMomo = await ownerAgent.put(`/api/admin/menu/items/${momo.id}`).send({
      categoryId: category.id,
      nameEn: 'Chicken Momo Deluxe',
      basePrice: 220,
      imageUrl: goodUpload.body.imageUrl,
      sizes: [{ nameEn: 'Large', priceDelta: 100, isDefault: true }],
      addons: [{ groupNameEn: 'Sauces', nameEn: 'Sesame Chutney', price: 40, isAvailable: true }],
    });
    expect(editMomo.status).toBe(200);
    expect(editMomo.body.item.nameEn).toBe('Chicken Momo Deluxe');
    expect(editMomo.body.item.basePrice).toBe(220);
  });

  it('validates customer ordering, server-side pricing, customizations, availability, and duplicate prevention', async () => {
    const ownerAgent = await loginAs('owner', '1234', 'ADMIN');
    const { table, momo, soldOutItem } = await seedMenuAndTable(ownerAgent);

    // Public menu shows available + unavailable items clearly
    const menuRes = await request(instance.app).get('/api/public/menu');
    expect(menuRes.status).toBe(200);
    expect(menuRes.body.items).toHaveLength(2);

    // Invalid QR cannot start customer session
    expect(
      (await request(instance.app).post('/api/public/customer-sessions').send({ qrToken: 'invalid_token_123456' })).status
    ).toBe(404);

    // Valid QR starts isolated customer session
    const sessRes = await request(instance.app)
      .post('/api/public/customer-sessions')
      .send({ qrToken: table.qrToken, language: 'en' });
    expect(sessRes.status).toBe(201);
    const token = sessRes.body.sessionToken;

    const largeSize = momo.sizes.find((s: { nameEn: string }) => s.nameEn === 'Large');
    const chutney = momo.addons.find((a: { nameEn: string }) => a.nameEn === 'Extra Chutney');
    const cheese = momo.addons.find((a: { nameEn: string }) => a.nameEn === 'Extra Cheese');

    // Rejects unavailable item
    const unavailAttempt = await request(instance.app)
      .post('/api/public/orders')
      .set('X-Customer-Session', token)
      .send({
        customerName: 'Bikash KC',
        customerPhone: '9841222333',
        items: [{ menuItemId: soldOutItem.id, quantity: 1 }],
      });
    expect(unavailAttempt.status).toBe(400);

    // Rejects invalid spice level (EXTRA_HOT not enabled on momo)
    const badSpice = await request(instance.app)
      .post('/api/public/orders')
      .set('X-Customer-Session', token)
      .send({
        customerName: 'Bikash KC',
        customerPhone: '9841222333',
        items: [{ menuItemId: momo.id, sizeId: largeSize.id, spiceLevel: 'EXTRA_HOT', quantity: 1 }],
      });
    expect(badSpice.status).toBe(400);

    // Rejects invalid phone number
    const badPhone = await request(instance.app)
      .post('/api/public/orders')
      .set('X-Customer-Session', token)
      .send({
        customerName: 'Bikash KC',
        customerPhone: '12',
        items: [{ menuItemId: momo.id, sizeId: largeSize.id, quantity: 1 }],
      });
    expect(badPhone.status).toBe(400);

    // Valid order with clientMutationId computes exact server-side totals:
    // base(200) + Large(100) + Chutney(30) + Cheese(60) = 390 * qty(2) = 780 subtotal
    // Service charge 10% = 78; VAT 13% on (780 + 78 = 858) = 111.54; Total = 969.54
    const mutationId = crypto.randomUUID();
    const orderRes = await request(instance.app)
      .post('/api/public/orders')
      .set('X-Customer-Session', token)
      .send({
        clientMutationId: mutationId,
        customerName: 'Bikash KC',
        customerPhone: '9841222333',
        // Attempting to spoof a fake client price should be ignored by server
        totalAmount: 1,
        items: [
          {
            menuItemId: momo.id,
            sizeId: largeSize.id,
            spiceLevel: 'HOT',
            addonIds: [chutney.id, cheese.id],
            quantity: 2,
            specialInstructions: 'Crispy steamed please',
          },
        ],
      });

    expect(orderRes.status).toBe(201);
    expect(orderRes.body.duplicate).toBe(false);
    expect(orderRes.body.order.status).toBe('NEW');
    expect(orderRes.body.order.subtotal).toBe(780);
    expect(orderRes.body.order.serviceChargeAmount).toBe(78);
    expect(orderRes.body.order.vatAmount).toBe(111.54);
    expect(orderRes.body.order.totalAmount).toBe(969.54);
    expect(orderRes.body.order.items[0].specialInstructions).toBe('Crispy steamed please');

    // Duplicate submission with same clientMutationId returns idempotently without creating second order
    const dupRes = await request(instance.app)
      .post('/api/public/orders')
      .set('X-Customer-Session', token)
      .send({
        clientMutationId: mutationId,
        customerName: 'Bikash KC',
        customerPhone: '9841222333',
        items: [
          {
            menuItemId: momo.id,
            sizeId: largeSize.id,
            spiceLevel: 'HOT',
            addonIds: [chutney.id, cheese.id],
            quantity: 2,
          },
        ],
      });
    expect(dupRes.status).toBe(200);
    expect(dupRes.body.duplicate).toBe(true);
    expect(dupRes.body.order.id).toBe(orderRes.body.order.id);

    // Table automatically became OCCUPIED
    const tableRow = instance.db
      .prepare('SELECT status FROM restaurant_tables WHERE id = ?')
      .get(table.id) as { status: string };
    expect(tableRow.status).toBe('OCCUPIED');

    // Deleting ordered item archives it rather than breaking historical order_items
    const archiveRes = await ownerAgent.delete(`/api/admin/menu/items/${momo.id}`);
    expect(archiveRes.status).toBe(200);
    expect(archiveRes.body.archived).toBe(true);

    const myOrders = await request(instance.app)
      .get('/api/public/orders')
      .set('X-Customer-Session', token);
    expect(myOrders.status).toBe(200);
    expect(myOrders.body.orders).toHaveLength(1);
    expect(myOrders.body.orders[0].items[0].itemNameEn).toBe('Chicken Momo');
  });

  it('isolates multiple independent customers at the same table and routes real-time Socket.IO events privately', async () => {
    const ownerAgent = await loginAs('owner', '1234', 'ADMIN');
    const { table, momo } = await seedMenuAndTable(ownerAgent);

    // Start live HTTP server for Socket.IO client test
    await new Promise<void>((resolve) => instance.httpServer.listen(0, '127.0.0.1', resolve));
    const addr = instance.httpServer.address() as { port: number };
    const baseUrl = `http://127.0.0.1:${addr.port}`;

    // Customer A & Customer B scan the SAME table QR
    const sessA = await request(instance.app)
      .post('/api/public/customer-sessions')
      .send({ qrToken: table.qrToken, language: 'en' });
    const sessB = await request(instance.app)
      .post('/api/public/customer-sessions')
      .send({ qrToken: table.qrToken, language: 'en' });

    const tokenA = sessA.body.sessionToken;
    const tokenB = sessB.body.sessionToken;
    expect(sessA.body.session.id).not.toBe(sessB.body.session.id);
    expect(sessA.body.session.tableId).toBe(sessB.body.session.tableId);

    const socketA = createClientSocket(baseUrl, { auth: { customerSessionToken: tokenA } });
    const socketB = createClientSocket(baseUrl, { auth: { customerSessionToken: tokenB } });

    await Promise.all([
      new Promise<void>((resolve) => socketA.on('connect', () => resolve())),
      new Promise<void>((resolve) => socketB.on('connect', () => resolve())),
    ]);

    const eventsA: string[] = [];
    const eventsB: string[] = [];
    socketA.on('order:created', (ord) => eventsA.push(ord.id));
    socketB.on('order:created', (ord) => eventsB.push(ord.id));

    try {
      const regularSize = momo.sizes.find((s: { nameEn: string }) => s.nameEn === 'Regular');

      const orderA = await request(instance.app)
        .post('/api/public/orders')
        .set('X-Customer-Session', tokenA)
        .send({
          customerName: 'Customer Alice',
          customerPhone: '9801111111',
          items: [{ menuItemId: momo.id, sizeId: regularSize.id, quantity: 1 }],
        });
      expect(orderA.status).toBe(201);

      const orderB = await request(instance.app)
        .post('/api/public/orders')
        .set('X-Customer-Session', tokenB)
        .send({
          customerName: 'Customer Bob',
          customerPhone: '9802222222',
          items: [{ menuItemId: momo.id, sizeId: regularSize.id, quantity: 2 }],
        });
      expect(orderB.status).toBe(201);

      await new Promise((r) => setTimeout(r, 150));

      // Real-time isolation: Alice only received Order A; Bob only received Order B
      expect(eventsA).toEqual([orderA.body.order.id]);
      expect(eventsB).toEqual([orderB.body.order.id]);

      // API isolation: Alice sees only Order A; Bob sees only Order B; Alice gets 403 on Order B
      const listA = await request(instance.app).get('/api/public/orders').set('X-Customer-Session', tokenA);
      expect(listA.body.orders).toHaveLength(1);
      expect(listA.body.orders[0].customerName).toBe('Customer Alice');

      const listB = await request(instance.app).get('/api/public/orders').set('X-Customer-Session', tokenB);
      expect(listB.body.orders).toHaveLength(1);
      expect(listB.body.orders[0].customerName).toBe('Customer Bob');

      const crossCheck = await request(instance.app)
        .get(`/api/public/orders/${orderB.body.order.id}`)
        .set('X-Customer-Session', tokenA);
      expect(crossCheck.status).toBe(403);
    } finally {
      socketA.disconnect();
      socketB.disconnect();
    }
  });
});
