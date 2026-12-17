import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { db } from '../db';
import {
  checkLoginThrottle,
  clearLoginFailures,
  createSession,
  destroySession,
  hashPassword,
  recordLoginFailure,
  requireUser,
  verifyPassword,
} from '../lib/auth';
import { badRequest, conflict, forbidden, unauthorized } from '../lib/errors';
import { parseBody } from '../lib/util';
import { slugify } from '../../shared/fields';
import { logActivity } from '../lib/activity';

const password = z.string().min(8, 'Password must be at least 8 characters').max(200);

export async function uniqueOrgSlug(name: string) {
  const base = slugify(name) || 'org';
  let slug = base;
  for (let i = 2; ; i++) {
    const ex = await db().query(`SELECT 1 FROM organizations WHERE slug = $1`, [slug]);
    if (!ex.rows.length) return slug;
    slug = `${base}-${i}`;
  }
}

export async function authRoutes(app: FastifyInstance) {
  app.post('/auth/register', async (req, reply) => {
    const s = (await db().query(`SELECT value FROM system_settings WHERE key = 'general'`)).rows[0]?.value;
    if (s && s.allowRegistration === false) throw forbidden('Self-registration is disabled. Ask your account manager for an invite.');
    const body = parseBody(
      z.object({ name: z.string().trim().min(1).max(120), email: z.email().max(200), password, organizationName: z.string().trim().min(1).max(160) }),
      req.body,
    );
    const ex = await db().query(`SELECT 1 FROM users WHERE lower(email) = lower($1)`, [body.email]);
    if (ex.rows.length) throw conflict('An account with this email already exists');
    const hash = await hashPassword(body.password);
    const slug = await uniqueOrgSlug(body.organizationName);
    const userId = await db().tx(async (q) => {
      const u = await q.query<{ id: string }>(`INSERT INTO users (email, name, password_hash, role) VALUES ($1, $2, $3, 'client') RETURNING id`, [body.email.trim(), body.name, hash]);
      const o = await q.query<{ id: string }>(`INSERT INTO organizations (name, slug) VALUES ($1, $2) RETURNING id`, [body.organizationName, slug]);
      await q.query(`INSERT INTO organization_memberships (org_id, user_id, role) VALUES ($1, $2, 'owner')`, [o.rows[0].id, u.rows[0].id]);
      await logActivity({ orgId: o.rows[0].id, userId: u.rows[0].id, action: 'auth.register', ip: req.ip }, q);
      return u.rows[0].id;
    });
    await createSession(reply, req, userId);
    return { ok: true };
  });

  app.post('/auth/login', async (req, reply) => {
    const body = parseBody(z.object({ email: z.string().trim().min(1).max(200), password: z.string().min(1).max(200) }), req.body);
    const key = `${body.email.toLowerCase()}|${req.ip}`;
    checkLoginThrottle(key);
    const u = (await db().query(`SELECT id, password_hash, is_active FROM users WHERE lower(email) = lower($1)`, [body.email])).rows[0];
    const ok = u ? await verifyPassword(body.password, u.password_hash) : await verifyPassword(body.password, 'scrypt$16384$AAAAAAAAAAAAAAAAAAAAAA==$' + 'A'.repeat(86) + '==');
    if (!u || !ok) {
      recordLoginFailure(key);
      throw unauthorized('Incorrect email or password');
    }
    if (!u.is_active) throw forbidden('This account has been deactivated');
    clearLoginFailures(key);
    await createSession(reply, req, u.id);
    await logActivity({ userId: u.id, action: 'auth.login', ip: req.ip });
    return { ok: true };
  });

  app.post('/auth/logout', async (req, reply) => {
    await destroySession(req, reply);
    return { ok: true };
  });

  app.get('/auth/me', async (req) => {
    if (!req.user) return { user: null };
    const s = (await db().query(`SELECT email_notifications FROM users WHERE id = $1`, [req.user.id])).rows[0];
    return { user: { ...req.user, emailNotifications: s?.email_notifications ?? true } };
  });

  app.patch('/auth/me', async (req) => {
    const user = requireUser(req);
    const body = parseBody(
      z.object({ name: z.string().trim().min(1).max(120).optional(), emailNotifications: z.boolean().optional(), currentPassword: z.string().optional(), newPassword: password.optional() }),
      req.body,
    );
    if (body.newPassword) {
      const u = (await db().query(`SELECT password_hash FROM users WHERE id = $1`, [user.id])).rows[0];
      if (!body.currentPassword || !(await verifyPassword(body.currentPassword, u.password_hash))) throw badRequest('Current password is incorrect');
      await db().query(`UPDATE users SET password_hash = $2 WHERE id = $1`, [user.id, await hashPassword(body.newPassword)]);
      await db().query(`DELETE FROM sessions WHERE user_id = $1 AND id <> $2`, [user.id, req.sessionId]);
    }
    await db().query(`UPDATE users SET name = coalesce($2, name), email_notifications = coalesce($3, email_notifications) WHERE id = $1`, [
      user.id,
      body.name ?? null,
      body.emailNotifications ?? null,
    ]);
    return { ok: true };
  });
}
