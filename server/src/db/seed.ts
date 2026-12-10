import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { ROLE_PERMISSIONS, type StaffRole } from '@rms/shared';
import type { AppConfig } from '../config/env.js';
import { hashPin } from '../security/pin.js';

const ROLE_DESCRIPTIONS: Record<StaffRole, string> = {
  OWNER: 'Primary/Secondary Restaurant Owner with full ownership and operational controls',
  ADMIN: 'Restaurant Administrator with full operational access except ownership controls',
  CHEF: 'Kitchen Chef with live kitchen workflow and assigned order modification access',
  WAITER: 'Floor Waiter with table, serving, and customer ordering support access',
};

export function seedBootstrapData(db: DatabaseSync, config: AppConfig): void {
  const now = new Date().toISOString();

  db.exec('BEGIN IMMEDIATE;');
  try {
    // 1. Sync roles & role_permissions from shared RBAC source of truth
    const upsertRole = db.prepare(`
      INSERT INTO roles (name, description) VALUES (?, ?)
      ON CONFLICT(name) DO UPDATE SET description = excluded.description
    `);
    const insertPerm = db.prepare(`
      INSERT OR IGNORE INTO role_permissions (role_name, permission) VALUES (?, ?)
    `);

    for (const [roleName, permissions] of Object.entries(ROLE_PERMISSIONS) as Array<
      [StaffRole, readonly string[]]
    >) {
      upsertRole.run(roleName, ROLE_DESCRIPTIONS[roleName]);
      for (const perm of permissions) {
        insertPerm.run(roleName, perm);
      }
    }

    // 2. Ensure single-row restaurant_settings exists
    db.prepare(`
      INSERT OR IGNORE INTO restaurant_settings (
        id, restaurant_name, logo_url, phone, whatsapp, email, address,
        vat_percent, service_charge_enabled, service_charge_percent,
        default_language, receipt_header, receipt_footer, updated_at
      ) VALUES ('default', ?, NULL, '', '', '', '', 13, 0, 10, 'en', '', 'Thank you for dining with us!', ?)
    `).run('Our Restaurant', now);

    // 3. Ensure default payment method rows exist (unconfigured until Owner sets them up)
    const defaultPaymentMethods = [
      ['ESEWA', 1, 'eSewa', 'इ-सेवा', 'Scan the eSewa QR or send to the account ID and submit your transaction code.', 'eSewa QR स्क्यान गर्नुहोस् वा खातामा रकम पठाएर ट्रान्जेक्सन कोड पेश गर्नुहोस्।'],
      ['KHALTI', 1, 'Khalti', 'खल्ती', 'Scan the Khalti QR or send to the account ID and submit your transaction code.', 'Khalti QR स्क्यान गर्नुहोस् वा खातामा रकम पठाएर ट्रान्जेक्सन कोड पेश गर्नुहोस्।'],
      ['CASH', 1, 'Cash', 'नगद', 'Pay cash at the table or counter. Staff will confirm receipt with the cashier/owner.', 'टेबल वा काउन्टरमा नगद भुक्तानी गर्नुहोस्।'],
      ['BANK_TRANSFER', 1, 'Bank Transfer', 'बैंक ट्रान्सफर', 'Transfer to the listed bank account and submit your reference number.', 'उल्लेखित बैंक खातामा रकम पठाएर रिफरेन्स नम्बर पेश गर्नुहोस्।'],
    ] as const;

    const insertPaymentConfig = db.prepare(`
      INSERT OR IGNORE INTO payment_configs (
        method, is_enabled, display_name_en, display_name_ne,
        instructions_en, instructions_ne, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?)
    `);
    for (const row of defaultPaymentMethods) {
      insertPaymentConfig.run(row[0], row[1], row[2], row[3], row[4], row[5], now);
    }

    // 4. Create bootstrap Primary Owner ONLY if no primary owner exists yet.
    // Existing Primary Owner accounts and PIN hashes are NEVER overwritten or reset.
    const existingOwner = db
      .prepare('SELECT id FROM staff WHERE is_primary_owner = 1 LIMIT 1')
      .get() as { id: string } | undefined;

    if (!existingOwner) {
      if (!config.bootstrapOwnerUsername || !config.bootstrapOwnerPin) {
        throw new Error(
          'Primary Owner account does not exist in database. Configure explicit BOOTSTRAP_OWNER_USERNAME and BOOTSTRAP_OWNER_PIN for initial production bootstrap, or import an existing Primary Owner record first.'
        );
      }
      const ownerId = crypto.randomUUID();
      const pinHash = hashPin(config.bootstrapOwnerPin);
      db.prepare(`
        INSERT INTO staff (
          id, username, full_name, role, pin_hash,
          is_primary_owner, is_active, preferred_language, created_at, updated_at
        ) VALUES (?, ?, ?, 'OWNER', ?, 1, 1, 'en', ?, ?)
      `).run(ownerId, config.bootstrapOwnerUsername, 'Restaurant Owner', pinHash, now, now);
    }

    db.exec('COMMIT;');
  } catch (err) {
    db.exec('ROLLBACK;');
    throw err;
  }
}
