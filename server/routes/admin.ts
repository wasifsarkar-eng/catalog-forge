import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { db } from '../db';
import { hashPassword, requireStaff, requireSuperAdmin } from '../lib/auth';
import { visibleProjectsFilter } from '../lib/access';
import { badRequest, conflict, notFound } from '../lib/errors';
import { assertUuid, iso, parseBody } from '../lib/util';
import { activityFromReq } from '../lib/activity';
import { uniqueOrgSlug } from './auth';
import { PENDING_REVIEW } from '../../shared/workflow';
import { nudgeWorkers } from '../lib/queue';

export async function adminRoutes(app: FastifyInstance) {
  app.get('/admin/overview', async (req) => {
    const user = requireStaff(req);
    const f = visibleProjectsFilter(user);
    const [projects, byStatus, users, orgs, jobs, queue] = await Promise.all([
      db().query(
        `SELECT count(*) AS total, coalesce(sum(product_count), 0) AS products, coalesce(sum(variation_count), 0) AS variations, coalesce(sum(image_count), 0) AS images,
                coalesce(round(avg(completion_score)), 0) AS avg_completion,
                count(*) FILTER (WHERE status = ANY($${f.params.length + 1}::text[])) AS pending_review,
                count(*) FILTER (WHERE NOT EXISTS (SELECT 1 FROM project_assignees a WHERE a.project_id = p.id)) AS unassigned
           FROM projects p WHERE p.archived_at IS NULL AND ${f.sql}`,
        [...f.params, PENDING_REVIEW],
      ),
      db().query(`SELECT status, count(*) AS n FROM projects p WHERE p.archived_at IS NULL AND ${f.sql} GROUP BY status`, f.params),
      db().query(`SELECT role, count(*) AS n FROM users WHERE is_active GROUP BY role`),
      db().query(`SELECT count(*) AS n FROM organizations WHERE is_active`),
      db().query(`SELECT status, count(*) AS n FROM jobs WHERE created_at > now() - interval '7 days' GROUP BY status`),
      db().query(
        `SELECT p.id, p.name, p.status, p.completion_score, p.product_count, o.name AS org_name, p.last_activity_at,
                coalesce((SELECT json_agg(u.name) FROM project_assignees a JOIN users u ON u.id = a.user_id WHERE a.project_id = p.id), '[]') AS assignees
           FROM projects p JOIN organizations o ON o.id = p.org_id
          WHERE p.archived_at IS NULL AND p.status = ANY($${f.params.length + 1}::text[]) AND ${f.sql} ORDER BY p.last_activity_at ASC LIMIT 50`,
        [...f.params, PENDING_REVIEW],
      ),
    ]);
    const completion = await db().query(
      `SELECT width_bucket(completion_score, 0, 100.0001, 5) AS bucket, count(*) AS n FROM projects p WHERE p.archived_at IS NULL AND ${f.sql} GROUP BY 1 ORDER BY 1`,
      f.params,
    );
    return {
      projects: Object.fromEntries(Object.entries(projects.rows[0]).map(([k, v]) => [k, Number(v)])),
      byStatus: Object.fromEntries(byStatus.rows.map((r) => [r.status, Number(r.n)])),
      users: Object.fromEntries(users.rows.map((r) => [r.role, Number(r.n)])),
      organizations: Number(orgs.rows[0].n),
      jobs: Object.fromEntries(jobs.rows.map((r) => [r.status, Number(r.n)])),
      completionBuckets: completion.rows.map((r) => ({ bucket: Number(r.bucket), count: Number(r.n) })),
      reviewQueue: queue.rows.map((p) => ({ id: p.id, name: p.name, status: p.status, completionScore: Number(p.completion_score), productCount: p.product_count, orgName: p.org_name, lastActivityAt: iso(p.last_activity_at), assignees: p.assignees })),
    };
  });

  // ---------------------------------------------------------------- organizations
  app.get('/admin/orgs', async (req) => {
    requireStaff(req);
    const r = await db().query(
      `SELECT o.*, (SELECT count(*) FROM organization_memberships m WHERE m.org_id = o.id) AS members,
              (SELECT count(*) FROM projects p WHERE p.org_id = o.id AND p.archived_at IS NULL) AS projects,
              (SELECT coalesce(sum(product_count), 0) FROM projects p WHERE p.org_id = o.id AND p.archived_at IS NULL) AS products
         FROM organizations o ORDER BY o.name`,
    );
    return { orgs: r.rows.map((o) => ({ id: o.id, name: o.name, slug: o.slug, isActive: o.is_active, members: Number(o.members), projects: Number(o.projects), products: Number(o.products), createdAt: iso(o.created_at) })) };
  });

  app.post('/admin/orgs', async (req) => {
    requireSuperAdmin(req);
    const body = parseBody(
      z.object({ name: z.string().trim().min(1).max(160), ownerEmail: z.email().optional(), ownerName: z.string().trim().max(120).optional(), ownerPassword: z.string().min(8).max(200).optional() }),
      req.body,
    );
    const id = await db().tx(async (q) => {
      const o = await q.query<{ id: string }>(`INSERT INTO organizations (name, slug) VALUES ($1, $2) RETURNING id`, [body.name, await uniqueOrgSlug(body.name)]);
      if (body.ownerEmail) {
        let u = (await q.query(`SELECT id, role FROM users WHERE lower(email) = lower($1)`, [body.ownerEmail])).rows[0];
        if (!u) {
          if (!body.ownerPassword) throw badRequest('Set an initial password for the new owner');
          u = (await q.query(`INSERT INTO users (email, name, password_hash, role) VALUES ($1, $2, $3, 'client') RETURNING id`, [body.ownerEmail, body.ownerName || body.ownerEmail, await hashPassword(body.ownerPassword)])).rows[0];
        }
        await q.query(`INSERT INTO organization_memberships (org_id, user_id, role) VALUES ($1, $2, 'owner') ON CONFLICT DO NOTHING`, [o.rows[0].id, u.id]);
      }
      return o.rows[0].id;
    });
    await activityFromReq(req, { orgId: id, action: 'org.created', details: { name: body.name } });
    return { id };
  });

  app.patch('/admin/orgs/:id', async (req) => {
    requireSuperAdmin(req);
    const id = assertUuid((req.params as any).id);
    const body = parseBody(z.object({ name: z.string().trim().min(1).max(160).optional(), isActive: z.boolean().optional() }), req.body);
    await db().query(`UPDATE organizations SET name = coalesce($2, name), is_active = coalesce($3, is_active) WHERE id = $1`, [id, body.name ?? null, body.isActive ?? null]);
    await activityFromReq(req, { orgId: id, action: 'org.updated', details: body });
    return { ok: true };
  });

  // ---------------------------------------------------------------- users
  app.get('/admin/users', async (req) => {
    requireStaff(req);
    const qs = req.query as { q?: string; role?: string };
    const params: unknown[] = [];
    let where = 'TRUE';
    if (qs.q) {
      params.push(`%${qs.q}%`);
      where += ` AND (u.name ILIKE $${params.length} OR u.email ILIKE $${params.length})`;
    }
    if (qs.role) {
      params.push(qs.role.split(','));
      where += ` AND u.role = ANY($${params.length}::text[])`;
    }
    const r = await db().query(
      `SELECT u.id, u.email, u.name, u.role, u.is_active, u.created_at, u.last_login_at,
              coalesce((SELECT json_agg(json_build_object('orgId', o.id, 'orgName', o.name, 'role', m.role, 'canExport', m.can_export))
                          FROM organization_memberships m JOIN organizations o ON o.id = m.org_id WHERE m.user_id = u.id), '[]') AS memberships,
              (SELECT count(*) FROM project_assignees a WHERE a.user_id = u.id) AS assigned
         FROM users u WHERE ${where} ORDER BY u.role, u.name LIMIT 1000`,
      params,
    );
    return {
      users: r.rows.map((u) => ({ id: u.id, email: u.email, name: u.name, role: u.role, isActive: u.is_active, createdAt: iso(u.created_at), lastLoginAt: iso(u.last_login_at), memberships: u.memberships, assignedProjects: Number(u.assigned) })),
    };
  });

  app.post('/admin/users', async (req) => {
    requireSuperAdmin(req);
    const body = parseBody(
      z.object({
        email: z.email(),
        name: z.string().trim().min(1).max(120),
        role: z.enum(['super_admin', 'admin', 'client']),
        password: z.string().min(8).max(200),
        orgId: z.guid().optional(),
        orgRole: z.enum(['owner', 'member', 'viewer']).default('member'),
      }),
      req.body,
    );
    const ex = await db().query(`SELECT 1 FROM users WHERE lower(email) = lower($1)`, [body.email]);
    if (ex.rows.length) throw conflict('A user with this email already exists');
    const id = (await db().query(`INSERT INTO users (email, name, password_hash, role) VALUES ($1, $2, $3, $4) RETURNING id`, [body.email, body.name, await hashPassword(body.password), body.role])).rows[0].id;
    if (body.orgId) await db().query(`INSERT INTO organization_memberships (org_id, user_id, role) VALUES ($1, $2, $3)`, [body.orgId, id, body.orgRole]);
    await activityFromReq(req, { orgId: body.orgId ?? null, action: 'user.created', entityType: 'user', entityId: id, details: { email: body.email, role: body.role } });
    return { id };
  });

  app.patch('/admin/users/:id', async (req) => {
    const me = requireSuperAdmin(req);
    const id = assertUuid((req.params as any).id);
    const body = parseBody(
      z.object({ name: z.string().trim().min(1).max(120).optional(), role: z.enum(['super_admin', 'admin', 'client']).optional(), isActive: z.boolean().optional(), password: z.string().min(8).max(200).optional() }),
      req.body,
    );
    if (id === me.id && (body.role && body.role !== 'super_admin' || body.isActive === false)) throw badRequest('You cannot demote or deactivate yourself');
    const r = await db().query(`UPDATE users SET name = coalesce($2, name), role = coalesce($3, role), is_active = coalesce($4, is_active) WHERE id = $1`, [
      id, body.name ?? null, body.role ?? null, body.isActive ?? null,
    ]);
    if (!r.rowCount) throw notFound();
    if (body.password) await db().query(`UPDATE users SET password_hash = $2 WHERE id = $1`, [id, await hashPassword(body.password)]);
    if (body.isActive === false || body.password) await db().query(`DELETE FROM sessions WHERE user_id = $1`, [id]);
    if (body.role === 'client') await db().query(`DELETE FROM project_assignees WHERE user_id = $1`, [id]);
    await activityFromReq(req, { action: 'user.updated', entityType: 'user', entityId: id, details: { ...body, password: body.password ? '(changed)' : undefined } });
    return { ok: true };
  });

  app.get('/admin/staff', async (req) => {
    requireStaff(req);
    const r = await db().query(`SELECT id, name, email, role FROM users WHERE role IN ('admin', 'super_admin') AND is_active ORDER BY name`);
    return { staff: r.rows };
  });

  // ---------------------------------------------------------------- jobs
  app.get('/admin/jobs', async (req) => {
    requireStaff(req);
    const qs = req.query as { status?: string; type?: string };
    const params: unknown[] = [];
    let where = 'TRUE';
    if (qs.status) {
      params.push(qs.status);
      where += ` AND j.status = $${params.length}`;
    }
    if (qs.type) {
      params.push(qs.type);
      where += ` AND j.type = $${params.length}`;
    }
    const [list, counts] = await Promise.all([
      db().query(
        `SELECT j.id, j.type, j.status, j.attempts, j.max_attempts, j.last_error, j.progress, j.created_at, j.finished_at, j.run_at, j.project_id, p.name AS project_name
           FROM jobs j LEFT JOIN projects p ON p.id = j.project_id WHERE ${where} ORDER BY j.id DESC LIMIT 300`,
        params,
      ),
      db().query(`SELECT type, status, count(*) AS n FROM jobs GROUP BY type, status ORDER BY type`),
    ]);
    return {
      jobs: list.rows.map((j) => ({ id: Number(j.id), type: j.type, status: j.status, attempts: j.attempts, maxAttempts: j.max_attempts, error: j.last_error, progress: j.progress, createdAt: iso(j.created_at), finishedAt: iso(j.finished_at), runAt: iso(j.run_at), projectId: j.project_id, projectName: j.project_name })),
      counts: counts.rows.map((c) => ({ type: c.type, status: c.status, count: Number(c.n) })),
    };
  });

  app.post('/admin/jobs/:id/retry', async (req) => {
    requireSuperAdmin(req);
    const id = Number((req.params as any).id);
    await db().query(`UPDATE jobs SET status = 'queued', run_at = now(), attempts = 0, last_error = NULL, finished_at = NULL WHERE id = $1 AND status = 'failed'`, [id]);
    nudgeWorkers();
    return { ok: true };
  });

  app.post('/admin/jobs/cleanup', async (req) => {
    requireSuperAdmin(req);
    const r = await db().query(`DELETE FROM jobs WHERE status = 'completed' AND finished_at < now() - interval '1 day'`);
    return { deleted: r.rowCount };
  });

  // ---------------------------------------------------------------- logs
  app.get('/admin/activity', async (req) => {
    const user = requireStaff(req);
    const qs = req.query as { orgId?: string; projectId?: string; action?: string; before?: string; userId?: string };
    const params: unknown[] = [];
    let where = 'TRUE';
    if (user.role !== 'super_admin') {
      const f = visibleProjectsFilter(user, 'p', params.length + 1);
      params.push(...f.params);
      where += ` AND a.project_id IN (SELECT p.id FROM projects p WHERE ${f.sql})`;
    }
    for (const [k, col] of [['orgId', 'a.org_id'], ['projectId', 'a.project_id'], ['userId', 'a.user_id']] as const) {
      if ((qs as any)[k]) {
        params.push(assertUuid((qs as any)[k], k));
        where += ` AND ${col} = $${params.length}`;
      }
    }
    if (qs.action) {
      params.push(`${qs.action}%`);
      where += ` AND a.action LIKE $${params.length}`;
    }
    if (qs.before) {
      params.push(Number(qs.before));
      where += ` AND a.id < $${params.length}`;
    }
    const r = await db().query(
      `SELECT a.*, u.name AS user_name, u.email AS user_email, p.name AS project_name, o.name AS org_name
         FROM activity_logs a LEFT JOIN users u ON u.id = a.user_id LEFT JOIN projects p ON p.id = a.project_id LEFT JOIN organizations o ON o.id = a.org_id
        WHERE ${where} ORDER BY a.id DESC LIMIT 200`,
      params,
    );
    return {
      activity: r.rows.map((a) => ({ id: Number(a.id), action: a.action, entityType: a.entity_type, entityId: a.entity_id, details: a.details, ip: a.ip, at: iso(a.created_at), userName: a.user_name, userEmail: a.user_email, projectId: a.project_id, projectName: a.project_name, orgName: a.org_name })),
    };
  });

  app.get('/admin/outbox', async (req) => {
    requireSuperAdmin(req);
    const r = await db().query(`SELECT * FROM email_outbox ORDER BY created_at DESC LIMIT 200`);
    return { emails: r.rows.map((e) => ({ id: e.id, to: e.to_email, subject: e.subject, body: e.body_text, status: e.status, attempts: e.attempts, error: e.error, createdAt: iso(e.created_at), sentAt: iso(e.sent_at) })) };
  });

  app.get('/admin/settings', async (req) => {
    requireSuperAdmin(req);
    const r = await db().query(`SELECT value FROM system_settings WHERE key = 'general'`);
    return { settings: r.rows[0]?.value ?? {} };
  });

  app.put('/admin/settings', async (req) => {
    requireSuperAdmin(req);
    const body = parseBody(z.object({ allowRegistration: z.boolean() }).partial(), req.body);
    const cur = (await db().query(`SELECT value FROM system_settings WHERE key = 'general'`)).rows[0]?.value ?? {};
    const next = { ...cur, ...body };
    await db().query(`INSERT INTO system_settings (key, value) VALUES ('general', $1::jsonb) ON CONFLICT (key) DO UPDATE SET value = excluded.value`, [next]);
    await activityFromReq(req, { action: 'settings.updated', details: body });
    return { settings: next };
  });
}
