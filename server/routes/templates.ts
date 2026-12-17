import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { db } from '../db';
import { isStaff, requireUser } from '../lib/auth';
import { requireOrgRole } from '../lib/access';
import { forbidden, notFound } from '../lib/errors';
import { assertUuid, iso, parseBody } from '../lib/util';
import { activityFromReq } from '../lib/activity';

const configSchema = z.object({
  defaultProductType: z.string().max(30),
  columns: z.array(z.string().max(160)).max(500),
  requiredFields: z.array(z.string().max(160)).max(200),
  variationRequiredFields: z.array(z.string().max(80)).max(50),
  requiredAttributes: z.array(z.string().max(120)).max(50),
  attributes: z.array(z.object({ name: z.string().max(120), values: z.array(z.string().max(200)).max(1000), variation: z.boolean() })).max(100),
  customFields: z
    .array(z.object({ name: z.string().max(120), fieldType: z.enum(['text', 'longtext', 'number', 'integer', 'boolean', 'enum', 'date', 'url']), options: z.array(z.string().max(200)).optional() }))
    .max(200),
  rules: z.array(z.any()).max(200),
  weights: z.record(z.string(), z.number()).optional(),
});

function dto(t: any) {
  return { id: t.id, orgId: t.org_id, orgName: t.org_name ?? null, name: t.name, description: t.description, category: t.category, config: t.config, isSystem: t.is_system, createdAt: iso(t.created_at), updatedAt: iso(t.updated_at), usage: Number(t.usage ?? 0) };
}

export async function templateRoutes(app: FastifyInstance) {
  app.get('/templates', async (req) => {
    const user = requireUser(req);
    const orgIds = user.memberships.map((m) => m.orgId);
    const r = await db().query(
      `SELECT t.*, o.name AS org_name, (SELECT count(*) FROM projects p WHERE p.template_id = t.id) AS usage
         FROM product_templates t LEFT JOIN organizations o ON o.id = t.org_id
        WHERE t.org_id IS NULL OR ${isStaff(user) ? 'TRUE' : 't.org_id = ANY($1::uuid[])'}
        ORDER BY t.org_id NULLS FIRST, t.is_system DESC, t.name`,
      isStaff(user) ? [] : [orgIds],
    );
    return { templates: r.rows.map(dto) };
  });

  app.post('/templates', async (req) => {
    const user = requireUser(req);
    const body = parseBody(z.object({ name: z.string().trim().min(1).max(160), description: z.string().max(1000).default(''), orgId: z.guid().nullable(), config: configSchema }), req.body);
    if (!body.orgId && !isStaff(user)) throw forbidden('Only administrators can create global templates');
    if (body.orgId && !isStaff(user)) requireOrgRole(user, body.orgId, ['owner', 'member']);
    const r = await db().query(`INSERT INTO product_templates (org_id, name, description, category, config, created_by) VALUES ($1, $2, $3, 'custom', $4::jsonb, $5) RETURNING *`, [
      body.orgId, body.name, body.description, body.config, user.id,
    ]);
    await activityFromReq(req, { orgId: body.orgId, action: 'template.created', entityType: 'template', entityId: r.rows[0].id, details: { name: body.name } });
    return { template: dto(r.rows[0]) };
  });

  app.patch('/templates/:id', async (req) => {
    const user = requireUser(req);
    const id = assertUuid((req.params as any).id);
    const t = (await db().query(`SELECT * FROM product_templates WHERE id = $1`, [id])).rows[0];
    if (!t) throw notFound();
    if (t.is_system && user.role !== 'super_admin') throw forbidden('Built-in templates can only be changed by a super admin');
    if (!t.org_id && !isStaff(user)) throw forbidden();
    if (t.org_id && !isStaff(user)) requireOrgRole(user, t.org_id, ['owner', 'member']);
    const body = parseBody(z.object({ name: z.string().trim().min(1).max(160).optional(), description: z.string().max(1000).optional(), config: configSchema.optional() }), req.body);
    const r = await db().query(
      `UPDATE product_templates SET name = coalesce($2, name), description = coalesce($3, description), config = coalesce($4::jsonb, config), updated_at = now() WHERE id = $1 RETURNING *`,
      [id, body.name ?? null, body.description ?? null, body.config ? JSON.stringify(body.config) : null],
    );
    await activityFromReq(req, { orgId: t.org_id, action: 'template.updated', entityType: 'template', entityId: id });
    return { template: dto(r.rows[0]) };
  });

  app.delete('/templates/:id', async (req) => {
    const user = requireUser(req);
    const id = assertUuid((req.params as any).id);
    const t = (await db().query(`SELECT * FROM product_templates WHERE id = $1`, [id])).rows[0];
    if (!t) throw notFound();
    if (t.is_system) throw forbidden('Built-in templates cannot be deleted');
    if (!t.org_id && !isStaff(user)) throw forbidden();
    if (t.org_id && !isStaff(user)) requireOrgRole(user, t.org_id, ['owner', 'member']);
    await db().query(`DELETE FROM product_templates WHERE id = $1`, [id]);
    return { ok: true };
  });
}
