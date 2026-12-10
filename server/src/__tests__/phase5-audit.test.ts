import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { io as createClientSocket, type Socket } from 'socket.io-client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApp, type AppInstance } from '../app.js';

const VALID_PNG_BYTES = Buffer.from(
  '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082',
  'hex'
);

async function startLiveServer(instance: AppInstance): Promise<number> {
  await new Promise<void>((resolve) => {
    instance.httpServer.listen(0, '127.0.0.1', () => resolve());
  });
  const addr = instance.httpServer.address();
  if (!addr || typeof addr === 'string') {
    throw new Error('Failed to bind ephemeral HTTP port');
  }
  return addr.port;
}

describe('Phase 5 Final Audit — Two-Customer E2E, Financial Integrity & Security', () => {
  let instance: AppInstance;
  let tempRootDir: string;
  let tempUploadDir: string;
  const openSockets: Socket[] = [];

  beforeEach(() => {
    tempRootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rms-phase5-audit-'));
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

  async function loginAs(
    username: string,
    pin: string,
    portal: 'ADMIN' | 'KITCHEN' | 'WAITER'
  ) {
    const agent = request.agent(instance.app);
    const res = await agent.post('/api/auth/login').send({ username, pin, portal });
    expect(res.status).toBe(200);
    return { agent, staff: res.body.staff };
  }

  async function seedAuditEnvironment() {
    const { agent: ownerAgent, staff: ownerStaff } = await loginAs('owner', '1234', 'ADMIN');

    await ownerAgent.put('/api/admin/settings').send({
      restaurantName: 'Himalayan Heritage Kitchen',
      phone: '+977-1-5550101',
      whatsapp: '+977-9800000005',
      email: 'audit@heritage.example',
      address: 'Jhamsikhel, Lalitpur',
      vatPercent: 13,
      serviceChargeEnabled: true,
      serviceChargePercent: 10,
      defaultLanguage: 'en',
      receiptHeader: 'Authentic Nepalese Cuisine',
      receiptFooter: 'Dhanyabad!',
    });

    const adminRes = await ownerAgent.post('/api/admin/staff').send({
      username: 'manager1',
      fullName: 'Manager Sita',
      role: 'ADMIN',
      pin: '2222',
    });
    const chefRes = await ownerAgent.post('/api/admin/staff').send({
      username: 'chef1',
      fullName: 'Chef Hari',
      role: 'CHEF',
      pin: '3333',
    });
    await ownerAgent.post('/api/admin/staff').send({
      username: 'kitchen',
      fullName: 'Kitchen Shared',
      role: 'CHEF',
      pin: '4444',
    });
    await ownerAgent.post('/api/admin/staff').send({
      username: 'waiter1',
      fullName: 'Waiter Ram',
      role: 'WAITER',
      pin: '5555',
    });

    await ownerAgent.put('/api/admin/payment-configs/ESEWA').send({
      isEnabled: true,
      displayNameEn: 'eSewa',
      displayNameNe: 'इ-सेवा',
      accountName: 'Himalayan Heritage Kitchen',
      accountNumber: '9800000005',
      bankName: '',
      instructionsEn: 'Pay via eSewa and upload proof.',
      instructionsNe: 'eSewa बाट तिर्नुहोस्।',
    });

    const tableRes = await ownerAgent.post('/api/admin/tables').send({
      tableNumber: 'T5',
      label: 'Courtyard VIP',
      capacity: 6,
    });
    const tableT6Res = await ownerAgent.post('/api/admin/tables').send({
      tableNumber: 'T6',
      label: 'Garden Side',
      capacity: 4,
    });

    const catRes = await ownerAgent.post('/api/admin/menu/categories').send({
      nameEn: 'Signature Bowls & Momos',
    });

    const momoRes = await ownerAgent.post('/api/admin/menu/items').send({
      categoryId: catRes.body.category.id,
      nameEn: 'Steamed Buff Momo',
      basePrice: 220,
      sizes: [
        { nameEn: 'Regular', priceDelta: 0, isDefault: true },
        { nameEn: 'Large', priceDelta: 80, isDefault: false },
      ],
      addons: [{ groupNameEn: 'Extras', nameEn: 'Extra Chutney', price: 40, isAvailable: true }],
    });

    const thukpaRes = await ownerAgent.post('/api/admin/menu/items').send({
      categoryId: catRes.body.category.id,
      nameEn: 'Chicken Thukpa',
      basePrice: 310,
      sizes: [{ nameEn: 'Full', priceDelta: 0, isDefault: true }],
      addons: [{ groupNameEn: 'Extras', nameEn: 'Extra Egg', price: 50, isAvailable: true }],
    });

    return {
      ownerAgent,
      ownerStaff,
      adminStaff: adminRes.body.staff,
      chefStaff: chefRes.body.staff,
      tableT5: tableRes.body.table,
      tableT6: tableT6Res.body.table,
      momoItem: momoRes.body.item,
      thukpaItem: thukpaRes.body.item,
    };
  }

  it('executes full two-customer T5 end-to-end flow: isolated sessions -> READY popups -> combined bill -> eSewa verification -> approval -> paid orders -> receipt', async () => {
    const env = await seedAuditEnvironment();
    const port = await startLiveServer(instance);

    // 1. Two independent customer sessions at Table T5 (plus unrelated Customer C)
    const custARes = await request(instance.app)
      .post('/api/public/customer-sessions')
      .send({ qrToken: env.tableT5.qrToken, customerName: 'Customer A' });
    const custBRes = await request(instance.app)
      .post('/api/public/customer-sessions')
      .send({ qrToken: env.tableT5.qrToken, customerName: 'Customer B' });
    const custCRes = await request(instance.app)
      .post('/api/public/customer-sessions')
      .send({ qrToken: env.tableT6.qrToken, customerName: 'Customer C' });

    const tokenA = custARes.body.sessionToken as string;
    const tokenB = custBRes.body.sessionToken as string;
    const tokenC = custCRes.body.sessionToken as string;
    expect(custARes.body.session.id).toBeTruthy();
    expect(custBRes.body.session.id).toBeTruthy();
    expect(custARes.body.session.id).not.toBe(custBRes.body.session.id);

    const readyEventsA: Array<{ id: string; status: string }> = [];
    const readyEventsB: Array<{ id: string; status: string }> = [];

    const sockA = createClientSocket(`http://127.0.0.1:${port}`, {
      auth: { customerSessionToken: tokenA },
      transports: ['websocket'],
    });
    const sockB = createClientSocket(`http://127.0.0.1:${port}`, {
      auth: { customerSessionToken: tokenB },
      transports: ['websocket'],
    });
    openSockets.push(sockA, sockB);

    await Promise.all([
      new Promise<void>((res) => sockA.on('connect', () => res())),
      new Promise<void>((res) => sockB.on('connect', () => res())),
    ]);

    sockA.on('order:updated', (ord: { id: string; status: string }) => {
      if (ord.status === 'READY') readyEventsA.push(ord);
    });
    sockB.on('order:updated', (ord: { id: string; status: string }) => {
      if (ord.status === 'READY') readyEventsB.push(ord);
    });

    // 2. Customer A & B place separate orders at Table T5 (untrusted client totals must be ignored by Zod/server)
    // Customer A: 2x Buff Momo Large (220 + 80) + Extra Chutney (40) = 340 * 2 = 680
    const largeSize = env.momoItem.sizes.find((s: { nameEn: string }) => s.nameEn === 'Large');
    const chutneyAddon = env.momoItem.addons[0];

    const ordARes = await request(instance.app)
      .post('/api/public/orders')
      .set('X-Customer-Session', tokenA)
      .send({
        customerName: 'Alice T5',
        customerPhone: '9841111111',
        totalAmount: 1, // untrusted client override must have no effect
        items: [
          {
            menuItemId: env.momoItem.id,
            sizeId: largeSize.id,
            spiceLevel: 'HOT',
            addonIds: [chutneyAddon.id],
            quantity: 2,
            specialInstructions: 'Extra hot chutney on side',
          },
        ],
      });
    expect(ordARes.status).toBe(201);
    const ordA = ordARes.body.order;
    expect(ordA.subtotal).toBe(680);

    // Customer B: 1x Chicken Thukpa (310) + Extra Egg (50) = 360
    const eggAddon = env.thukpaItem.addons[0];
    const ordBRes = await request(instance.app)
      .post('/api/public/orders')
      .set('X-Customer-Session', tokenB)
      .send({
        customerName: 'Bob T5',
        customerPhone: '9842222222',
        items: [
          {
            menuItemId: env.thukpaItem.id,
            addonIds: [eggAddon.id],
            quantity: 1,
          },
        ],
      });
    expect(ordBRes.status).toBe(201);
    const ordB = ordBRes.body.order;
    expect(ordB.subtotal).toBe(360);

    // 3. Verify orders and tracking sessions remain completely independent
    const listA = await request(instance.app)
      .get('/api/public/orders')
      .set('X-Customer-Session', tokenA);
    const listB = await request(instance.app)
      .get('/api/public/orders')
      .set('X-Customer-Session', tokenB);
    expect(listA.body.orders.map((o: { id: string }) => o.id)).toEqual([ordA.id]);
    expect(listB.body.orders.map((o: { id: string }) => o.id)).toEqual([ordB.id]);

    // 4. Chef logs into shared kitchen, switches to active Chef Hari, and marks BOTH orders READY
    const { agent: kitchenAgent } = await loginAs('kitchen', '4444', 'KITCHEN');
    const switchRes = await kitchenAgent
      .post('/api/auth/kitchen/select-chef')
      .send({ chefId: env.chefStaff.id, pin: '3333' });
    expect(switchRes.status).toBe(200);

    for (const order of [ordA, ordB]) {
      const claim = await kitchenAgent.post(`/api/kitchen/orders/${order.id}/claim`).send({});
      expect(claim.status).toBe(200);
      const acc = await kitchenAgent.post(`/api/kitchen/orders/${order.id}/transition`).send({
        nextStatus: 'ACCEPTED',
      });
      expect(acc.status).toBe(200);
      const prep = await kitchenAgent.post(`/api/kitchen/orders/${order.id}/transition`).send({
        nextStatus: 'PREPARING',
      });
      expect(prep.status).toBe(200);
      const rdy = await kitchenAgent.post(`/api/kitchen/orders/${order.id}/transition`).send({
        nextStatus: 'READY',
      });
      expect(rdy.status).toBe(200);
    }

    await new Promise((r) => setTimeout(r, 120));

    // 5. Verify Customer A & B only received READY popup trigger for their OWN order
    expect(readyEventsA).toHaveLength(1);
    expect(readyEventsA[0].id).toBe(ordA.id);
    expect(readyEventsB).toHaveLength(1);
    expect(readyEventsB[0].id).toBe(ordB.id);

    // 6. Verify neither customer can access or bill the other's private order
    expect(
      (
        await request(instance.app)
          .post('/api/public/bills/individual')
          .set('X-Customer-Session', tokenA)
          .send({ orderId: ordB.id })
      ).status
    ).toBe(403);
    expect(
      (
        await request(instance.app)
          .post('/api/public/bills/individual')
          .set('X-Customer-Session', tokenB)
          .send({ orderId: ordA.id })
      ).status
    ).toBe(403);

    // 7. Owner creates a combined table bill containing both eligible orders at Table T5
    // Combined subtotal = 680 + 360 = 1040.00
    // SC 10% = 104.00; VAT base = 1144.00; VAT 13% = 148.72; Total = 1292.72
    const combinedRes = await env.ownerAgent.post('/api/admin/bills/combined').send({
      tableId: env.tableT5.id,
      orderIds: [ordA.id, ordB.id],
    });
    expect(combinedRes.status).toBe(201);
    const combinedBill = combinedRes.body.bill;
    expect(combinedBill.billType).toBe('COMBINED_TABLE');
    expect(combinedBill.subtotal).toBe(1040);
    expect(combinedBill.serviceChargeAmount).toBe(104);
    expect(combinedBill.vatAmount).toBe(148.72);
    expect(combinedBill.totalAmount).toBe(1292.72);

    // Apply owner discount (Rs 40.00 fixed) -> taxable = 1000.00, SC = 100.00, VAT base = 1100.00, VAT 13% = 143.00, Total = 1243.00
    const discRes = await env.ownerAgent
      .post(`/api/admin/bills/${combinedBill.id}/discount`)
      .send({ discountType: 'FIXED', value: 40, reason: 'Table welcome courtesy' });
    expect(discRes.status).toBe(200);
    expect(discRes.body.bill.discountAmount).toBe(40);
    expect(discRes.body.bill.serviceChargeAmount).toBe(100);
    expect(discRes.body.bill.vatAmount).toBe(143);
    expect(discRes.body.bill.totalAmount).toBe(1243);

    // 8. Verify both orders are linked and neither can be billed again independently
    expect(combinedBill.orderIds).toHaveLength(2);
    expect(combinedBill.orderIds).toContain(ordA.id);
    expect(combinedBill.orderIds).toContain(ordB.id);

    expect(
      (
        await request(instance.app)
          .post('/api/public/bills/individual')
          .set('X-Customer-Session', tokenA)
          .send({ orderId: ordA.id })
      ).status
    ).toBe(409);
    expect(
      (
        await request(instance.app)
          .post('/api/public/bills/individual')
          .set('X-Customer-Session', tokenB)
          .send({ orderId: ordB.id })
      ).status
    ).toBe(409);

    // 9. Customer A uploads evidence and submits eSewa transaction reference for combined bill
    const evUpload = await request(instance.app)
      .post('/api/public/payments/upload-evidence')
      .set('X-Customer-Session', tokenA)
      .attach('evidence', VALID_PNG_BYTES, { filename: 'alice-esewa.png', contentType: 'image/png' });
    expect(evUpload.status).toBe(201);
    const evidenceUrl = evUpload.body.evidenceImageUrl as string;

    const payRes = await request(instance.app)
      .post('/api/public/payments')
      .set('X-Customer-Session', tokenA)
      .send({
        billId: combinedBill.id,
        method: 'ESEWA',
        transactionReference: 'ESW-T5-ALICE-01',
        evidenceImageUrl: evidenceUrl,
      });
    expect(payRes.status).toBe(201);
    const paymentA = payRes.body.payment;

    // 10. Payment MUST enter SUBMITTED_FOR_VERIFICATION, bill NOT PAID
    expect(paymentA.status).toBe('SUBMITTED_FOR_VERIFICATION');
    expect(payRes.body.bill.status).toBe('UNPAID');

    // 11. Verify Customer B CANNOT access Customer A's payment submission, evidence, or phone number
    expect(
      (await request(instance.app).get(evidenceUrl).set('X-Customer-Session', tokenB)).status
    ).toBe(403);
    expect((await request(instance.app).get(evidenceUrl)).status).toBe(401);

    const billsForB = await request(instance.app)
      .get('/api/public/bills')
      .set('X-Customer-Session', tokenB);
    expect(billsForB.status).toBe(200);
    expect(billsForB.body.bills).toHaveLength(1);
    const bViewOfCombined = billsForB.body.bills[0];
    expect(bViewOfCombined.id).toBe(combinedBill.id);
    // Customer B MUST NOT see Customer A's payment submission, transactionReference, evidenceUrl, or phone!
    expect(bViewOfCombined.payments).toEqual([]);
    const aliceOrderInBView = bViewOfCombined.orders.find((o: { id: string }) => o.id === ordA.id);
    expect(aliceOrderInBView.customerPhone).toBe('');

    // Unrelated Customer C cannot see combined bill at all
    const billsForC = await request(instance.app)
      .get('/api/public/bills')
      .set('X-Customer-Session', tokenC);
    expect(billsForC.body.bills).toEqual([]);

    // 12. Owner manually approves Customer A's payment
    const approveRes = await env.ownerAgent
      .post(`/api/admin/payments/${paymentA.id}/verify`)
      .send({ decision: 'APPROVE', note: 'Verified in eSewa merchant portal' });
    expect(approveRes.status).toBe(200);
    expect(approveRes.body.payment.status).toBe('VERIFIED');

    // 13. Combined bill becomes PAID
    expect(approveRes.body.bill.status).toBe('PAID');
    expect(approveRes.body.bill.paidAmount).toBe(1243);
    expect(approveRes.body.bill.remainingAmount).toBe(0);

    // 14. Both included orders reflect paid status for Customer A, Customer B, and Admin
    const ordersA = await request(instance.app)
      .get('/api/public/orders')
      .set('X-Customer-Session', tokenA);
    const ordersB = await request(instance.app)
      .get('/api/public/orders')
      .set('X-Customer-Session', tokenB);
    expect(ordersA.body.orders[0].billId).toBe(combinedBill.id);
    expect(ordersA.body.orders[0].billStatus).toBe('PAID');
    expect(ordersA.body.orders[0].isPaid).toBe(true);
    expect(ordersB.body.orders[0].billId).toBe(combinedBill.id);
    expect(ordersB.body.orders[0].billStatus).toBe('PAID');
    expect(ordersB.body.orders[0].isPaid).toBe(true);

    // 15. Combined receipt verification (Owner, Customer A, Customer B authorized; Customer C denied)
    expect(
      (await request(instance.app).get(`/api/public/receipts/${combinedBill.id}`).set('X-Customer-Session', tokenC))
        .status
    ).toBe(403);

    const receiptARes = await request(instance.app)
      .get(`/api/public/receipts/${combinedBill.id}`)
      .set('X-Customer-Session', tokenA);
    expect(receiptARes.status).toBe(200);
    const rcp = receiptARes.body.receipt;
    expect(rcp.receiptNumber).toMatch(/^RCP-/);
    expect(rcp.tableNumber).toBe('T5');
    expect(rcp.billType).toBe('COMBINED_TABLE');
    expect(rcp.items).toHaveLength(2);
    expect(rcp.items.map((i: { itemNameEn: string }) => i.itemNameEn).sort()).toEqual([
      'Chicken Thukpa',
      'Steamed Buff Momo',
    ]);
    expect(rcp.subtotal).toBe(1040);
    expect(rcp.discountAmount).toBe(40);
    expect(rcp.serviceChargePercent).toBe(10);
    expect(rcp.serviceChargeAmount).toBe(100);
    expect(rcp.vatPercent).toBe(13);
    expect(rcp.vatAmount).toBe(143);
    expect(rcp.totalAmount).toBe(1243);
    expect(rcp.transactionReference).toBe('ESW-T5-ALICE-01');

    // Customer B is authorized under combined-bill rules to view the receipt, without seeing Alice's txRef
    const receiptBRes = await request(instance.app)
      .get(`/api/public/receipts/${combinedBill.id}`)
      .set('X-Customer-Session', tokenB);
    expect(receiptBRes.status).toBe(200);
    expect(receiptBRes.body.receipt.totalAmount).toBe(1243);
    expect(receiptBRes.body.receipt.transactionReference).toBe('');
  });

  it('enforces authorization boundaries, duplicate/concurrency guards, and immutable financial audit history', async () => {
    const env = await seedAuditEnvironment();
    const { agent: adminAgent } = await loginAs('manager1', '2222', 'ADMIN');
    const { agent: waiterAgent } = await loginAs('waiter1', '5555', 'WAITER');

    // Admin CANNOT modify or change PIN of primary Owner
    expect(
      (
        await adminAgent
          .patch(`/api/admin/staff/${env.ownerStaff.id}`)
          .send({ fullName: 'Hijacked', isActive: false })
      ).status
    ).toBe(403);
    expect(
      (await adminAgent.post(`/api/admin/staff/${env.ownerStaff.id}/pin`).send({ pin: '9999' }))
        .status
    ).toBe(403);

    // Customers A & B at Table T5 with individual bills
    const custARes = await request(instance.app)
      .post('/api/public/customer-sessions')
      .send({ qrToken: env.tableT5.qrToken });
    const custBRes = await request(instance.app)
      .post('/api/public/customer-sessions')
      .send({ qrToken: env.tableT5.qrToken });
    const tokenA = custARes.body.sessionToken as string;
    const tokenB = custBRes.body.sessionToken as string;

    const ordARes = await request(instance.app)
      .post('/api/public/orders')
      .set('X-Customer-Session', tokenA)
      .send({
        customerName: 'Solo A',
        customerPhone: '9841000011',
        items: [{ menuItemId: env.momoItem.id, quantity: 1 }],
      });
    const ordBRes = await request(instance.app)
      .post('/api/public/orders')
      .set('X-Customer-Session', tokenB)
      .send({
        customerName: 'Solo B',
        customerPhone: '9841000022',
        items: [{ menuItemId: env.thukpaItem.id, quantity: 1 }],
      });

    // Concurrent attempts to create combined bills containing the same order: ONLY ONE succeeds
    const [conc1, conc2] = await Promise.all([
      env.ownerAgent.post('/api/admin/bills/combined').send({
        tableId: env.tableT5.id,
        orderIds: [ordARes.body.order.id],
      }),
      env.ownerAgent.post('/api/admin/bills/combined').send({
        tableId: env.tableT5.id,
        orderIds: [ordARes.body.order.id],
      }),
    ]);
    const concStatuses = [conc1.status, conc2.status].sort((a, b) => a - b);
    expect(concStatuses).toEqual([201, 409]);

    const billAId = conc1.status === 201 ? conc1.body.bill.id : conc2.body.bill.id;

    // Bill B created individually by Customer B
    const billBRes = await request(instance.app)
      .post('/api/public/bills/individual')
      .set('X-Customer-Session', tokenB)
      .send({ orderId: ordBRes.body.order.id });
    expect(billBRes.status).toBe(201);
    const billBId = billBRes.body.bill.id;

    // Cross-customer individual bill & receipt denial
    expect(
      (await request(instance.app).get(`/api/public/receipts/${billBId}`).set('X-Customer-Session', tokenA))
        .status
    ).toBe(403);

    // Customer A submits eSewa payment on Bill A
    const subPayRes = await request(instance.app)
      .post('/api/public/payments')
      .set('X-Customer-Session', tokenA)
      .send({
        billId: billAId,
        method: 'ESEWA',
        transactionReference: 'ESW-FIRST-FAIL',
      });
    expect(subPayRes.status).toBe(201);
    const firstPayId = subPayRes.body.payment.id;

    // Waiter forbidden from verifying online payment, confirming cash, or applying discount
    expect(
      (
        await waiterAgent
          .post(`/api/admin/payments/${firstPayId}/verify`)
          .send({ decision: 'APPROVE', note: 'Nope' })
      ).status
    ).toBe(403);
    expect(
      (
        await waiterAgent
          .post(`/api/admin/bills/${billBId}/confirm-cash`)
          .send({ note: 'Trying cash' })
      ).status
    ).toBe(403);
    expect(
      (
        await waiterAgent
          .post(`/api/admin/bills/${billBId}/discount`)
          .send({ discountType: 'FIXED', value: 10, reason: 'Unauthorized' })
      ).status
    ).toBe(403);

    // Failed verification (missing/short rejection reason) leaves payment & bill untouched
    expect(
      (
        await env.ownerAgent
          .post(`/api/admin/payments/${firstPayId}/verify`)
          .send({ decision: 'REJECT', note: 'no' })
      ).status
    ).toBe(400);

    // Reject with proper reason -> preserves rejected history + note
    const rejRes = await env.ownerAgent
      .post(`/api/admin/payments/${firstPayId}/verify`)
      .send({ decision: 'REJECT', note: 'Screenshot blurry and reference missing' });
    expect(rejRes.status).toBe(200);
    expect(rejRes.body.payment.status).toBe('REJECTED');

    // Discount blocked while online payment awaits verification -> now bill is clear, Customer A submits new valid payment
    const secondPayRes = await request(instance.app)
      .post('/api/public/payments')
      .set('X-Customer-Session', tokenA)
      .send({
        billId: billAId,
        method: 'ESEWA',
        transactionReference: 'ESW-SECOND-OK',
      });
    expect(secondPayRes.status).toBe(201);
    const secondPayId = secondPayRes.body.payment.id;

    // Duplicate submission while awaiting verification returns 409
    expect(
      (
        await request(instance.app)
          .post('/api/public/payments')
          .set('X-Customer-Session', tokenA)
          .send({
            billId: billAId,
            method: 'ESEWA',
            transactionReference: 'ESW-DUP-TRY',
          })
      ).status
    ).toBe(409);

    // Discount blocked while online payment is SUBMITTED_FOR_VERIFICATION
    expect(
      (
        await env.ownerAgent
          .post(`/api/admin/bills/${billAId}/discount`)
          .send({ discountType: 'FIXED', value: 10, reason: 'Blocked mid-verify' })
      ).status
    ).toBe(409);

    // Approve second payment -> PAID
    const okRes = await env.ownerAgent
      .post(`/api/admin/payments/${secondPayId}/verify`)
      .send({ decision: 'APPROVE', note: 'Confirmed' });
    expect(okRes.status).toBe(200);
    expect(okRes.body.bill.status).toBe('PAID');

    // Duplicate approval returns 409
    expect(
      (
        await env.ownerAgent
          .post(`/api/admin/payments/${secondPayId}/verify`)
          .send({ decision: 'APPROVE', note: 'Again' })
      ).status
    ).toBe(409);

    // Paid bill cannot have discounts applied or new payments submitted
    expect(
      (
        await env.ownerAgent
          .post(`/api/admin/bills/${billAId}/discount`)
          .send({ discountType: 'FIXED', value: 10, reason: 'After paid' })
      ).status
    ).toBe(400);
    expect(
      (
        await request(instance.app)
          .post('/api/public/payments')
          .set('X-Customer-Session', tokenA)
          .send({ billId: billAId, method: 'CASH', transactionReference: '' })
      ).status
    ).toBe(400);

    // Immutable verification logs check
    const logsFirst = await env.ownerAgent.get(`/api/admin/payments/${firstPayId}/verifications`);
    expect(logsFirst.status).toBe(200);
    expect(logsFirst.body.verifications.map((v: { action: string }) => v.action)).toEqual([
      'SUBMITTED',
      'REJECTED',
    ]);
    expect(logsFirst.body.verifications[1].note).toBe('Screenshot blurry and reference missing');

    const logsSecond = await env.ownerAgent.get(`/api/admin/payments/${secondPayId}/verifications`);
    expect(logsSecond.body.verifications.map((v: { action: string }) => v.action)).toEqual([
      'SUBMITTED',
      'APPROVED',
    ]);
  });
});
