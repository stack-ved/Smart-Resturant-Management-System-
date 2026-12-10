import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { io as createClientSocket, type Socket } from 'socket.io-client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { calculateBillTotals } from '@rms/shared';
import { createApp, type AppInstance } from '../app.js';

async function startLiveServer(instance: AppInstance): Promise<number> {
  await new Promise<void>((resolve) => {
    instance.httpServer.listen(0, '127.0.0.1', () => resolve());
  });
  const addr = instance.httpServer.address();
  if (!addr || typeof addr === 'string') {
    throw new Error('Failed to bind ephemeral port');
  }
  return addr.port;
}

describe('Phase 7 — Inventory, Financial Reports, Centralized Notifications & Order Change Requests', () => {
  let instance: AppInstance;
  let tempRootDir: string;
  let tempUploadDir: string;
  const openSockets: Socket[] = [];

  beforeEach(() => {
    tempRootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rms-phase7-'));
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
    for (const s of openSockets) {
      s.disconnect();
    }
    openSockets.length = 0;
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
    const { agent: ownerAgent } = await loginAs('owner', '1234', 'ADMIN');

    await ownerAgent.put('/api/admin/settings').send({
      restaurantName: 'Himalayan Heritage',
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

    await ownerAgent.post('/api/admin/staff').send({
      username: 'chef1',
      fullName: 'Chef Hari',
      role: 'CHEF',
      pin: '3333',
    });
    await ownerAgent.post('/api/admin/staff').send({
      username: 'waiter1',
      fullName: 'Waiter Ram',
      role: 'WAITER',
      pin: '5555',
    });

    const t1Res = await ownerAgent.post('/api/admin/tables').send({
      tableNumber: 'T1',
      label: 'Main',
      capacity: 4,
    });
    const t2Res = await ownerAgent.post('/api/admin/tables').send({
      tableNumber: 'T2',
      label: 'Terrace',
      capacity: 4,
    });

    const catRes = await ownerAgent.post('/api/admin/menu/categories').send({ nameEn: 'Mains' });
    const momoRes = await ownerAgent.post('/api/admin/menu/items').send({
      categoryId: catRes.body.category.id,
      nameEn: 'Steam Momo',
      basePrice: 200,
    });
    const curryRes = await ownerAgent.post('/api/admin/menu/items').send({
      categoryId: catRes.body.category.id,
      nameEn: 'Butter Chicken',
      basePrice: 500,
    });
    const outOfStockRes = await ownerAgent.post('/api/admin/menu/items').send({
      categoryId: catRes.body.category.id,
      nameEn: 'Truffle Naan',
      basePrice: 300,
      isAvailable: false,
    });

    const { agent: chefAgent } = await loginAs('chef1', '3333', 'KITCHEN');
    const { agent: waiterAgent } = await loginAs('waiter1', '5555', 'WAITER');

    const custARes = await request(instance.app).post('/api/public/customer-sessions').send({
      qrToken: t1Res.body.table.qrToken,
      customerName: 'Aarav',
      customerPhone: '9841000001',
    });
    const custBRes = await request(instance.app).post('/api/public/customer-sessions').send({
      qrToken: t2Res.body.table.qrToken,
      customerName: 'Sita',
      customerPhone: '9841000002',
    });

    return {
      ownerAgent,
      chefAgent,
      waiterAgent,
      table1: t1Res.body.table,
      table2: t2Res.body.table,
      momo: momoRes.body.item,
      curry: curryRes.body.item,
      unavailableItem: outOfStockRes.body.item,
      custAToken: custARes.body.sessionToken as string,
      custAId: custARes.body.session.id as string,
      custBToken: custBRes.body.sessionToken as string,
      custBId: custBRes.body.session.id as string,
    };
  }

  it('enforces manual-only inventory, immutable stock ledger, deduped low-stock alerts, and strict RBAC', async () => {
    const env = await seedEnvironment();

    // Waiter, Chef, and unauthenticated/Customer cannot access admin inventory routes
    expect((await env.waiterAgent.get('/api/admin/inventory')).status).toBe(403);
    expect((await env.chefAgent.get('/api/admin/inventory')).status).toBe(403);
    expect((await request(instance.app).get('/api/admin/inventory')).status).toBe(401);
    expect(
      (
        await env.waiterAgent.post('/api/admin/inventory/ingredients').send({
          nameEn: 'Salt',
          unit: 'kg',
          currentQuantity: 5,
          minThreshold: 1,
        })
      ).status
    ).toBe(403);

    // Owner creates ingredient in EN/NE
    const createRes = await env.ownerAgent.post('/api/admin/inventory/ingredients').send({
      nameEn: 'Basmati Rice',
      nameNe: 'बासमती चामल',
      unit: 'kg',
      currentQuantity: 10,
      minThreshold: 4,
      notes: 'Long grain',
    });
    expect(createRes.status).toBe(201);
    const ingId = createRes.body.ingredient.id as string;
    expect(createRes.body.ingredient.isLowStock).toBe(false);

    // Reduce stock below threshold -> creates 1 movement + 1 ACTIVE alert + 1 notification
    const red1 = await env.ownerAgent.post(`/api/admin/inventory/ingredients/${ingId}/adjust`).send({
      movementType: 'REDUCTION',
      quantity: 7,
      reason: 'Lunch prep usage',
    });
    expect(red1.status).toBe(201);
    expect(red1.body.ingredient.currentQuantity).toBe(3);
    expect(red1.body.ingredient.isLowStock).toBe(true);
    expect(red1.body.movement.previousQuantity).toBe(10);
    expect(red1.body.movement.deltaQuantity).toBe(-7);
    expect(red1.body.movement.newQuantity).toBe(3);

    // Second reduction while already low-stock must NOT duplicate active alerts or notifications
    const red2 = await env.ownerAgent.post(`/api/admin/inventory/ingredients/${ingId}/adjust`).send({
      movementType: 'REDUCTION',
      quantity: 1,
      reason: 'Dinner prep',
    });
    expect(red2.status).toBe(201);
    expect(red2.body.ingredient.currentQuantity).toBe(2);

    const invAfterRed = await env.ownerAgent.get('/api/admin/inventory');
    expect(invAfterRed.status).toBe(200);
    expect(invAfterRed.body.activeAlerts).toHaveLength(1);
    const lowStockNotifs = (
      await env.ownerAgent.get('/api/staff/notifications')
    ).body.notifications.filter((n: { type: string }) => n.type === 'LOW_STOCK_ALERT');
    expect(lowStockNotifs).toHaveLength(1);

    // Negative resulting stock rejected
    const badRed = await env.ownerAgent
      .post(`/api/admin/inventory/ingredients/${ingId}/adjust`)
      .send({
        movementType: 'REDUCTION',
        quantity: 5,
        reason: 'Too much',
      });
    expect(badRed.status).toBe(400);

    // Restock above threshold resolves alert cleanly
    const addRes = await env.ownerAgent.post(`/api/admin/inventory/ingredients/${ingId}/adjust`).send({
      movementType: 'ADDITION',
      quantity: 8,
      reason: 'Supplier delivery',
    });
    expect(addRes.status).toBe(201);
    expect(addRes.body.ingredient.currentQuantity).toBe(10);
    expect(addRes.body.ingredient.isLowStock).toBe(false);

    const invResolved = await env.ownerAgent.get('/api/admin/inventory');
    expect(invResolved.body.activeAlerts).toHaveLength(0);
    expect(invResolved.body.alerts[0].status).toBe('RESOLVED');
    expect(invResolved.body.movements.length).toBeGreaterThanOrEqual(4);

    // Placing and completing a customer order MUST NOT auto-deduct ingredient stock
    const ordRes = await request(instance.app)
      .post('/api/public/orders')
      .set('X-Customer-Session', env.custAToken)
      .send({
        customerName: 'Aarav',
        customerPhone: '9841000001',
        items: [{ menuItemId: env.momo.id, addonIds: [], quantity: 2, specialInstructions: '' }],
      });
    expect(ordRes.status).toBe(201);
    const ordId = ordRes.body.order.id as string;
    await env.chefAgent.post(`/api/kitchen/orders/${ordId}/transition`).send({ nextStatus: 'ACCEPTED' });
    await env.chefAgent.post(`/api/kitchen/orders/${ordId}/transition`).send({ nextStatus: 'PREPARING' });
    await env.chefAgent.post(`/api/kitchen/orders/${ordId}/transition`).send({ nextStatus: 'READY' });
    await env.chefAgent.post(`/api/kitchen/orders/${ordId}/transition`).send({ nextStatus: 'COMPLETED' });

    const invAfterOrder = await env.ownerAgent.get('/api/admin/inventory');
    expect(invAfterOrder.body.ingredients[0].currentQuantity).toBe(10);
  });

  it('computes accurate financial reports excluding VOID bills & unverified/rejected payments and enforces Owner/Admin RBAC', async () => {
    const env = await seedEnvironment();

    // Waiter & Chef strictly receive 403 on financial reports
    expect((await env.waiterAgent.get('/api/admin/reports/financial?period=DAILY')).status).toBe(403);
    expect((await env.chefAgent.get('/api/admin/reports/financial?period=DAILY')).status).toBe(403);
    expect((await env.waiterAgent.get('/api/reports/summary')).status).toBe(403);
    expect((await env.chefAgent.get('/api/reports/summary')).status).toBe(403);

    // Order 1 -> PAID via verified ESEWA with 10% discount (subtotal 400 -> disc 40 -> taxable 360 -> SC 36 -> VAT base 396 -> VAT 51.48 -> total 447.48)
    const ord1Res = await request(instance.app)
      .post('/api/public/orders')
      .set('X-Customer-Session', env.custAToken)
      .send({
        customerName: 'Aarav',
        customerPhone: '9841000001',
        items: [{ menuItemId: env.momo.id, addonIds: [], quantity: 2, specialInstructions: '' }],
      });
    const ord1 = ord1Res.body.order;

    const bill1Res = await request(instance.app)
      .post('/api/public/bills/individual')
      .set('X-Customer-Session', env.custAToken)
      .send({ orderId: ord1.id });
    expect(bill1Res.status).toBe(201);
    const bill1 = bill1Res.body.bill;

    await env.ownerAgent.post(`/api/admin/bills/${bill1.id}/discount`).send({
      discountType: 'PERCENTAGE',
      value: 10,
      reason: 'Regular guest',
    });

    const expectedBill1 = calculateBillTotals({
      subtotal: 400,
      discountType: 'PERCENTAGE',
      discountValue: 10,
      vatPercent: 13,
      serviceChargeEnabled: true,
      serviceChargePercent: 10,
    });

    const pay1Res = await request(instance.app)
      .post('/api/public/payments')
      .set('X-Customer-Session', env.custAToken)
      .send({
        billId: bill1.id,
        method: 'ESEWA',
        transactionReference: 'ESW-777888',
      });
    expect(pay1Res.status).toBe(201);
    await env.ownerAgent.post(`/api/admin/payments/${pay1Res.body.payment.id}/verify`).send({
      decision: 'APPROVE',
      note: 'Verified in eSewa portal',
    });

    // Order 2 -> UNPAID bill with 1 REJECTED Khalti payment and 1 SUBMITTED_FOR_VERIFICATION Khalti payment
    const ord2Res = await request(instance.app)
      .post('/api/public/orders')
      .set('X-Customer-Session', env.custBToken)
      .send({
        customerName: 'Sita',
        customerPhone: '9841000002',
        items: [{ menuItemId: env.curry.id, addonIds: [], quantity: 1, specialInstructions: '' }],
      });
    const ord2 = ord2Res.body.order;
    const bill2Res = await request(instance.app)
      .post('/api/public/bills/individual')
      .set('X-Customer-Session', env.custBToken)
      .send({ orderId: ord2.id });
    const bill2 = bill2Res.body.bill;
    const expectedBill2 = calculateBillTotals({
      subtotal: 500,
      vatPercent: 13,
      serviceChargeEnabled: true,
      serviceChargePercent: 10,
    });

    const pay2Bad = await request(instance.app)
      .post('/api/public/payments')
      .set('X-Customer-Session', env.custBToken)
      .send({
        billId: bill2.id,
        method: 'KHALTI',
        transactionReference: 'KHL-FAKE-1',
      });
    await env.ownerAgent.post(`/api/admin/payments/${pay2Bad.body.payment.id}/verify`).send({
      decision: 'REJECT',
      note: 'Reference not found in statement',
    });

    const pay2Pending = await request(instance.app)
      .post('/api/public/payments')
      .set('X-Customer-Session', env.custBToken)
      .send({
        billId: bill2.id,
        method: 'KHALTI',
        transactionReference: 'KHL-REAL-2',
      });
    expect(pay2Pending.status).toBe(201);

    // Order 3 -> Cancelled via approved customer request -> its bill becomes VOID
    const ord3Res = await request(instance.app)
      .post('/api/public/orders')
      .set('X-Customer-Session', env.custAToken)
      .send({
        customerName: 'Aarav',
        customerPhone: '9841000001',
        items: [{ menuItemId: env.momo.id, addonIds: [], quantity: 1, specialInstructions: '' }],
      });
    await request(instance.app)
      .post('/api/public/bills/individual')
      .set('X-Customer-Session', env.custAToken)
      .send({ orderId: ord3Res.body.order.id });
    const cancelReqRes = await request(instance.app)
      .post(`/api/public/orders/${ord3Res.body.order.id}/requests`)
      .set('X-Customer-Session', env.custAToken)
      .send({ requestType: 'CANCEL', reason: 'Ordered by mistake' });
    await env.ownerAgent
      .post(`/api/staff/order-requests/${cancelReqRes.body.request.id}/decide`)
      .send({ decision: 'APPROVE', decisionNote: 'Cancelled before cooking' });

    const repRes = await env.ownerAgent.get('/api/admin/reports/financial?period=DAILY');
    expect(repRes.status).toBe(200);
    const r = repRes.body.report;

    // Ensure no "profit" key exists anywhere in the report payload
    expect(JSON.stringify(r).toLowerCase()).not.toContain('profit');

    // Gross sales = 400 (bill1) + 500 (bill2); VOID bill3 excluded!
    expect(r.grossSales).toBe(900);
    expect(r.discountsTotal).toBe(expectedBill1.discountAmount);
    expect(r.netSalesBeforeTax).toBe(900 - expectedBill1.discountAmount);
    expect(r.serviceChargesCollected).toBe(expectedBill1.serviceChargeAmount);
    expect(r.vatCollected).toBe(expectedBill1.vatAmount);
    expect(r.totalPaymentsReceived).toBe(expectedBill1.totalAmount);
    expect(r.paymentMethodBreakdown.ESEWA).toBe(expectedBill1.totalAmount);
    expect(r.paymentMethodBreakdown.KHALTI).toBe(0);
    expect(r.pendingPaymentsAmount).toBe(expectedBill2.totalAmount);
    expect(r.unpaidBillsAmount).toBe(expectedBill2.totalAmount);
    expect(r.voidedBillsCount).toBe(1);
    expect(r.rejectedPaymentsExcludedCount).toBe(1);
    expect(r.orderCount).toBe(2);

    // Period validation & filters
    expect(
      (
        await env.ownerAgent.get(
          '/api/admin/reports/financial?period=CUSTOM&startDate=2026-12-10&endDate=2026-12-01'
        )
      ).status
    ).toBe(400);
    const filteredPaid = await env.ownerAgent.get(
      '/api/admin/reports/financial?period=MONTHLY&billStatus=PAID&paymentMethod=ESEWA'
    );
    expect(filteredPaid.status).toBe(200);
    expect(filteredPaid.body.report.grossSales).toBe(400);
  });

  it('delivers persistent role/session-scoped notifications with cross-customer and cross-role isolation', async () => {
    const env = await seedEnvironment();
    const port = await startLiveServer(instance);

    const custASocket = createClientSocket(`http://127.0.0.1:${port}`, {
      auth: { customerSessionToken: env.custAToken },
      transports: ['websocket'],
    });
    const custBSocket = createClientSocket(`http://127.0.0.1:${port}`, {
      auth: { customerSessionToken: env.custBToken },
      transports: ['websocket'],
    });
    openSockets.push(custASocket, custBSocket);

    await Promise.all([
      new Promise<void>((res) => custASocket.on('connect', () => res())),
      new Promise<void>((res) => custBSocket.on('connect', () => res())),
    ]);

    const custANotifs: Array<{ id: string; type: string }> = [];
    const custBNotifs: Array<{ id: string; type: string }> = [];
    custASocket.on('notification:new', (n) => custANotifs.push(n));
    custBSocket.on('notification:new', (n) => custBNotifs.push(n));

    // Customer A places an order and chef marks READY
    const ordRes = await request(instance.app)
      .post('/api/public/orders')
      .set('X-Customer-Session', env.custAToken)
      .send({
        customerName: 'Aarav',
        customerPhone: '9841000001',
        items: [{ menuItemId: env.momo.id, addonIds: [], quantity: 1, specialInstructions: '' }],
      });
    const ordId = ordRes.body.order.id as string;

    await env.chefAgent.post(`/api/kitchen/orders/${ordId}/transition`).send({ nextStatus: 'ACCEPTED' });
    await env.chefAgent.post(`/api/kitchen/orders/${ordId}/transition`).send({ nextStatus: 'PREPARING' });
    await env.chefAgent.post(`/api/kitchen/orders/${ordId}/transition`).send({ nextStatus: 'READY' });

    await new Promise((r) => setTimeout(r, 120));

    // Customer A received ORDER_READY, Customer B received NOTHING
    expect(custANotifs.some((n) => n.type === 'ORDER_READY')).toBe(true);
    expect(custBNotifs).toHaveLength(0);

    const listA = await request(instance.app)
      .get('/api/public/notifications')
      .set('X-Customer-Session', env.custAToken);
    expect(listA.status).toBe(200);
    expect(listA.body.unreadCount).toBeGreaterThanOrEqual(1);
    const notifAId = listA.body.notifications[0].id as string;

    // Customer B CANNOT read or mark Customer A's notification read
    const crossRead = await request(instance.app)
      .patch(`/api/public/notifications/${notifAId}/read`)
      .set('X-Customer-Session', env.custBToken);
    expect(crossRead.status).toBe(403);

    // Customer A marks read & read-all cleanly
    const markOne = await request(instance.app)
      .patch(`/api/public/notifications/${notifAId}/read`)
      .set('X-Customer-Session', env.custAToken);
    expect(markOne.status).toBe(200);
    expect(markOne.body.notification.isRead).toBe(true);

    const markAll = await request(instance.app)
      .post('/api/public/notifications/read-all')
      .set('X-Customer-Session', env.custAToken);
    expect(markAll.status).toBe(200);

    const listAAfter = await request(instance.app)
      .get('/api/public/notifications')
      .set('X-Customer-Session', env.custAToken);
    expect(listAAfter.body.unreadCount).toBe(0);

    // Low-stock alert goes only to Admin/Owner, NOT Waiter or Chef
    await env.ownerAgent.post('/api/admin/inventory/ingredients').send({
      nameEn: 'Butter',
      unit: 'kg',
      currentQuantity: 1,
      minThreshold: 5,
    });
    const waiterNotifs = (await env.waiterAgent.get('/api/staff/notifications')).body.notifications;
    const chefNotifs = (await env.chefAgent.get('/api/staff/notifications')).body.notifications;
    expect(waiterNotifs.some((n: { type: string }) => n.type === 'LOW_STOCK_ALERT')).toBe(false);
    expect(chefNotifs.some((n: { type: string }) => n.type === 'LOW_STOCK_ALERT')).toBe(false);
  });

  it('handles customer cancellation & modification requests with concurrent decision locks and post-payment financial adjustment safety', async () => {
    const env = await seedEnvironment();

    // 1. Place order for Customer A
    const ordRes = await request(instance.app)
      .post('/api/public/orders')
      .set('X-Customer-Session', env.custAToken)
      .send({
        customerName: 'Aarav',
        customerPhone: '9841000001',
        items: [{ menuItemId: env.momo.id, addonIds: [], quantity: 1, specialInstructions: '' }],
      });
    const ord = ordRes.body.order;

    // Customer B CANNOT request change on Customer A's order
    const hijackedReq = await request(instance.app)
      .post(`/api/public/orders/${ord.id}/requests`)
      .set('X-Customer-Session', env.custBToken)
      .send({ requestType: 'CANCEL', reason: 'Malicious cancel' });
    expect(hijackedReq.status).toBe(403);

    // Unavailable item rejected on modification request
    const unavailReq = await request(instance.app)
      .post(`/api/public/orders/${ord.id}/requests`)
      .set('X-Customer-Session', env.custAToken)
      .send({
        requestType: 'MODIFY',
        reason: 'Want unavailable dish',
        items: [
          {
            menuItemId: env.unavailableItem.id,
            addonIds: [],
            quantity: 1,
            specialInstructions: '',
          },
        ],
      });
    expect(unavailReq.status).toBe(409);

    // Valid modification request (add 2 Steam Momo + 1 Butter Chicken -> subtotal 900)
    const modReqRes = await request(instance.app)
      .post(`/api/public/orders/${ord.id}/requests`)
      .set('X-Customer-Session', env.custAToken)
      .send({
        requestType: 'MODIFY',
        reason: 'Adding Butter Chicken for friend',
        items: [
          { menuItemId: env.momo.id, addonIds: [], quantity: 2, specialInstructions: '' },
          { menuItemId: env.curry.id, addonIds: [], quantity: 1, specialInstructions: '' },
        ],
      });
    expect(modReqRes.status).toBe(201);
    const modReqId = modReqRes.body.request.id as string;

    // Duplicate concurrent PENDING request on same order blocked (409)
    const dupReq = await request(instance.app)
      .post(`/api/public/orders/${ord.id}/requests`)
      .set('X-Customer-Session', env.custAToken)
      .send({ requestType: 'CANCEL', reason: 'Changed mind again' });
    expect(dupReq.status).toBe(409);

    // Waiter approves unpaid MODIFY request
    const approveMod = await env.waiterAgent
      .post(`/api/staff/order-requests/${modReqId}/decide`)
      .send({ decision: 'APPROVE', expectedVersion: 1 });
    expect(approveMod.status).toBe(200);
    expect(approveMod.body.request.status).toBe('APPROVED');
    expect(approveMod.body.request.resultingSnapshot.subtotal).toBe(900);

    // Duplicate approval on already-decided request blocked (409)
    const doubleApprove = await env.ownerAgent
      .post(`/api/staff/order-requests/${modReqId}/decide`)
      .send({ decision: 'APPROVE' });
    expect(doubleApprove.status).toBe(409);

    // 2. Now bill and confirm CASH payment on this modified order
    const billRes = await request(instance.app)
      .post('/api/public/bills/individual')
      .set('X-Customer-Session', env.custAToken)
      .send({ orderId: ord.id });
    const bill = billRes.body.bill;
    await env.ownerAgent.post(`/api/admin/bills/${bill.id}/confirm-cash`).send({
      note: 'Paid full cash',
    });

    // Customer requests CANCEL after order was PAID
    const postPayCancel = await request(instance.app)
      .post(`/api/public/orders/${ord.id}/requests`)
      .set('X-Customer-Session', env.custAToken)
      .send({ requestType: 'CANCEL', reason: 'Emergency leave' });
    expect(postPayCancel.status).toBe(201);
    const postPayReqId = postPayCancel.body.request.id as string;

    // Waiter CANNOT approve cancellation once verified payments exist (requires Owner/Admin -> 403)
    const waiterAttempt = await env.waiterAgent
      .post(`/api/staff/order-requests/${postPayReqId}/decide`)
      .send({ decision: 'APPROVE' });
    expect(waiterAttempt.status).toBe(403);

    // Owner approves post-payment cancellation -> preserves verified payment & creates REFUND_PENDING adjustment
    const ownerApprove = await env.ownerAgent
      .post(`/api/staff/order-requests/${postPayReqId}/decide`)
      .send({ decision: 'APPROVE', decisionNote: 'Manager approved cash refund' });
    expect(ownerApprove.status).toBe(200);
    expect(ownerApprove.body.request.status).toBe('APPROVED');
    expect(ownerApprove.body.request.financialAdjustment).toBeTruthy();
    expect(ownerApprove.body.request.financialAdjustment.adjustmentType).toBe('REFUND_PENDING');
    expect(ownerApprove.body.request.financialAdjustment.status).toBe('PENDING');
    expect(ownerApprove.body.request.financialAdjustment.amount).toBe(bill.totalAmount);

    // Financial history (verified payment + receipt) MUST still be intact!
    const billsAfterRes = await env.ownerAgent.get('/api/admin/bills');
    const updatedBill = (billsAfterRes.body.bills as Array<{ id: string; payments: Array<{ status: string }> }>).find(
      (b) => b.id === bill.id
    );
    expect(updatedBill).toBeTruthy();
    expect(updatedBill!.payments.some((p) => p.status === 'VERIFIED')).toBe(true);

    // Owner settles the pending refund adjustment
    const adjId = ownerApprove.body.request.financialAdjustment.id as string;
    const settleRes = await env.ownerAgent
      .post(`/api/admin/financial-adjustments/${adjId}/settle`)
      .send({ note: 'Cash handed back to guest' });
    expect(settleRes.status).toBe(200);
    expect(settleRes.body.adjustment.status).toBe('SETTLED');
  });
});
