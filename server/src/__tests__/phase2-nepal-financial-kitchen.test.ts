import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { io as createClientSocket, type Socket } from 'socket.io-client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApp, type AppInstance } from '../app.js';
import { hashPin } from '../security/pin.js';
import {
  formatTimestampAsBusinessDate,
  getBusinessDayUtcRange,
  parseBusinessDateStrict,
  parseNepalWallClockToUtcMs,
} from '../utils/businessTime.js';
import { parseReservationStartMs } from '../services/reservation.service.js';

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

describe('Phase 2 Remediation — Nepal Business Time, Financial Accuracy & Kitchen Priority Concurrency', () => {
  let instance: AppInstance;
  let tempRootDir: string;
  let tempUploadDir: string;
  const openSockets: Socket[] = [];

  beforeEach(() => {
    tempRootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rms-phase2-remed-'));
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

  function createStaffMember(
    username: string,
    fullName: string,
    role: 'ADMIN' | 'CHEF' | 'WAITER',
    pin: string
  ) {
    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    instance.db
      .prepare(`
        INSERT INTO staff (id, username, full_name, role, pin_hash, is_primary_owner, is_active, preferred_language, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, 0, 1, 'en', ?, ?)
      `)
      .run(id, username, fullName, role, hashPin(pin), now, now);
    return { id, username, pin };
  }

  describe('Asia/Kathmandu business-day boundaries & reservation timestamps', () => {
    it('classifies transactions just before and just after Nepal midnight accurately using [startUtc, endUtc)', () => {
      // 2026-12-10 Nepal business day runs [2026-12-09T18:15:00.000Z, 2026-12-10T18:15:00.000Z)
      const range = getBusinessDayUtcRange('2026-12-10');
      expect(range.startUtcIso).toBe('2026-12-09T18:15:00.000Z');
      expect(range.endUtcIso).toBe('2026-12-10T18:15:00.000Z');

      const startOfNepalDay = '2026-12-09T18:15:00.000Z';
      const justBeforeNepalMidnight = '2026-12-10T18:14:59.999Z';
      const exactNextNepalMidnight = '2026-12-10T18:15:00.000Z';
      const justAfterNepalMidnight = '2026-12-10T18:15:00.001Z';

      expect(formatTimestampAsBusinessDate(startOfNepalDay)).toBe('2026-12-10');
      expect(formatTimestampAsBusinessDate(justBeforeNepalMidnight)).toBe('2026-12-10');
      expect(formatTimestampAsBusinessDate(exactNextNepalMidnight)).toBe('2026-12-11');
      expect(formatTimestampAsBusinessDate(justAfterNepalMidnight)).toBe('2026-12-11');

      expect(startOfNepalDay >= range.startUtcIso && startOfNepalDay < range.endUtcIso).toBe(true);
      expect(
        justBeforeNepalMidnight >= range.startUtcIso && justBeforeNepalMidnight < range.endUtcIso
      ).toBe(true);
      expect(
        exactNextNepalMidnight >= range.startUtcIso && exactNextNepalMidnight < range.endUtcIso
      ).toBe(false);
    });

    it('converts Nepal reservation date/time independently of host timezone and rejects invalid dates/times', () => {
      // 2026-12-15 23:45 NPT == 2026-12-15T18:00:00.000Z
      const lateNightMs = parseReservationStartMs('2026-12-15', '23:45');
      expect(new Date(lateNightMs).toISOString()).toBe('2026-12-15T18:00:00.000Z');

      // 2026-12-16 00:15 NPT == 2026-12-15T18:30:00.000Z (30 minutes later, crossing midnight)
      const afterMidnightMs = parseReservationStartMs('2026-12-16', '00:15');
      expect(new Date(afterMidnightMs).toISOString()).toBe('2026-12-15T18:30:00.000Z');
      expect(afterMidnightMs - lateNightMs).toBe(30 * 60_000);

      expect(new Date(parseNepalWallClockToUtcMs('2026-12-10', '00:00:00')).toISOString()).toBe(
        '2026-12-09T18:15:00.000Z'
      );

      // Invalid dates and times
      expect(() => parseBusinessDateStrict('2026-02-30')).toThrow(/Invalid calendar date/);
      expect(() => parseReservationStartMs('2026-02-30', '19:00')).toThrow();
      expect(() => parseReservationStartMs('2026-13-01', '19:00')).toThrow();
      expect(() => parseReservationStartMs('2026-12-15', '24:00')).toThrow();
      expect(() => parseReservationStartMs('2026-12-15', '12:60')).toThrow();
      expect(() => parseReservationStartMs('invalid', '19:00')).toThrow();
    });

    it('preserves displayed Nepal reservation date/time and detects near-midnight overlaps cleanly', async () => {
      const ownerAgent = request.agent(instance.app);
      await ownerAgent.post('/api/auth/login').send({ username: 'owner', pin: '1234', portal: 'ADMIN' });

      const tbl = await ownerAgent
        .post('/api/admin/tables')
        .send({ tableNumber: 'T-NPT-1', label: 'Garden', capacity: 4 });
      const tableId = tbl.body.table.id as string;

      const futureDate = formatTimestampAsBusinessDate(new Date(Date.now() + 3 * 86_400_000));
      const nextDate = formatTimestampAsBusinessDate(new Date(Date.now() + 4 * 86_400_000));

      const r1 = await request(instance.app).post('/api/public/reservations').send({
        customerName: 'Aarav',
        customerPhone: '9800000011',
        reservationDate: futureDate,
        reservationTime: '23:30',
        guestCount: 2,
      });
      expect(r1.status).toBe(201);
      expect(r1.body.reservation.reservationDate).toBe(futureDate);
      expect(r1.body.reservation.reservationTime).toBe('23:30');

      const app1 = await ownerAgent
        .post(`/api/admin/reservations/${r1.body.reservation.id}/approve`)
        .send({ tableId, note: 'Approved late slot' });
      expect(app1.status).toBe(200);

      // Booking at 00:15 next Nepal day overlaps 23:30 (90 min duration -> until 01:00 NPT)
      const r2 = await request(instance.app).post('/api/public/reservations').send({
        customerName: 'Bina',
        customerPhone: '9800000022',
        reservationDate: nextDate,
        reservationTime: '00:15',
        guestCount: 2,
      });
      expect(r2.status).toBe(201);

      const app2 = await ownerAgent
        .post(`/api/admin/reservations/${r2.body.reservation.id}/approve`)
        .send({ tableId, note: 'Should overlap across Nepal midnight' });
      expect(app2.status).toBe(409);
    });
  });

  describe('Financial dashboard todayRevenue, VOID bill exclusion & report consistency', () => {
    it('excludes VOID bills, pending/rejected payments, respects Nepal midnight, handles partial/combined payments without duplication, and matches reports 1:1', async () => {
      const ownerAgent = request.agent(instance.app);
      await ownerAgent.post('/api/auth/login').send({ username: 'owner', pin: '1234', portal: 'ADMIN' });

      // Setup table & category/menu items
      const tbl = await ownerAgent
        .post('/api/admin/tables')
        .send({ tableNumber: 'T-FIN-1', capacity: 4 });
      const tableId = tbl.body.table.id as string;

      const cat = await ownerAgent
        .post('/api/admin/menu/categories')
        .send({ nameEn: 'Meals' });
      const itemRes = await ownerAgent.post('/api/admin/menu/items').send({
        categoryId: cat.body.category.id,
        nameEn: 'Thakali Set',
        basePrice: 100,
      });
      const menuItemId = itemRes.body.item.id as string;

      // Seed orders + bills + payments directly to test exact boundary & VOID bill edge cases cleanly
      const todayNpt = formatTimestampAsBusinessDate(new Date());
      const todayRange = getBusinessDayUtcRange(todayNpt);
      const justInsideStart = todayRange.startUtcIso; // 00:00:00.000 NPT (18:15 UTC prev day)
      const justBeforeEnd = new Date(todayRange.endUtcMs - 1).toISOString(); // 23:59:59.999 NPT
      const previousDayEnd = new Date(todayRange.startUtcMs - 1).toISOString(); // 23:59:59.999 prev Nepal day

      const ownerRow = instance.db
        .prepare("SELECT id FROM staff WHERE is_primary_owner = 1 LIMIT 1")
        .get() as { id: string };

      const insertOrder = (id: string, num: string, createdAt: string) => {
        instance.db
          .prepare(`
            INSERT INTO orders (id, order_number, table_id, customer_name, customer_phone, status, subtotal, total_amount, version, created_at, updated_at)
            VALUES (?, ?, ?, 'Guest', '9800000000', 'COMPLETED', 100, 113, 1, ?, ?)
          `)
          .run(id, num, tableId, createdAt, createdAt);
      };

      const insertBill = (
        id: string,
        num: string,
        billType: 'INDIVIDUAL' | 'COMBINED_TABLE',
        status: 'PAID' | 'PARTIALLY_PAID' | 'VOID',
        subtotal: number,
        vat: number,
        total: number,
        createdAt: string
      ) => {
        instance.db
          .prepare(`
            INSERT INTO bills (id, bill_number, bill_type, table_id, subtotal, discount_amount, vat_percent, vat_amount, service_charge_percent, service_charge_amount, total_amount, status, version, created_by_staff_id, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, 0, 13, ?, 0, 0, ?, ?, 1, ?, ?, ?)
          `)
          .run(id, num, billType, tableId, subtotal, vat, total, status, ownerRow.id, createdAt, createdAt);
      };

      const linkBillOrder = (billId: string, orderId: string) => {
        instance.db
          .prepare('INSERT INTO bill_orders (bill_id, order_id) VALUES (?, ?)')
          .run(billId, orderId);
      };

      const insertPayment = (
        id: string,
        num: string,
        billId: string,
        method: 'CASH' | 'ESEWA' | 'KHALTI' | 'BANK_TRANSFER',
        amount: number,
        status: 'VERIFIED' | 'PENDING' | 'SUBMITTED_FOR_VERIFICATION' | 'REJECTED',
        createdAt: string,
        verifiedAt: string | null
      ) => {
        instance.db
          .prepare(`
            INSERT INTO payments (id, payment_number, bill_id, method, amount, status, transaction_reference, verified_by_staff_id, verified_at, version, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, 'REF', ?, ?, 1, ?, ?)
          `)
          .run(
            id,
            num,
            billId,
            method,
            amount,
            status,
            status === 'VERIFIED' ? ownerRow.id : null,
            verifiedAt,
            createdAt,
            createdAt
          );
      };

      // Silence unused variable lint for menuItemId by keeping a realistic order_item row if needed; we can omit or verify orders directly.
      expect(menuItemId).toBeTruthy();

      // 1. Valid combined bill (2 orders) with TWO verified payments (33.33 CASH + 66.67 ESEWA = 100.00 verified, leaving 13.00 pending/unpaid) + 1 rejected payment
      const o1 = crypto.randomUUID();
      const o2 = crypto.randomUUID();
      insertOrder(o1, 'ORD-FIN-1', justInsideStart);
      insertOrder(o2, 'ORD-FIN-2', justBeforeEnd);
      const bCombined = crypto.randomUUID();
      insertBill(bCombined, 'BILL-FIN-1', 'COMBINED_TABLE', 'PARTIALLY_PAID', 200, 26, 226, justInsideStart);
      linkBillOrder(bCombined, o1);
      linkBillOrder(bCombined, o2);
      insertPayment(crypto.randomUUID(), 'PAY-FIN-1', bCombined, 'CASH', 33.33, 'VERIFIED', justInsideStart, justInsideStart);
      insertPayment(crypto.randomUUID(), 'PAY-FIN-2', bCombined, 'ESEWA', 66.67, 'VERIFIED', justBeforeEnd, justBeforeEnd);
      insertPayment(crypto.randomUUID(), 'PAY-FIN-3', bCombined, 'KHALTI', 126, 'SUBMITTED_FOR_VERIFICATION', justInsideStart, null);
      insertPayment(crypto.randomUUID(), 'PAY-FIN-4', bCombined, 'BANK_TRANSFER', 50, 'REJECTED', justInsideStart, null);

      // 2. VOID bill that HAS a stale VERIFIED payment (must NEVER appear in todayRevenue, receivedPayments, payments/summary, or reports)
      const oVoid = crypto.randomUUID();
      insertOrder(oVoid, 'ORD-FIN-3', justInsideStart);
      const bVoid = crypto.randomUUID();
      insertBill(bVoid, 'BILL-FIN-VOID', 'INDIVIDUAL', 'VOID', 100, 13, 113, justInsideStart);
      linkBillOrder(bVoid, oVoid);
      insertPayment(crypto.randomUUID(), 'PAY-FIN-VOID', bVoid, 'ESEWA', 113, 'VERIFIED', justInsideStart, justInsideStart);

      // 3. Valid bill & VERIFIED payment from previous Nepal day (1ms before today Nepal start -> belongs to yesterday, NOT todayRevenue)
      const oPrev = crypto.randomUUID();
      insertOrder(oPrev, 'ORD-FIN-PREV', previousDayEnd);
      const bPrev = crypto.randomUUID();
      insertBill(bPrev, 'BILL-FIN-PREV', 'INDIVIDUAL', 'PAID', 100, 13, 113, previousDayEnd);
      linkBillOrder(bPrev, oPrev);
      insertPayment(crypto.randomUUID(), 'PAY-FIN-PREV', bPrev, 'CASH', 113, 'VERIFIED', previousDayEnd, previousDayEnd);

      const [overviewRes, reportRes, summaryRes, paySummaryRes] = await Promise.all([
        ownerAgent.get('/api/admin/overview'),
        ownerAgent.get(`/api/admin/reports/financial?period=DAILY&date=${todayNpt}`),
        ownerAgent.get('/api/reports/summary'),
        ownerAgent.get('/api/admin/payments/summary'),
      ]);

      expect(overviewRes.status).toBe(200);
      expect(reportRes.status).toBe(200);
      expect(summaryRes.status).toBe(200);
      expect(paySummaryRes.status).toBe(200);

      // Today Nepal revenue: 33.33 + 66.67 = 100.00 (excludes 113 VOID, excludes 113 yesterday, excludes 126 pending, excludes 50 rejected)
      expect(overviewRes.body.todayRevenue).toBe(100);
      expect(reportRes.body.report.totalPaymentsReceived).toBe(100);
      expect(summaryRes.body.totalPaymentsReceived).toBe(100);
      expect(overviewRes.body.todayRevenue).toBe(reportRes.body.report.totalPaymentsReceived);

      // All-time non-VOID verified receivedPayments: 100 (today) + 113 (prev day) = 213
      expect(overviewRes.body.receivedPayments).toBe(213);
      expect(overviewRes.body.pendingPayments).toBe(126);

      // Payments summary also excludes VOID bill's 113 payment!
      expect(paySummaryRes.body.totalPaymentsReceived).toBe(213);
      expect(paySummaryRes.body.pendingPaymentsAmount).toBe(126);
      expect(paySummaryRes.body.verifiedCount).toBe(3); // 33.33 + 66.67 + 113 (VOID payment excluded)
      expect(paySummaryRes.body.methodBreakdown.ESEWA).toBe(66.67);
      expect(paySummaryRes.body.methodBreakdown.CASH).toBe(146.33); // 33.33 + 113
    });
  });

  describe('Kitchen priority concurrency & transaction protection', () => {
    it('enforces BEGIN IMMEDIATE, expectedVersion conflict rejection, concurrency serialization, RBAC, and Socket.IO notification', async () => {
      const chef1 = createStaffMember('chef_p2_1', 'Chef One', 'CHEF', '1111');
      const chef2 = createStaffMember('chef_p2_2', 'Chef Two', 'CHEF', '2222');
      const waiter = createStaffMember('waiter_p2', 'Waiter One', 'WAITER', '3333');

      const ownerAgent = request.agent(instance.app);
      await ownerAgent.post('/api/auth/login').send({ username: 'owner', pin: '1234', portal: 'ADMIN' });

      const cat = await ownerAgent.post('/api/admin/menu/categories').send({ nameEn: 'Starters' });
      const item = await ownerAgent.post('/api/admin/menu/items').send({
        categoryId: cat.body.category.id,
        nameEn: 'Momo',
        basePrice: 180,
      });
      const tbl = await ownerAgent.post('/api/admin/tables').send({ tableNumber: 'T-KIT-1', capacity: 4 });

      // Create customer session & order (v1)
      const qrToken = tbl.body.table.qrToken as string;
      const custRes = await request(instance.app)
        .post('/api/public/customer-sessions')
        .send({ qrToken, customerName: 'Sita', customerPhone: '9800000033' });
      const custToken = custRes.body.sessionToken as string;

      const ordRes = await request(instance.app)
        .post('/api/public/orders')
        .set('X-Customer-Session', custToken)
        .send({
          customerName: 'Sita',
          customerPhone: '9800000033',
          items: [{ menuItemId: item.body.item.id, quantity: 1 }],
        });
      expect(ordRes.status).toBe(201);
      const orderId = ordRes.body.order.id as string;

      // Connect Chef 1, Chef 2, Waiter agents
      const chef1Agent = request.agent(instance.app);
      await chef1Agent.post('/api/auth/login').send({ username: chef1.username, pin: chef1.pin, portal: 'KITCHEN' });
      const chef2Agent = request.agent(instance.app);
      await chef2Agent.post('/api/auth/login').send({ username: chef2.username, pin: chef2.pin, portal: 'KITCHEN' });
      const waiterAgent = request.agent(instance.app);
      await waiterAgent.post('/api/auth/login').send({ username: waiter.username, pin: waiter.pin, portal: 'WAITER' });

      // Chef 1 claims order -> v2
      const claimRes = await chef1Agent.post(`/api/kitchen/orders/${orderId}/claim`).send({});
      expect(claimRes.status).toBe(200);
      expect(claimRes.body.order.version).toBe(2);

      // Connect kitchen socket to verify order:updated emitted on priority update
      const port = await startLiveServer(instance);
      const loginCookie = ownerAgent.jar?.getCookie('rms_session', {
        domain: '127.0.0.1',
        path: '/',
        script: false,
        secure: false,
      });
      const socketCookie = loginCookie ? `rms_session=${loginCookie.value}` : '';
      const adminSocket = createClientSocket(`http://127.0.0.1:${port}`, {
        extraHeaders: socketCookie ? { Cookie: socketCookie } : undefined,
      });
      openSockets.push(adminSocket);
      await new Promise<void>((resolve) => adminSocket.on('connect', () => resolve()));

      const updatedEvents: Array<{ id: string; priorityRank: number; version: number }> = [];
      adminSocket.on('order:updated', (payload: { id: string; priorityRank: number; version: number }) => {
        updatedEvents.push(payload);
      });

      // 1. Unauthorized Waiter blocked (403)
      const waiterDeny = await waiterAgent
        .patch(`/api/kitchen/orders/${orderId}/priority`)
        .send({ priorityRank: 5, expectedVersion: 2 });
      expect(waiterDeny.status).toBe(403);

      // 2. Unassigned Chef 2 blocked (403)
      const chef2Deny = await chef2Agent
        .patch(`/api/kitchen/orders/${orderId}/priority`)
        .send({ priorityRank: 5, expectedVersion: 2 });
      expect(chef2Deny.status).toBe(403);

      // 3. Valid priority update by Chef 1 with expectedVersion=2 succeeds -> v3
      const prioOk = await chef1Agent
        .patch(`/api/kitchen/orders/${orderId}/priority`)
        .send({ priorityRank: 10, expectedVersion: 2 });
      expect(prioOk.status).toBe(200);
      expect(prioOk.body.order.priorityRank).toBe(10);
      expect(prioOk.body.order.version).toBe(3);

      await new Promise((r) => setTimeout(r, 80));
      expect(updatedEvents.some((e) => e.id === orderId && e.priorityRank === 10 && e.version === 3)).toBe(true);

      // 4. Stale expectedVersion=2 rejected with 409 VERSION_MISMATCH; DB untouched
      const staleRes = await chef1Agent
        .patch(`/api/kitchen/orders/${orderId}/priority`)
        .send({ priorityRank: 99, expectedVersion: 2 });
      expect(staleRes.status).toBe(409);
      expect(staleRes.body.conflict?.conflictType).toBe('VERSION_MISMATCH');

      // 5. Two concurrent updates using the same current expectedVersion=3: strictly one wins (200), one fails (409)
      const [c1, c2] = await Promise.all([
        chef1Agent
          .patch(`/api/kitchen/orders/${orderId}/priority`)
          .send({ priorityRank: 25, expectedVersion: 3 }),
        ownerAgent
          .patch(`/api/kitchen/orders/${orderId}/priority`)
          .send({ priorityRank: 50, expectedVersion: 3 }),
      ]);

      const statuses = [c1.status, c2.status].sort((a, b) => a - b);
      expect(statuses).toEqual([200, 409]);

      const winner = c1.status === 200 ? c1 : c2;
      const finalRow = instance.db
        .prepare('SELECT priority_rank, version FROM orders WHERE id = ?')
        .get(orderId) as { priority_rank: number; version: number };
      expect(finalRow.version).toBe(4);
      expect(finalRow.priority_rank).toBe(winner.body.order.priorityRank);

      // Activity logs should match exactly: 1 (ORDER_PLACED/created) + claim + 2 winning priority changes (no failed/stale writes)
      const prioLogs = instance.db
        .prepare("SELECT COUNT(*) AS cnt FROM order_activity_logs WHERE order_id = ? AND action = 'ORDER_PRIORITY_CHANGED'")
        .get(orderId) as { cnt: number };
      expect(prioLogs.cnt).toBe(2);
    });
  });
});
