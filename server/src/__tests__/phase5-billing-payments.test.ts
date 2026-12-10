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

describe('Phase 5 — Billing Engine, Payments, Discounts, Receipts & Security', () => {
  let instance: AppInstance;
  let tempUploadDir: string;

  beforeEach(() => {
    tempUploadDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rms-phase5-uploads-'));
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
    const privateDir = path.resolve(tempUploadDir, '..', 'private_evidence');
    if (fs.existsSync(privateDir)) {
      fs.rmSync(privateDir, { recursive: true, force: true });
    }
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

  async function setupScenario() {
    const { agent: ownerAgent, cookie: ownerCookie } = await loginAs('owner', '1234', 'ADMIN');

    await ownerAgent.put('/api/admin/settings').send({
      restaurantName: 'Royal Durbar Kitchen',
      phone: '+977-1-4411223',
      whatsapp: '+977-9800000009',
      email: 'billing@royaldurbar.example',
      address: 'Durbar Marg, Kathmandu',
      vatPercent: 13,
      serviceChargeEnabled: true,
      serviceChargePercent: 10,
      defaultLanguage: 'en',
      receiptHeader: 'Thank you for dining',
      receiptFooter: 'See you soon!',
    });

    await ownerAgent.post('/api/admin/staff').send({
      username: 'kitchen',
      fullName: 'Chef A',
      role: 'CHEF',
      pin: '3333',
    });
    await ownerAgent.post('/api/admin/staff').send({
      username: 'waiter1',
      fullName: 'Waiter Ram',
      role: 'WAITER',
      pin: '5555',
    });

    // Configure eSewa account details
    await ownerAgent.put('/api/admin/payment-configs/ESEWA').send({
      isEnabled: true,
      displayNameEn: 'eSewa',
      displayNameNe: 'इ-सेवा',
      accountName: 'Royal Durbar Kitchen',
      accountNumber: '9800000009',
      bankName: '',
      instructionsEn: 'Send to eSewa ID 9800000009 and enter ref code.',
      instructionsNe: 'eSewa ID मा पठाउनुहोस्।',
    });

    const tableRes = await ownerAgent.post('/api/admin/tables').send({
      tableNumber: 'T2',
      label: 'Balcony',
      capacity: 4,
    });
    const catRes = await ownerAgent.post('/api/admin/menu/categories').send({ nameEn: 'Momos' });
    const itemRes = await ownerAgent.post('/api/admin/menu/items').send({
      categoryId: catRes.body.category.id,
      nameEn: 'Buff Momo',
      basePrice: 200,
      sizes: [{ nameEn: 'Regular', priceDelta: 0, isDefault: true }],
      addons: [{ groupNameEn: 'Extras', nameEn: 'Jhol', price: 50, isAvailable: true }],
    });

    return {
      ownerAgent,
      ownerCookie,
      table: tableRes.body.table,
      item: itemRes.body.item,
    };
  }

  it('computes accurate individual bills, enforces manual eSewa/Khalti verification, private evidence, and issues receipts', async () => {
    const { ownerAgent, table, item } = await setupScenario();
    const { agent: waiterAgent } = await loginAs('waiter1', '5555', 'WAITER');

    // Waiter cannot modify payment configs
    expect(
      (
        await waiterAgent.put('/api/admin/payment-configs/ESEWA').send({
          isEnabled: false,
          displayNameEn: 'eSewa',
          displayNameNe: 'eSewa',
        })
      ).status
    ).toBe(403);

    const custA = await request(instance.app)
      .post('/api/public/customer-sessions')
      .send({ qrToken: table.qrToken });
    const custB = await request(instance.app)
      .post('/api/public/customer-sessions')
      .send({ qrToken: table.qrToken });

    const tokenA = custA.body.sessionToken;
    const tokenB = custB.body.sessionToken;

    // Guest A orders 2x Buff Momo + Jhol => (200+50)*2 = 500 subtotal; +10% SC (50); +13% VAT on 550 (71.50) => 621.50
    const ordA = await request(instance.app)
      .post('/api/public/orders')
      .set('X-Customer-Session', tokenA)
      .send({
        customerName: 'Guest Alice',
        customerPhone: '9841000001',
        items: [{ menuItemId: item.id, addonIds: [item.addons[0].id], quantity: 2 }],
      });
    expect(ordA.status).toBe(201);

    // Create individual bill
    const billRes = await request(instance.app)
      .post('/api/public/bills/individual')
      .set('X-Customer-Session', tokenA)
      .send({ orderId: ordA.body.order.id });
    expect(billRes.status).toBe(201);
    const bill = billRes.body.bill;
    expect(bill.subtotal).toBe(500);
    expect(bill.serviceChargeAmount).toBe(50);
    expect(bill.vatAmount).toBe(71.5);
    expect(bill.totalAmount).toBe(621.5);

    // Owner applies 10% discount => subtotal 500, discount 50, taxable 450, SC 45, VAT 64.35, total 559.35
    const discRes = await ownerAgent
      .post(`/api/admin/bills/${bill.id}/discount`)
      .send({ discountType: 'PERCENTAGE', value: 10, reason: 'Member privilege' });
    expect(discRes.status).toBe(200);
    expect(discRes.body.bill.discountAmount).toBe(50);
    expect(discRes.body.bill.totalAmount).toBe(559.35);

    // Invalid excessive discount rejected
    expect(
      (
        await ownerAgent
          .post(`/api/admin/bills/${bill.id}/discount`)
          .send({ discountType: 'FIXED', value: 900, reason: 'Too large' })
      ).status
    ).toBe(400);

    // Waiter cannot apply discount
    expect(
      (
        await waiterAgent
          .post(`/api/admin/bills/${bill.id}/discount`)
          .send({ discountType: 'FIXED', value: 10, reason: 'Unauthorized' })
      ).status
    ).toBe(403);

    // Upload private evidence image
    const evRes = await request(instance.app)
      .post('/api/public/payments/upload-evidence')
      .set('X-Customer-Session', tokenA)
      .attach('evidence', VALID_PNG_BYTES, { filename: 'proof.png', contentType: 'image/png' });
    expect(evRes.status).toBe(201);
    const evidenceUrl = evRes.body.evidenceImageUrl;

    // Customer submits eSewa payment -> MUST remain SUBMITTED_FOR_VERIFICATION (never auto-paid)
    const payRes = await request(instance.app)
      .post('/api/public/payments')
      .set('X-Customer-Session', tokenA)
      .send({
        billId: bill.id,
        method: 'ESEWA',
        transactionReference: 'ESW-99887766',
        evidenceImageUrl: evidenceUrl,
      });
    expect(payRes.status).toBe(201);
    expect(payRes.body.payment.status).toBe('SUBMITTED_FOR_VERIFICATION');
    expect(payRes.body.bill.status).toBe('UNPAID');

    // Duplicate submission blocked while awaiting verification
    expect(
      (
        await request(instance.app)
          .post('/api/public/payments')
          .set('X-Customer-Session', tokenA)
          .send({
            billId: bill.id,
            method: 'KHALTI',
            transactionReference: 'KHL-112233',
          })
      ).status
    ).toBe(409);

    // Evidence access control: Customer B & Waiter get 403; Customer A & Owner get 200
    expect(
      (await request(instance.app).get(evidenceUrl).set('X-Customer-Session', tokenB)).status
    ).toBe(403);
    expect((await waiterAgent.get(evidenceUrl)).status).toBe(403);
    expect((await ownerAgent.get(evidenceUrl)).status).toBe(200);
    expect(
      (await request(instance.app).get(evidenceUrl).set('X-Customer-Session', tokenA)).status
    ).toBe(200);

    // Waiter CANNOT verify online payments; Customer CANNOT verify own payment
    expect(
      (
        await waiterAgent
          .post(`/api/admin/payments/${payRes.body.payment.id}/verify`)
          .send({ decision: 'APPROVE', note: 'Trying' })
      ).status
    ).toBe(403);
    expect(
      (
        await request(instance.app)
          .post(`/api/admin/payments/${payRes.body.payment.id}/verify`)
          .set('X-Customer-Session', tokenA)
          .send({ decision: 'APPROVE', note: 'Self approve' })
      ).status
    ).toBe(401);

    // Owner rejects with reason first, then Customer resubmits with Khalti and Owner approves
    const rejRes = await ownerAgent
      .post(`/api/admin/payments/${payRes.body.payment.id}/verify`)
      .send({ decision: 'REJECT', note: 'Reference not found in statement' });
    expect(rejRes.status).toBe(200);
    expect(rejRes.body.payment.status).toBe('REJECTED');

    // Duplicate rejection/approval blocked
    expect(
      (
        await ownerAgent
          .post(`/api/admin/payments/${payRes.body.payment.id}/verify`)
          .send({ decision: 'APPROVE', note: 'Retry' })
      ).status
    ).toBe(409);

    // Resubmit via Khalti
    const khaltiPay = await request(instance.app)
      .post('/api/public/payments')
      .set('X-Customer-Session', tokenA)
      .send({
        billId: bill.id,
        method: 'KHALTI',
        transactionReference: 'KHL-VALID-4455',
      });
    expect(khaltiPay.status).toBe(201);

    const approveRes = await ownerAgent
      .post(`/api/admin/payments/${khaltiPay.body.payment.id}/verify`)
      .send({ decision: 'APPROVE', note: 'Matched in Khalti merchant portal' });
    expect(approveRes.status).toBe(200);
    expect(approveRes.body.payment.status).toBe('VERIFIED');
    expect(approveRes.body.bill.status).toBe('PAID');

    // Receipt accuracy & cross-customer authorization
    expect(
      (await request(instance.app).get(`/api/public/receipts/${bill.id}`).set('X-Customer-Session', tokenB)).status
    ).toBe(403);

    const receiptRes = await request(instance.app)
      .get(`/api/public/receipts/${bill.id}`)
      .set('X-Customer-Session', tokenA);
    expect(receiptRes.status).toBe(200);
    expect(receiptRes.body.receipt.receiptNumber).toMatch(/^RCP-/);
    expect(receiptRes.body.receipt.totalAmount).toBe(559.35);
    expect(receiptRes.body.receipt.paymentMethod).toBe('KHALTI');
    expect(receiptRes.body.receipt.transactionReference).toBe('KHL-VALID-4455');
  });

  it('supports combined table bills, prevents double-billing, enforces cash permissions, and allows waiter checkout request', async () => {
    const { ownerAgent, table, item } = await setupScenario();
    const { agent: waiterAgent } = await loginAs('waiter1', '5555', 'WAITER');

    const custA = await request(instance.app)
      .post('/api/public/customer-sessions')
      .send({ qrToken: table.qrToken });
    const custB = await request(instance.app)
      .post('/api/public/customer-sessions')
      .send({ qrToken: table.qrToken });

    const ordA = await request(instance.app)
      .post('/api/public/orders')
      .set('X-Customer-Session', custA.body.sessionToken)
      .send({ customerName: 'Guest A', customerPhone: '9800000001', items: [{ menuItemId: item.id, quantity: 1 }] });
    const ordB = await request(instance.app)
      .post('/api/public/orders')
      .set('X-Customer-Session', custB.body.sessionToken)
      .send({ customerName: 'Guest B', customerPhone: '9800000002', items: [{ menuItemId: item.id, quantity: 2 }] });

    // Waiter requests combined table bill
    const checkout = await waiterAgent.post('/api/waiter/checkout-request').send({
      billType: 'COMBINED_TABLE',
      tableId: table.id,
      orderIds: [ordA.body.order.id, ordB.body.order.id],
      note: 'Table requested combined bill',
    });
    expect(checkout.status).toBe(201);
    const combinedBill = checkout.body.bill;
    expect(combinedBill.billType).toBe('COMBINED_TABLE');
    expect(combinedBill.subtotal).toBe(600); // 3 * 200
    expect(combinedBill.serviceChargeAmount).toBe(60);
    expect(combinedBill.vatAmount).toBe(85.8);
    expect(combinedBill.totalAmount).toBe(745.8);

    // Double-billing prevented: cannot create individual bill or second combined bill for already-billed order
    expect(
      (
        await request(instance.app)
          .post('/api/public/bills/individual')
          .set('X-Customer-Session', custA.body.sessionToken)
          .send({ orderId: ordA.body.order.id })
      ).status
    ).toBe(409);

    expect(
      (
        await ownerAgent.post('/api/admin/bills/combined').send({
          tableId: table.id,
          orderIds: [ordA.body.order.id],
        })
      ).status
    ).toBe(409);

    // Customer selects Cash -> stays PENDING
    const cashSubmit = await request(instance.app)
      .post('/api/public/payments')
      .set('X-Customer-Session', custA.body.sessionToken)
      .send({ billId: combinedBill.id, method: 'CASH' });
    expect(cashSubmit.status).toBe(201);
    expect(cashSubmit.body.payment.status).toBe('PENDING');

    // Waiter CANNOT confirm cash payment
    expect(
      (await waiterAgent.post(`/api/admin/payments/${cashSubmit.body.payment.id}/confirm-cash`).send({})).status
    ).toBe(403);
    expect(
      (await waiterAgent.post(`/api/admin/bills/${combinedBill.id}/confirm-cash`).send({})).status
    ).toBe(403);

    // Owner confirms cash -> PAID & receipt issued
    const confirmed = await ownerAgent
      .post(`/api/admin/payments/${cashSubmit.body.payment.id}/confirm-cash`)
      .send({ note: 'Cash counted at register' });
    expect(confirmed.status).toBe(200);
    expect(confirmed.body.payment.status).toBe('VERIFIED');
    expect(confirmed.body.bill.status).toBe('PAID');
  });

  it('delivers private real-time payment notifications without leaking to other customers', async () => {
    const { ownerAgent, ownerCookie, table, item } = await setupScenario();

    await new Promise<void>((resolve) => instance.httpServer.listen(0, '127.0.0.1', resolve));
    const addr = instance.httpServer.address() as { port: number };
    const baseUrl = `http://127.0.0.1:${addr.port}`;

    const custA = await request(instance.app)
      .post('/api/public/customer-sessions')
      .send({ qrToken: table.qrToken });
    const custB = await request(instance.app)
      .post('/api/public/customer-sessions')
      .send({ qrToken: table.qrToken });

    const ownerSocket = createClientSocket(baseUrl, {
      extraHeaders: { cookie: ownerCookie.join('; ') },
    });
    const socketA = createClientSocket(baseUrl, {
      auth: { customerSessionToken: custA.body.sessionToken },
    });
    const socketB = createClientSocket(baseUrl, {
      auth: { customerSessionToken: custB.body.sessionToken },
    });

    await Promise.all([
      new Promise<void>((r) => ownerSocket.on('connect', () => r())),
      new Promise<void>((r) => socketA.on('connect', () => r())),
      new Promise<void>((r) => socketB.on('connect', () => r())),
    ]);

    const ownerSubmitted: string[] = [];
    const custAUpdates: string[] = [];
    const custBUpdates: string[] = [];

    ownerSocket.on('payment:submitted', (p) => ownerSubmitted.push(p.payment.id));
    socketA.on('payment:updated', (p) => custAUpdates.push(p.payment.status));
    socketB.on('payment:updated', (p) => custBUpdates.push(p.payment.status));

    try {
      const ordA = await request(instance.app)
        .post('/api/public/orders')
        .set('X-Customer-Session', custA.body.sessionToken)
        .send({ customerName: 'Guest A', customerPhone: '9800000001', items: [{ menuItemId: item.id, quantity: 1 }] });

      const billA = await request(instance.app)
        .post('/api/public/bills/individual')
        .set('X-Customer-Session', custA.body.sessionToken)
        .send({ orderId: ordA.body.order.id });

      const payA = await request(instance.app)
        .post('/api/public/payments')
        .set('X-Customer-Session', custA.body.sessionToken)
        .send({
          billId: billA.body.bill.id,
          method: 'BANK_TRANSFER',
          transactionReference: 'BNK-778899',
        });

      await ownerAgent
        .post(`/api/admin/payments/${payA.body.payment.id}/verify`)
        .send({ decision: 'APPROVE', note: 'Bank SMS confirmed' });

      await new Promise((r) => setTimeout(r, 150));

      expect(ownerSubmitted).toEqual([payA.body.payment.id]);
      expect(custAUpdates).toEqual(['VERIFIED']);
      expect(custBUpdates).toEqual([]);
    } finally {
      ownerSocket.disconnect();
      socketA.disconnect();
      socketB.disconnect();
    }
  });
});
