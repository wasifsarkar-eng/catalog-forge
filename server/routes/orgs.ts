import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { db } from '../db';
import { hashPassword, requireUser } from '../lib/auth';
import { requireOrgRole } from '../lib/access';
import { badRequest, conflict, notFound } from '../lib/errors';
import { assertUuid, parseBody } from '../lib/util';
import { logActivity } from '../lib/activity';

export async function orgRoutes(app: FastifyInstance) {
  app.get('/orgs/:orgId/members', async (req) => {
    const user = requireUser(req);
    const orgId = assertUuid((req.params as any).orgId);
    if (user.role === 'client') requireOrgRole(user, orgId, ['owner', 'member', 'viewer']);
    const r = await db().query(
      `SELECT u.id, u.name, u.email, u.is_active, m.role, m.can_export, m.created_at FROM organization_memberships m JOIN users u ON u.id = m.user_id
        WHERE m.org_id = $1 ORDER BY u.name`,
      [orgId],
    );
    return { members: r.rows.map((m) => ({ id: m.id, name: m.name, email: m.email, active: m.is_active, role: m.role, canExport: m.can_export, joinedAt: m.created_at })) };
  });

  app.post('/orgs/:orgId/members', async (req) => {
    const user = requireUser(req);
    const orgId = assertUuid((req.params as any).orgId);
    if (user.role !== 'super_admin') requireOrgRole(user, orgId, ['owner']);
    const body = parseBody(
      z.object({
        email: z.email(),
        name: z.string().trim().min(1).max(120),
        role: z.enum(['owner', 'member', 'viewer']),
        canExport: z.boolean().default(true),
        password: z.string().min(8).max(200).optional(),
      }),
      req.body,
    );
    const existing = (await db().query(`SELECT id, role FROM users WHERE lower(email) = lower($1)`, [body.email])).rows[0];
    let userId: string;
    if (existing) {
      if (existing.role !== 'client') throw badRequest('Staff accounts cannot be added to client organizations');
      userId = existing.id;
    } else {
      if (!body.password) throw badRequest('Set an initial password for the new user');
      userId = (await db().query(`INSERT INTO users (email, name, password_hash, role) VALUES ($1, $2, $3, 'client') RETURNING id`, [body.email, body.name, await hashPassword(body.password)])).rows[0].id;
    }
    const ins = await db().query(`INSERT INTO organization_memberships (org_id, user_id, role, can_export) VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING RETURNING user_id`, [
      orgId, userId, body.role, body.canExport,
    ]);
    if (!ins.rows.length) throw conflict('This user is already a member');
    await logActivity({ orgId, userId: user.id, action: 'org.member_added', entityType: 'user', entityId: userId, details: { email: body.email, role: body.role }, ip: req.ip });
    return { ok: true, userId };
  });

  app.patch('/orgs/:orgId/members/:userId', async (req) => {
    const user = requireUser(req);
    const orgId = assertUuid((req.params as any).orgId);
    const memberId = assertUuid((req.params as any).userId);
    if (user.role !== 'super_admin') requireOrgRole(user, orgId, ['owner']);
    const body = parseBody(z.object({ role: z.enum(['owner', 'member', 'viewer']).optional(), canExport: z.boolean().optional() }), req.body);
    if (body.role && body.role !== 'owner') {
      const owners = await db().query(`SELECT user_id FROM organization_memberships WHERE org_id = $1 AND role = 'owner'`, [orgId]);
      if (owners.rows.length === 1 && owners.rows[0].user_id === memberId) throw badRequest('An organization needs at least one owner');
    }
    const r = await db().query(`UPDATE organization_memberships SET role = coalesce($3, role), can_export = coalesce($4, can_export) WHERE org_id = $1 AND user_id = $2`, [
      orgId, memberId, body.role ?? null, body.canExport ?? null,
    ]);
    if (!r.rowCount) throw notFound('Member not found');
    await logActivity({ orgId, userId: user.id, action: 'org.member_updated', entityType: 'user', entityId: memberId, details: body, ip: req.ip });
    return { ok: true };
  });

  app.delete('/orgs/:orgId/members/:userId', async (req) => {
    const user = requireUser(req);
    const orgId = assertUuid((req.params as any).orgId);
    const memberId = assertUuid((req.params as any).userId);
    if (user.role !== 'super_admin') requireOrgRole(user, orgId, ['owner']);
    const owners = await db().query(`SELECT user_id FROM organization_memberships WHERE org_id = $1 AND role = 'owner'`, [orgId]);
    if (owners.rows.length === 1 && owners.rows[0].user_id === memberId) throw badRequest('You cannot remove the last owner');
    await db().query(`DELETE FROM organization_memberships WHERE org_id = $1 AND user_id = $2`, [orgId, memberId]);
    await logActivity({ orgId, userId: user.id, action: 'org.member_removed', entityType: 'user', entityId: memberId, ip: req.ip });
    return { ok: true };
  });

  app.patch('/orgs/:orgId', async (req) => {
    const user = requireUser(req);
    const orgId = assertUuid((req.params as any).orgId);
    if (user.role !== 'super_admin') requireOrgRole(user, orgId, ['owner']);
    const body = parseBody(z.object({ name: z.string().trim().min(1).max(160) }), req.body);
    await db().query(`UPDATE organizations SET name = $2 WHERE id = $1`, [orgId, body.name]);
    return { ok: true };
  });
}
