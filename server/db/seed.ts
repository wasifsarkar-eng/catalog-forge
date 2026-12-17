// System data: bootstrap super admin, global templates, default export profiles.

import { db } from './index';
import { config } from '../config';
import { hashPassword } from '../lib/auth';
import { SYSTEM_TEMPLATES } from '../../shared/templates';

export const SYSTEM_PROFILES = [
  { name: 'Shopify Standard', platform: 'shopify', config: { options: { ordering: 'sheet' } } },
  { name: 'WooCommerce Standard', platform: 'woocommerce', config: { options: { seoPlugin: 'yoast' } } },
  { name: 'Magento Standard', platform: 'magento', config: {} },
  { name: 'BigCommerce Standard', platform: 'bigcommerce', config: {} },
  { name: 'Generic CSV', platform: 'generic_csv', config: {} },
  { name: 'Excel Workbook', platform: 'xlsx', config: {} },
  { name: 'JSON (complete)', platform: 'json', config: {} },
];

export async function ensureSystemData() {
  const admins = await db().query(`SELECT id FROM users WHERE role = 'super_admin' LIMIT 1`);
  if (!admins.rows.length) {
    await db().query(`INSERT INTO users (email, name, password_hash, role) VALUES ($1, 'Super Admin', $2, 'super_admin') ON CONFLICT DO NOTHING`, [
      config.bootstrapAdminEmail,
      await hashPassword(config.bootstrapAdminPassword),
    ]);
    console.log(`[seed] created super admin ${config.bootstrapAdminEmail} (change the password after first login)`);
  }
  for (const t of SYSTEM_TEMPLATES) {
    const ex = await db().query(`SELECT id FROM product_templates WHERE is_system AND name = $1`, [t.name]);
    if (ex.rows.length) await db().query(`UPDATE product_templates SET config = $2::jsonb, description = $3, category = $4, updated_at = now() WHERE id = $1`, [ex.rows[0].id, t.config, t.description, t.category]);
    else
      await db().query(`INSERT INTO product_templates (org_id, name, description, category, config, is_system) VALUES (NULL, $1, $2, $3, $4::jsonb, true)`, [
        t.name,
        t.description,
        t.category,
        t.config,
      ]);
  }
  for (const p of SYSTEM_PROFILES) {
    const ex = await db().query(`SELECT id FROM export_profiles WHERE is_system AND name = $1`, [p.name]);
    if (!ex.rows.length)
      await db().query(`INSERT INTO export_profiles (org_id, name, platform, config, is_system) VALUES (NULL, $1, $2, $3::jsonb, true)`, [p.name, p.platform, p.config]);
  }
  await db().query(
    `INSERT INTO system_settings (key, value) VALUES ('general', $1::jsonb) ON CONFLICT (key) DO NOTHING`,
    [{ allowRegistration: config.allowRegistration, defaultCompletion: null }],
  );
}
