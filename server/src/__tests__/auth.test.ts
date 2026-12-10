import crypto from 'node:crypto';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApp, type AppInstance } from '../app.js';
import { hashPin, verifyPin } from '../security/pin.js';

describe('Phase 1 — Foundation, PIN Auth, RBAC, and Audit Logs', () => {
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

  function insertStaff(username: string, fullName: string, role: 'OWNER' | 'ADMIN' | 'CHEF' | 'WAITER', pin: string, isActive = 1) {
    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    instance.db
      .prepare(`
        INSERT INTO staff (id, username, full_name, role, pin_hash, is_primary_owner, is_active, preferred_language, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, 0, ?, 'en', ?, ?)
      `)
      .run(id, username, fullName, role, hashPin(pin), isActive, now, now);
    return id;
  }

  it('hashes PINs with scrypt and never stores plaintext PINs', () => {
    const hashed = hashPin('5678');
    expect(hashed.startsWith('scrypt$')).toBe(true);
    expect(hashed).not.toContain('5678');
    expect(verifyPin('5678', hashed)).toBe(true);
    expect(verifyPin('0000', hashed)).toBe(false);

    const ownerRow = instance.db
      .prepare('SELECT pin_hash FROM staff WHERE username = ?')
      .get('owner') as { pin_hash: string };
    expect(ownerRow.pin_hash).not.toBe('1234');
    expect(verifyPin('1234', ownerRow.pin_hash)).toBe(true);
  });

  it('initializes health and public restaurant defaults', async () => {
    const healthRes = await request(instance.app).get('/api/health');
    expect(healthRes.status).toBe(200);
    expect(healthRes.body.status).toBe('ok');

    const publicRes = await request(instance.app).get('/api/public/restaurant');
    expect(publicRes.status).toBe(200);
    expect(publicRes.body.defaultLanguage).toBe('en');
    expect(publicRes.body.vatPercent).toBe(13);
  });

  it('authenticates primary owner via PIN cookie and enforces RBAC on audit & reports', async () => {
    const agent = request.agent(instance.app);

    // Unauthenticated access denied
    const unauthAudit = await agent.get('/api/audit-logs');
    expect(unauthAudit.status).toBe(401);

    // Wrong PIN rejected
    const badLogin = await agent.post('/api/auth/login').send({
      username: 'owner',
      pin: '9999',
      portal: 'ADMIN',
    });
    expect(badLogin.status).toBe(401);

    // Valid Owner login
    const loginRes = await agent.post('/api/auth/login').send({
      username: 'owner',
      pin: '1234',
      portal: 'ADMIN',
    });
    expect(loginRes.status).toBe(200);
    expect(loginRes.body.staff.role).toBe('OWNER');
    expect(loginRes.body.staff.isPrimaryOwner).toBe(true);
    expect(loginRes.body.staff.pinHash).toBeUndefined();

    // Owner can access audit logs & reports
    const auditRes = await agent.get('/api/audit-logs');
    expect(auditRes.status).toBe(200);
    expect(Array.isArray(auditRes.body.logs)).toBe(true);
    expect(auditRes.body.logs.length).toBeGreaterThanOrEqual(2);

    const reportsRes = await agent.get('/api/reports/summary');
    expect(reportsRes.status).toBe(200);

    // Logout revokes session
    const logoutRes = await agent.post('/api/auth/logout');
    expect(logoutRes.status).toBe(200);
    const afterLogout = await agent.get('/api/auth/me');
    expect(afterLogout.status).toBe(401);
  });

  it('blocks Waiter from financial reports, audit logs, and Admin portal login', async () => {
    insertStaff('waiter1', 'Sita Rai', 'WAITER', '2468');
    const agent = request.agent(instance.app);

    // Waiter cannot log into ADMIN portal
    const wrongPortal = await agent.post('/api/auth/login').send({
      username: 'waiter1',
      pin: '2468',
      portal: 'ADMIN',
    });
    expect(wrongPortal.status).toBe(403);

    // Waiter can log into WAITER portal
    const waiterLogin = await agent.post('/api/auth/login').send({
      username: 'waiter1',
      pin: '2468',
      portal: 'WAITER',
    });
    expect(waiterLogin.status).toBe(200);
    expect(waiterLogin.body.staff.role).toBe('WAITER');

    // Waiter is denied financial reports and audit logs server-side
    const reportsRes = await agent.get('/api/reports/summary');
    expect(reportsRes.status).toBe(403);

    const auditRes = await agent.get('/api/audit-logs');
    expect(auditRes.status).toBe(403);
  });

  it('blocks disabled staff accounts from logging in', async () => {
    insertStaff('disabled_waiter', 'Inactive Staff', 'WAITER', '1111', 0);
    const res = await request(instance.app).post('/api/auth/login').send({
      username: 'disabled_waiter',
      pin: '1111',
    });
    expect(res.status).toBe(403);
  });

  it('supports shared kitchen login and PIN-verified active chef switching', async () => {
    const chef1Id = insertStaff('kitchen', 'Kitchen Terminal (Chef A)', 'CHEF', '3333');
    const chef2Id = insertStaff('chef_hari', 'Chef Hari', 'CHEF', '4444');
    const agent = request.agent(instance.app);

    const loginRes = await agent.post('/api/auth/login').send({
      username: 'kitchen',
      pin: '3333',
      portal: 'KITCHEN',
    });
    expect(loginRes.status).toBe(200);
    expect(loginRes.body.activeChef.id).toBe(chef1Id);

    const chefsRes = await agent.get('/api/auth/kitchen/chefs');
    expect(chefsRes.status).toBe(200);
    expect(chefsRes.body.chefs).toHaveLength(2);

    // Switching to another chef without PIN fails
    const noPinSwitch = await agent.post('/api/auth/kitchen/select-chef').send({
      chefId: chef2Id,
    });
    expect(noPinSwitch.status).toBe(401);

    // Switching with Chef Hari's PIN succeeds and persists on session
    const validSwitch = await agent.post('/api/auth/kitchen/select-chef').send({
      chefId: chef2Id,
      pin: '4444',
    });
    expect(validSwitch.status).toBe(200);
    expect(validSwitch.body.activeChef.id).toBe(chef2Id);

    const meRes = await agent.get('/api/auth/me');
    expect(meRes.status).toBe(200);
    expect(meRes.body.activeChef.id).toBe(chef2Id);
  });
});
