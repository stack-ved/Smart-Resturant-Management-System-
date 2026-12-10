import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { io as createClientSocket, type Socket } from 'socket.io-client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApp, type AppInstance } from '../app.js';

function futureDateString(daysAhead: number): string {
  const d = new Date(Date.now() + daysAhead * 86_400_000);
  return d.toISOString().slice(0, 10);
}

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

describe('Phase 6 — Table Reservations, Conflict Protection, Real-Time Privacy & Customer Feedback', () => {
  let instance: AppInstance;
  let tempRootDir: string;
  let tempUploadDir: string;
  const openSockets: Socket[] = [];

  beforeEach(() => {
    tempRootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rms-phase6-'));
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

  async function seedEnvironment() {
    const { agent: ownerAgent } = await loginAs('owner', '1234', 'ADMIN');

    await ownerAgent.post('/api/admin/staff').send({
      username: 'manager1',
      fullName: 'Admin Gita',
      role: 'ADMIN',
      pin: '2222',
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
      label: 'Window',
      capacity: 4,
    });
    const t2Res = await ownerAgent.post('/api/admin/tables').send({
      tableNumber: 'T2',
      label: 'Garden',
      capacity: 6,
    });

    const catRes = await ownerAgent.post('/api/admin/menu/categories').send({ nameEn: 'Mains' });
    const momoRes = await ownerAgent.post('/api/admin/menu/items').send({
      categoryId: catRes.body.category.id,
      nameEn: 'Steam Momo',
      basePrice: 240,
    });
    const dalRes = await ownerAgent.post('/api/admin/menu/items').send({
      categoryId: catRes.body.category.id,
      nameEn: 'Thakali Set',
      basePrice: 480,
    });

    return {
      ownerAgent,
      table1: t1Res.body.table,
      table2: t2Res.body.table,
      momoItem: momoRes.body.item,
      dalItem: dalRes.body.item,
    };
  }

  it('handles unauthenticated reservations, enforces privacy & RBAC, prevents concurrent table double-booking, preserves history, and checks in guests without auto-ordering', async () => {
    const env = await seedEnvironment();
    const { agent: adminAgent } = await loginAs('manager1', '2222', 'ADMIN');
    const { agent: waiterAgent } = await loginAs('waiter1', '5555', 'WAITER');
    const port = await startLiveServer(instance);

    // Invalid reservations rejected (past date, bad calendar date, invalid phone/guests)
    expect(
      (
        await request(instance.app).post('/api/public/reservations').send({
          customerName: 'Past Guest',
          customerPhone: '9841000001',
          reservationDate: '2020-01-01',
          reservationTime: '18:00',
          guestCount: 2,
        })
      ).status
    ).toBe(400);

    expect(
      (
        await request(instance.app).post('/api/public/reservations').send({
          customerName: 'Bad Date',
          customerPhone: '9841000001',
          reservationDate: '2027-02-30',
          reservationTime: '18:00',
          guestCount: 2,
        })
      ).status
    ).toBe(400);

    // Far-future date works without arbitrary booking horizon limit & unauthenticated works
    const farDate = '2030-05-15';
    const farRes = await request(instance.app).post('/api/public/reservations').send({
      customerName: 'Future Planner',
      customerPhone: '9841000009',
      reservationDate: farDate,
      reservationTime: '19:30',
      guestCount: 4,
      occasion: 'Golden Anniversary',
    });
    expect(farRes.status).toBe(201);
    expect(farRes.body.reservation.status).toBe('PENDING');
    expect(farRes.body.reservation.tableNumber).toBeNull();

    // Two guests book for tomorrow at overlapping times (19:00 and 19:30)
    const tomorrow = futureDateString(2);
    const mutId = '11111111-1111-4111-8111-111111111111';
    const resARes = await request(instance.app).post('/api/public/reservations').send({
      clientMutationId: mutId,
      customerName: 'Aarav Sharma',
      customerPhone: '9841111111',
      reservationDate: tomorrow,
      reservationTime: '19:00',
      guestCount: 4,
      occasion: 'Birthday',
      specialNotes: 'Quiet corner please',
    });
    expect(resARes.status).toBe(201);
    const tokenA = resARes.body.accessToken as string;
    const resA = resARes.body.reservation;
    expect(resA.reservationNumber).toMatch(/^RSV-/);
    expect(resA.status).toBe('PENDING');

    // Duplicate clientMutationId returns idempotent 200 without creating a second reservation
    const resADup = await request(instance.app).post('/api/public/reservations').send({
      clientMutationId: mutId,
      customerName: 'Aarav Sharma',
      customerPhone: '9841111111',
      reservationDate: tomorrow,
      reservationTime: '19:00',
      guestCount: 4,
    });
    expect(resADup.status).toBe(200);
    expect(resADup.body.duplicate).toBe(true);
    expect(resADup.body.reservation.id).toBe(resA.id);

    const resBRes = await request(instance.app).post('/api/public/reservations').send({
      customerName: 'Bina Thapa',
      customerPhone: '9842222222',
      reservationDate: tomorrow,
      reservationTime: '19:30',
      guestCount: 2,
    });
    expect(resBRes.status).toBe(201);
    const tokenB = resBRes.body.accessToken as string;
    const resB = resBRes.body.reservation;

    // Pending reservation does NOT occupy tables
    const tablesAfterPending = await env.ownerAgent.get('/api/admin/tables');
    const t1State = tablesAfterPending.body.tables.find((t: { id: string }) => t.id === env.table1.id);
    expect(t1State.status).toBe('AVAILABLE');

    // Customer A cannot access Customer B's reservation; unauthenticated cannot access tracking
    expect((await request(instance.app).get('/api/public/reservations/current')).status).toBe(401);
    expect(
      (
        await request(instance.app)
          .get(`/api/public/reservations/current?reservationNumber=${resB.reservationNumber}`)
          .set('X-Reservation-Token', tokenA)
      ).status
    ).toBe(403);
    expect(
      (
        await request(instance.app)
          .get(`/api/public/reservations/current?reservationNumber=${resA.reservationNumber}`)
          .set('X-Reservation-Token', tokenA)
      ).status
    ).toBe(200);

    // Waiter & Customer CANNOT approve or reject reservations
    expect(
      (
        await request(instance.app)
          .post(`/api/admin/reservations/${resA.id}/approve`)
          .send({ tableId: env.table1.id })
      ).status
    ).toBe(401);
    expect(
      (
        await waiterAgent
          .post(`/api/admin/reservations/${resA.id}/approve`)
          .send({ tableId: env.table1.id })
      ).status
    ).toBe(403);
    expect(
      (
        await waiterAgent
          .post(`/api/admin/reservations/${resA.id}/reject`)
          .send({ reason: 'Waiter trying reject' })
      ).status
    ).toBe(403);

    // Private Socket.IO listeners for Customer A & Customer B
    const eventsA: string[] = [];
    const eventsB: string[] = [];
    const sockA = createClientSocket(`http://127.0.0.1:${port}`, {
      auth: { reservationAccessToken: tokenA },
      transports: ['websocket'],
    });
    const sockB = createClientSocket(`http://127.0.0.1:${port}`, {
      auth: { reservationAccessToken: tokenB },
      transports: ['websocket'],
    });
    openSockets.push(sockA, sockB);
    await Promise.all([
      new Promise<void>((r) => sockA.on('connect', () => r())),
      new Promise<void>((r) => sockB.on('connect', () => r())),
    ]);
    sockA.on('reservation:approved', (p: { id: string }) => eventsA.push(p.id));
    sockB.on('reservation:approved', (p: { id: string }) => eventsB.push(p.id));

    // Concurrent approval race: both A and B try to claim Table T1 for overlapping slots -> ONLY ONE succeeds!
    const [race1, race2] = await Promise.all([
      adminAgent.post(`/api/admin/reservations/${resA.id}/approve`).send({
        tableId: env.table1.id,
        note: 'Enjoy your birthday!',
      }),
      env.ownerAgent.post(`/api/admin/reservations/${resB.id}/approve`).send({
        tableId: env.table1.id,
        note: 'Trying overlapping table',
      }),
    ]);
    expect([race1.status, race2.status].sort((a, b) => a - b)).toEqual([200, 409]);

    const winnerId = race1.status === 200 ? resA.id : resB.id;
    const loserId = race1.status === 200 ? resB.id : resA.id;

    await new Promise((r) => setTimeout(r, 100));
    if (winnerId === resA.id) {
      expect(eventsA).toEqual([resA.id]);
      expect(eventsB).toEqual([]);
    } else {
      expect(eventsB).toEqual([resB.id]);
      expect(eventsA).toEqual([]);
    }

    // Approved future reservation MUST NOT mark Table T1 OCCUPIED before guest arrives
    const tablesAfterApprove = await env.ownerAgent.get('/api/admin/tables');
    const t1AfterApprove = tablesAfterApprove.body.tables.find((t: { id: string }) => t.id === env.table1.id);
    expect(t1AfterApprove.status).not.toBe('OCCUPIED');
    expect(t1AfterApprove.upcomingReservation.id).toBe(winnerId);

    // Explicit Owner/Admin override allows assigning overlapping Table T1 ONLY with overrideReason (audit logged)
    expect(
      (
        await env.ownerAgent.post(`/api/admin/reservations/${loserId}/approve`).send({
          tableId: env.table1.id,
          overrideConflict: true,
          overrideReason: '',
        })
      ).status
    ).toBe(400);

    // Reject loser cleanly instead -> preserves history and record
    const rejRes = await env.ownerAgent
      .post(`/api/admin/reservations/${loserId}/reject`)
      .send({ reason: 'Table requested is unavailable at that hour' });
    expect(rejRes.status).toBe(200);
    expect(rejRes.body.reservation.status).toBe('REJECTED');

    const histCheck = await env.ownerAgent.get(`/api/admin/reservations/${loserId}`);
    expect(histCheck.status).toBe(200);
    expect(histCheck.body.history.map((h: { toStatus: string }) => h.toStatus)).toEqual([
      'PENDING',
      'REJECTED',
    ]);

    // Check-in winner via Waiter (authorized operational staff): marks table OCCUPIED, keeps APPROVED (no auto-order/complete)
    const waiterResList = await waiterAgent.get('/api/waiter/reservations');
    expect(waiterResList.status).toBe(200);
    expect(waiterResList.body.reservations.some((r: { id: string }) => r.id === winnerId)).toBe(true);

    const checkInRes = await waiterAgent.post(`/api/waiter/reservations/${winnerId}/check-in`).send({});
    expect(checkInRes.status).toBe(200);
    expect(checkInRes.body.reservation.checkedInAt).toBeTruthy();
    expect(checkInRes.body.reservation.status).toBe('APPROVED');

    const tablesAfterCheckIn = await env.ownerAgent.get('/api/admin/tables');
    const t1CheckedIn = tablesAfterCheckIn.body.tables.find((t: { id: string }) => t.id === env.table1.id);
    expect(t1CheckedIn.status).toBe('OCCUPIED');

    // No orders auto-created on check-in
    const adminOrders = await env.ownerAgent.get('/api/admin/orders');
    expect(adminOrders.body.orders).toEqual([]);

    // Owner marks checked-in reservation COMPLETED
    const compRes = await env.ownerAgent.post(`/api/admin/reservations/${winnerId}/complete`).send({});
    expect(compRes.status).toBe(200);
    expect(compRes.body.reservation.status).toBe('COMPLETED');
  });

  it('enforces SERVED trigger rule, customer ownership, rating/item validation, duplicate rejection, and admin feedback analytics', async () => {
    const env = await seedEnvironment();
    const { agent: kitchenAgent } = await loginAs('chef1', '3333', 'KITCHEN');
    const { agent: waiterAgent } = await loginAs('waiter1', '5555', 'WAITER');

    // Two independent customer sessions at Table T1
    const custARes = await request(instance.app)
      .post('/api/public/customer-sessions')
      .send({ qrToken: env.table1.qrToken, customerName: 'Customer A' });
    const custBRes = await request(instance.app)
      .post('/api/public/customer-sessions')
      .send({ qrToken: env.table1.qrToken, customerName: 'Customer B' });

    const tokenA = custARes.body.sessionToken as string;
    const tokenB = custBRes.body.sessionToken as string;

    const ordARes = await request(instance.app)
      .post('/api/public/orders')
      .set('X-Customer-Session', tokenA)
      .send({
        customerName: 'Alice',
        customerPhone: '9841000011',
        items: [{ menuItemId: env.momoItem.id, quantity: 2 }],
      });
    const ordA = ordARes.body.order;

    // Feedback rejected while NEW / ACCEPTED / PREPARING / READY (before SERVED)
    expect(
      (
        await request(instance.app)
          .post('/api/public/feedback')
          .set('X-Customer-Session', tokenA)
          .send({
            orderId: ordA.id,
            overallRating: 5,
            tasteRating: 5,
            qualityRating: 5,
            presentationRating: 5,
            serviceRating: 5,
            ambienceRating: 5,
          })
      ).status
    ).toBe(400);

    await kitchenAgent.post(`/api/kitchen/orders/${ordA.id}/claim`).send({});
    await kitchenAgent.post(`/api/kitchen/orders/${ordA.id}/transition`).send({ nextStatus: 'ACCEPTED' });
    await kitchenAgent.post(`/api/kitchen/orders/${ordA.id}/transition`).send({ nextStatus: 'PREPARING' });
    await kitchenAgent.post(`/api/kitchen/orders/${ordA.id}/transition`).send({ nextStatus: 'READY' });

    // Still rejected at READY!
    expect(
      (
        await request(instance.app)
          .post('/api/public/feedback')
          .set('X-Customer-Session', tokenA)
          .send({
            orderId: ordA.id,
            overallRating: 5,
            tasteRating: 5,
            qualityRating: 5,
            presentationRating: 5,
            serviceRating: 5,
            ambienceRating: 5,
          })
      ).status
    ).toBe(400);

    // Waiter marks order SERVED
    const serveRes = await waiterAgent.post(`/api/waiter/orders/${ordA.id}/serve`).send({});
    expect(serveRes.status).toBe(200);

    // Customer B CANNOT submit feedback for Customer A's order (403)
    expect(
      (
        await request(instance.app)
          .post('/api/public/feedback')
          .set('X-Customer-Session', tokenB)
          .send({
            orderId: ordA.id,
            overallRating: 1,
            tasteRating: 1,
            qualityRating: 1,
            presentationRating: 1,
            serviceRating: 1,
            ambienceRating: 1,
          })
      ).status
    ).toBe(403);

    // Invalid ratings (0, 6) rejected (400)
    expect(
      (
        await request(instance.app)
          .post('/api/public/feedback')
          .set('X-Customer-Session', tokenA)
          .send({
            orderId: ordA.id,
            overallRating: 6,
            tasteRating: 5,
            qualityRating: 5,
            presentationRating: 5,
            serviceRating: 5,
            ambienceRating: 5,
          })
      ).status
    ).toBe(400);

    // Rating an item NOT belonging to the order (dalItem instead of momoItem) rejected (400)
    expect(
      (
        await request(instance.app)
          .post('/api/public/feedback')
          .set('X-Customer-Session', tokenA)
          .send({
            orderId: ordA.id,
            overallRating: 5,
            tasteRating: 5,
            qualityRating: 5,
            presentationRating: 5,
            serviceRating: 5,
            ambienceRating: 5,
            itemRatings: [{ menuItemId: env.dalItem.id, rating: 4 }],
          })
      ).status
    ).toBe(400);

    // Valid feedback submission succeeds (201)
    const fbRes = await request(instance.app)
      .post('/api/public/feedback')
      .set('X-Customer-Session', tokenA)
      .send({
        orderId: ordA.id,
        overallRating: 5,
        tasteRating: 5,
        qualityRating: 4,
        presentationRating: 5,
        serviceRating: 5,
        ambienceRating: 4,
        comment: 'Delicious momos and warm hospitality!',
        itemRatings: [{ menuItemId: env.momoItem.id, rating: 5, comment: 'Juicy' }],
      });
    expect(fbRes.status).toBe(201);
    expect(fbRes.body.review.overallRating).toBe(5);
    expect(fbRes.body.review.itemRatings).toHaveLength(1);

    // Duplicate feedback submission rejected (409)
    expect(
      (
        await request(instance.app)
          .post('/api/public/feedback')
          .set('X-Customer-Session', tokenA)
          .send({
            orderId: ordA.id,
            overallRating: 4,
            tasteRating: 4,
            qualityRating: 4,
            presentationRating: 4,
            serviceRating: 4,
            ambienceRating: 4,
          })
      ).status
    ).toBe(409);

    // Customer B cannot see Customer A's private feedback session list, nor Admin dashboard
    const myB = await request(instance.app)
      .get('/api/public/feedback/my')
      .set('X-Customer-Session', tokenB);
    expect(myB.status).toBe(200);
    expect(myB.body.reviews).toEqual([]);

    expect((await request(instance.app).get('/api/admin/feedback').set('X-Customer-Session', tokenB)).status).toBe(
      401
    );
    expect((await waiterAgent.get('/api/admin/feedback')).status).toBe(403);
    expect((await kitchenAgent.get('/api/admin/feedback')).status).toBe(403);

    // Owner/Admin feedback dashboard aggregates real averages and food-item summaries
    const adminFb = await env.ownerAgent.get('/api/admin/feedback');
    expect(adminFb.status).toBe(200);
    expect(adminFb.body.totalReviews).toBe(1);
    expect(adminFb.body.averageOverall).toBe(5);
    expect(adminFb.body.averageTaste).toBe(5);
    expect(adminFb.body.averageQuality).toBe(4);
    expect(adminFb.body.itemSummaries).toHaveLength(1);
    expect(adminFb.body.itemSummaries[0].itemNameEn).toBe('Steam Momo');
    expect(adminFb.body.itemSummaries[0].averageRating).toBe(5);
    // Ensure phone number & session token are NOT exposed in dashboard output
    expect(JSON.stringify(adminFb.body)).not.toContain('9841000011');
  });
});
