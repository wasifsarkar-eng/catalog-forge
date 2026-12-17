import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { db } from '../db';
import { isStaff, requireSuperAdmin, requireUser } from '../lib/auth';
import { projectAccess, requireOrgRole, visibleProjectsFilter } from '../lib/access';
import { badRequest, forbidden } from '../lib/errors';
import { assertUuid, iso, parseBody } from '../lib/util';
import { activityFromReq } from '../lib/activity';
import { createProject, duplicateProject, projectInfo } from '../services/projects';
import { PENDING_REVIEW } from '../../shared/workflow';
import type { ProjectInfo, ProjectPermissions } from '../../shared/types';
import { enqueue } from '../lib/queue';
import { loadAttributes, loadCustomFields } from '../services/catalog';
import { notify } from '../lib/notify';

export function projectDto(p: any, perms: ProjectPermissions): ProjectInfo {
  return {
    id: p.id,
    orgId: p.org_id,
    orgName: p.org_name ?? '',
    name: p.name,
    description: p.description,
    status: p.status,
    exportStatus: p.export_status,
    templateId: p.template_id,
    templateName: p.template_name ?? null,
    settings: p.settings ?? {},
    completionScore: Number(p.completion_score ?? 0),
    completion: p.completion ?? {},
    productCount: p.product_count,
    variationCount: p.variation_count,
    imageCount: p.image_count,
    createdAt: iso(p.created_at),
    updatedAt: iso(p.updated_at),
    lastActivityAt: iso(p.last_activity_at),
    assignees: p.assignees ?? [],
    permissions: perms,
  };
}

const settingsSchema = z
  .object({
    columns: z.record(z.string(), z.array(z.object({ key: z.string().max(80), label: z.string().max(120).optional(), hidden: z.boolean().optional() })).max(500)).optional(),
    completion: z
      .object({
        requiredFields: z.array(z.string().max(80)).max(200).optional(),
        variationRequiredFields: z.array(z.string().max(80)).max(50).optional(),
        requiredAttributes: z.array(z.string().max(120)).max(50).optional(),
        weights: z.record(z.string(), z.number().min(0).max(100)).optional(),
        countErrorsAsIncomplete: z.boolean().optional(),
        includeVariations: z.boolean().optional(),
      })
      .optional(),
    rules: z
      .array(
        z.object({
          id: z.string().max(60),
          appliesTo: z.enum(['product', 'variation']),
          field: z.string().max(80),
          op: z.enum(['required', 'min', 'max', 'minLength', 'maxLength', 'pattern', 'oneOf']),
          value: z.union([z.string().max(500), z.number(), z.array(z.string().max(200))]).optional(),
          severity: z.enum(['error', 'warning']),
          message: z.string().max(300).optional(),
          productTypes: z.array(z.string()).optional(),
        }),
      )
      .max(200)
      .optional(),
    imageMatching: z
      .object({
        patterns: z.array(z.string().max(100)).max(50).optional(),
        caseSensitive: z.boolean().optional(),
        matchBarcode: z.boolean().optional(),
        matchVariations: z.boolean().optional(),
        matchFolders: z.boolean().optional(),
        firstAsFeatured: z.boolean().optional(),
      })
      .optional(),
    weightUnit: z.enum(['kg', 'g', 'lb', 'oz']).optional(),
    dimensionUnit: z.enum(['cm', 'mm', 'in', 'm']).optional(),
    defaultCurrency: z.string().max(3).optional(),
    exportOrdering: z.enum(['sheet', 'manual', 'name', 'sku', 'price', 'created']).optional(),
    defaultProductType: z.string().max(30).optional(),
  })
  .strict();

export async function projectRoutes(app: FastifyInstance) {
  app.get('/dashboard', async (req) => {
    const user = requireUser(req);
    const f = visibleProjectsFilter(user);
    const r = await db().query(
      `SELECT count(*) AS total,
              count(*) FILTER (WHERE status NOT IN ('approved', 'exported')) AS active,
              count(*) FILTER (WHERE status IN ('approved', 'exported')) AS completed,
              count(*) FILTER (WHERE status = ANY($${f.params.length + 1}::text[])) AS pending_review,
              count(*) FILTER (WHERE status = 'changes_requested') AS changes_requested,
              coalesce(sum(product_count), 0) AS products,
              coalesce(sum(product_count) FILTER (WHERE status IN ('submitted','resubmitted','under_review','approved','exported')), 0) AS products_submitted,
              coalesce(sum((completion->>'incompleteProducts')::int), 0) AS incomplete_products,
              coalesce(round(avg(completion_score)), 0) AS avg_completion
         FROM projects p WHERE p.archived_at IS NULL AND ${f.sql}`,
      [...f.params, PENDING_REVIEW],
    );
    const activity = await db().query(
      `SELECT a.id, a.action, a.details, a.created_at, a.project_id, u.name AS user_name, p.name AS project_name
         FROM activity_logs a LEFT JOIN users u ON u.id = a.user_id JOIN projects p ON p.id = a.project_id
        WHERE p.archived_at IS NULL AND ${f.sql} ORDER BY a.id DESC LIMIT 25`,
      f.params,
    );
    return {
      stats: Object.fromEntries(Object.entries(r.rows[0]).map(([k, v]) => [k, Number(v)])),
      activity: activity.rows.map((a) => ({ id: a.id, action: a.action, details: a.details, at: iso(a.created_at), projectId: a.project_id, projectName: a.project_name, userName: a.user_name })),
    };
  });

  app.get('/projects', async (req) => {
    const user = requireUser(req);
    const qs = req.query as { status?: string; orgId?: string; q?: string; assigned?: string; archived?: string };
    const f = visibleProjectsFilter(user);
    const params: unknown[] = [...f.params];
    let where = `${f.sql} AND p.archived_at IS ${qs.archived === 'true' ? 'NOT ' : ''}NULL`;
    if (qs.status) {
      params.push(qs.status.split(','));
      where += ` AND p.status = ANY($${params.length}::text[])`;
    }
    if (qs.orgId) {
      params.push(assertUuid(qs.orgId, 'orgId'));
      where += ` AND p.org_id = $${params.length}`;
    }
    if (qs.q) {
      params.push(`%${qs.q}%`);
      where += ` AND (p.name ILIKE $${params.length} OR o.name ILIKE $${params.length})`;
    }
    if (qs.assigned === 'me') {
      params.push(user.id);
      where += ` AND EXISTS (SELECT 1 FROM project_assignees a WHERE a.project_id = p.id AND a.user_id = $${params.length})`;
    }
    const r = await db().query(
      `SELECT p.id, p.name, p.description, p.status, p.export_status, p.completion_score, p.product_count, p.variation_count, p.image_count,
              p.updated_at, p.last_activity_at, p.created_at, p.org_id, o.name AS org_name, t.name AS template_name, p.completion,
              coalesce((SELECT json_agg(json_build_object('id', u.id, 'name', u.name)) FROM project_assignees a JOIN users u ON u.id = a.user_id WHERE a.project_id = p.id), '[]') AS assignees,
              (SELECT count(*) FROM comments c WHERE c.project_id = p.id AND c.kind = 'correction' AND c.resolved_at IS NULL AND c.parent_id IS NULL) AS open_corrections
         FROM projects p JOIN organizations o ON o.id = p.org_id LEFT JOIN product_templates t ON t.id = p.template_id
        WHERE ${where} ORDER BY p.last_activity_at DESC LIMIT 500`,
      params,
    );
    return {
      projects: r.rows.map((p) => ({
        id: p.id,
        name: p.name,
        description: p.description,
        status: p.status,
        exportStatus: p.export_status,
        completionScore: Number(p.completion_score),
        productCount: p.product_count,
        variationCount: p.variation_count,
        imageCount: p.image_count,
        updatedAt: iso(p.updated_at),
        lastActivityAt: iso(p.last_activity_at),
        createdAt: iso(p.created_at),
        orgId: p.org_id,
        orgName: p.org_name,
        templateName: p.template_name,
        incompleteProducts: p.completion?.incompleteProducts ?? 0,
        errorCount: p.completion?.errorCount ?? 0,
        assignees: p.assignees,
        openCorrections: Number(p.open_corrections),
      })),
    };
  });

  app.post('/projects', async (req) => {
    const user = requireUser(req);
    const body = parseBody(
      z.object({ orgId: z.guid(), name: z.string().trim().min(1).max(200), description: z.string().max(2000).optional(), templateId: z.guid().nullable().optional() }),
      req.body,
    );
    if (user.role !== 'super_admin' && !isStaff(user)) requireOrgRole(user, body.orgId, ['owner', 'member']);
    if (user.role === 'admin' && !user.memberships.some((m) => m.orgId === body.orgId)) {
      // product managers may create projects for any client org; they are auto-assigned
    }
    const id = await createProject({ ...body, userId: user.id });
    if (user.role === 'admin') await db().query(`INSERT INTO project_assignees (project_id, user_id, assigned_by) VALUES ($1, $2, $2) ON CONFLICT DO NOTHING`, [id, user.id]);
    await activityFromReq(req, { orgId: body.orgId, projectId: id, action: 'project.created', entityType: 'project', entityId: id, details: { name: body.name } });
    return { id };
  });

  app.get('/projects/:projectId', async (req) => {
    const projectId = (req.params as any).projectId;
    const access = await projectAccess(req, projectId);
    const p = await projectInfo(db(), projectId);
    return { project: projectDto(p, access.perms) };
  });

  app.patch('/projects/:projectId', async (req) => {
    const projectId = (req.params as any).projectId;
    const access = await projectAccess(req, projectId, 'view');
    const body = parseBody(z.object({ name: z.string().trim().min(1).max(200).optional(), description: z.string().max(2000).optional(), settings: settingsSchema.optional() }), req.body);
    const canEditMeta = access.perms.edit || access.perms.isStaff || access.perms.manage;
    if (!canEditMeta) throw forbidden(access.perms.editLockedReason ?? undefined);
    if (body.settings && (body.settings.completion || body.settings.rules) && !access.perms.isStaff) {
      throw forbidden('Completion scoring and validation rules are configured by your account team');
    }
    if (body.settings) {
      const merged = { ...(access.project.settings ?? {}), ...body.settings };
      if (body.settings.completion) merged.completion = { ...(access.project.settings?.completion ?? {}), ...body.settings.completion };
      if (body.settings.columns) merged.columns = { ...(access.project.settings?.columns ?? {}), ...body.settings.columns };
      await db().query(`UPDATE projects SET settings = $2::jsonb, updated_at = now() WHERE id = $1`, [projectId, merged]);
      await db().query(`INSERT INTO change_log (project_id, entity_type, entity_id, op) VALUES ($1, 'project', $1, 'upsert')`, [projectId]);
      if (body.settings.completion || body.settings.rules) await enqueue('project.stats', { projectId }, { projectId, dedupeKey: `stats:${projectId}` });
    }
    if (body.name || body.description !== undefined)
      await db().query(`UPDATE projects SET name = coalesce($2, name), description = coalesce($3, description), updated_at = now() WHERE id = $1`, [projectId, body.name ?? null, body.description ?? null]);
    await activityFromReq(req, { orgId: access.project.org_id, projectId, action: 'project.updated', details: { fields: Object.keys(body), settings: body.settings ? Object.keys(body.settings) : undefined } });
    const p = await projectInfo(db(), projectId);
    return { project: projectDto(p, access.perms) };
  });

  app.post('/projects/:projectId/duplicate', async (req) => {
    const projectId = (req.params as any).projectId;
    const access = await projectAccess(req, projectId, 'view');
    const user = requireUser(req);
    if (user.role === 'client') requireOrgRole(user, access.project.org_id, ['owner', 'member']);
    const body = parseBody(z.object({ name: z.string().trim().min(1).max(200), includeProducts: z.boolean().default(false) }), req.body);
    const id = await duplicateProject(projectId, { ...body, userId: user.id });
    if (user.role === 'admin') await db().query(`INSERT INTO project_assignees (project_id, user_id, assigned_by) VALUES ($1, $2, $2) ON CONFLICT DO NOTHING`, [id, user.id]);
    await enqueue('project.stats', { projectId: id }, { projectId: id, dedupeKey: `stats:${id}` });
    await activityFromReq(req, { orgId: access.project.org_id, projectId: id, action: 'project.duplicated', details: { from: projectId, includeProducts: body.includeProducts } });
    return { id };
  });

  app.delete('/projects/:projectId', async (req) => {
    const projectId = (req.params as any).projectId;
    const access = await projectAccess(req, projectId, 'manage');
    await db().query(`UPDATE projects SET archived_at = now() WHERE id = $1`, [projectId]);
    await activityFromReq(req, { orgId: access.project.org_id, projectId, action: 'project.archived' });
    return { ok: true };
  });

  app.post('/projects/:projectId/unarchive', async (req) => {
    const user = requireUser(req);
    const projectId = assertUuid((req.params as any).projectId);
    const p = (await db().query(`SELECT org_id FROM projects WHERE id = $1`, [projectId])).rows[0];
    if (!p) throw badRequest('Project not found');
    if (user.role !== 'super_admin') requireOrgRole(user, p.org_id, ['owner']);
    await db().query(`UPDATE projects SET archived_at = NULL WHERE id = $1`, [projectId]);
    return { ok: true };
  });

  app.get('/projects/:projectId/prefs', async (req) => {
    const projectId = (req.params as any).projectId;
    const access = await projectAccess(req, projectId);
    const r = await db().query(`SELECT prefs FROM user_project_prefs WHERE user_id = $1 AND project_id = $2`, [access.user.id, projectId]);
    return { prefs: r.rows[0]?.prefs ?? {} };
  });

  app.put('/projects/:projectId/prefs', async (req) => {
    const projectId = (req.params as any).projectId;
    const access = await projectAccess(req, projectId);
    const prefs = parseBody(z.record(z.string(), z.unknown()), req.body);
    if (JSON.stringify(prefs).length > 200_000) throw badRequest('Preferences too large');
    await db().query(
      `INSERT INTO user_project_prefs (user_id, project_id, prefs) VALUES ($1, $2, $3::jsonb)
       ON CONFLICT (user_id, project_id) DO UPDATE SET prefs = excluded.prefs, updated_at = now()`,
      [access.user.id, projectId, prefs],
    );
    return { ok: true };
  });

  app.put('/projects/:projectId/assignees', async (req) => {
    const me = requireSuperAdmin(req);
    const projectId = assertUuid((req.params as any).projectId);
    const body = parseBody(z.object({ userIds: z.array(z.guid()).max(50) }), req.body);
    const staff = await db().query(`SELECT id FROM users WHERE id = ANY($1::uuid[]) AND role IN ('admin', 'super_admin')`, [body.userIds]);
    if (staff.rows.length !== body.userIds.length) throw badRequest('Only staff users can be assigned');
    const before = (await db().query(`SELECT user_id FROM project_assignees WHERE project_id = $1`, [projectId])).rows.map((r) => r.user_id);
    await db().tx(async (q) => {
      await q.query(`DELETE FROM project_assignees WHERE project_id = $1`, [projectId]);
      if (body.userIds.length)
        await q.query(`INSERT INTO project_assignees (project_id, user_id, assigned_by) SELECT $1, u, $2 FROM unnest($3::uuid[]) u`, [projectId, me.id, body.userIds]);
    });
    const added = body.userIds.filter((u) => !before.includes(u));
    const p = (await db().query(`SELECT name, org_id FROM projects WHERE id = $1`, [projectId])).rows[0];
    if (added.length) await notify({ userIds: added, projectId, type: 'project.assigned', title: `You were assigned to "${p.name}"`, link: `/projects/${projectId}` });
    await activityFromReq(req, { orgId: p.org_id, projectId, action: 'project.assigned', details: { userIds: body.userIds } });
    return { ok: true };
  });

  app.get('/projects/:projectId/activity', async (req) => {
    const projectId = (req.params as any).projectId;
    await projectAccess(req, projectId);
    const before = Number((req.query as any).before) || null;
    const r = await db().query(
      `SELECT a.id, a.action, a.entity_type, a.entity_id, a.details, a.created_at, u.name AS user_name
         FROM activity_logs a LEFT JOIN users u ON u.id = a.user_id
        WHERE a.project_id = $1 ${before ? 'AND a.id < $2' : ''} ORDER BY a.id DESC LIMIT 100`,
      before ? [projectId, before] : [projectId],
    );
    return { activity: r.rows.map((a) => ({ id: Number(a.id), action: a.action, entityType: a.entity_type, entityId: a.entity_id, details: a.details, at: iso(a.created_at), userName: a.user_name })) };
  });

  app.post('/projects/:projectId/save-as-template', async (req) => {
    const projectId = (req.params as any).projectId;
    const access = await projectAccess(req, projectId);
    const body = parseBody(z.object({ name: z.string().trim().min(1).max(160), description: z.string().max(1000).default(''), global: z.boolean().default(false) }), req.body);
    if (body.global && !access.perms.isStaff) throw forbidden('Only administrators can create global templates');
    if (!body.global && access.user.role === 'client') requireOrgRole(access.user, access.project.org_id, ['owner', 'member']);
    const settings = access.project.settings ?? {};
    const cfs = await loadCustomFields(db(), projectId);
    const attrs = await loadAttributes(db(), projectId);
    const toName = (k: string) => (k.startsWith('cf:') ? `cf:${cfs.find((c) => `cf:${c.id}` === k)?.name ?? k.slice(3)}` : k);
    const config = {
      defaultProductType: settings.defaultProductType ?? 'simple',
      columns: (settings.columns?.products ?? []).filter((c: any) => !c.hidden).map((c: any) => toName(c.key)),
      requiredFields: (settings.completion?.requiredFields ?? []).map(toName),
      variationRequiredFields: settings.completion?.variationRequiredFields ?? ['sku', 'regular_price'],
      requiredAttributes: settings.completion?.requiredAttributes ?? [],
      attributes: attrs.map((a) => ({ name: a.name, values: a.terms.slice(0, 200), variation: true })),
      customFields: cfs.map((c) => ({ name: c.name, fieldType: c.fieldType, options: c.options })),
      rules: (settings.rules ?? []).map((r: any) => ({ ...r, field: toName(r.field) })),
      weights: settings.completion?.weights ?? {},
    };
    if (!config.columns.length) delete (config as any).columns;
    const { SYSTEM_TEMPLATES } = await import('../../shared/templates');
    if (!config.columns) (config as any).columns = SYSTEM_TEMPLATES[0].config.columns;
    const r = await db().query(
      `INSERT INTO product_templates (org_id, name, description, category, config, created_by) VALUES ($1, $2, $3, 'custom', $4::jsonb, $5) RETURNING id`,
      [body.global ? null : access.project.org_id, body.name, body.description, config, access.user.id],
    );
    await activityFromReq(req, { orgId: access.project.org_id, projectId, action: 'template.created', entityType: 'template', entityId: r.rows[0].id, details: { name: body.name, global: body.global } });
    return { id: r.rows[0].id };
  });
}
