import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { db } from '../db';
import { isStaff, requireUser } from '../lib/auth';
import { projectAccess, requireOrgRole } from '../lib/access';
import { badRequest, forbidden, notFound } from '../lib/errors';
import { assertUuid, iso, parseBody } from '../lib/util';
import { enqueue, nudgeWorkers } from '../lib/queue';
import { listExporters, getExporter } from '../exporters/registry';
import { DEFAULT_EXPORT_OPTIONS } from '../exporters/types';
import { performExport } from '../services/exports';
import { storage } from '../lib/storage';
import { activityFromReq } from '../lib/activity';
import { PRODUCT_FIELDS } from '../../shared/fields';
import { loadCustomFields } from '../services/catalog';

const profileConfigSchema = z.object({
  options: z
    .object({
      ordering: z.enum(['sheet', 'manual', 'name', 'sku', 'price', 'created']).optional(),
      includeVariations: z.boolean().optional(),
      onlyEnabledVariations: z.boolean().optional(),
      statusFilter: z.array(z.string()).optional(),
      collectionId: z.guid().nullable().optional(),
      productIds: z.array(z.guid()).nullable().optional(),
      imageUrlMode: z.enum(['absolute', 'filename', 'base']).optional(),
      imageBaseUrl: z.string().max(500).optional(),
      booleanFormat: z.enum(['platform', 'TRUE/FALSE', '1/0', 'yes/no']).optional(),
      priceDecimals: z.number().int().min(0).max(6).optional(),
      delimiter: z.enum([',', ';', '\t']).optional(),
      attributeNameMap: z.record(z.string(), z.string()).optional(),
      targetWeightUnit: z.enum(['kg', 'g', 'lb', 'oz']).optional(),
      targetDimensionUnit: z.enum(['cm', 'mm', 'in', 'm']).optional(),
      defaultStatus: z.enum(['draft', 'published']).optional(),
      seoPlugin: z.enum(['yoast', 'rankmath', 'none']).optional(),
      htmlDescriptions: z.boolean().optional(),
      includeCustomFields: z.boolean().optional(),
      includeInvalidRaw: z.boolean().optional(),
    })
    .optional(),
  columns: z.array(z.object({ source: z.string().max(300), header: z.string().max(300), include: z.boolean() })).max(1000).optional(),
});

function profileDto(p: any) {
  return { id: p.id, orgId: p.org_id, name: p.name, platform: p.platform, config: p.config, isSystem: p.is_system, createdAt: iso(p.created_at), updatedAt: iso(p.updated_at), orgName: p.org_name ?? null };
}

async function resolveConfig(req: any, platform: string, profileId?: string | null, inline?: z.infer<typeof profileConfigSchema>) {
  let cfg: any = {};
  let name = '';
  if (profileId) {
    const p = (await db().query(`SELECT * FROM export_profiles WHERE id = $1`, [profileId])).rows[0];
    if (!p) throw notFound('Export profile not found');
    const user = requireUser(req);
    if (p.org_id && !isStaff(user) && !user.memberships.some((m) => m.orgId === p.org_id)) throw notFound('Export profile not found');
    if (p.platform !== platform) throw badRequest('Profile is for a different platform');
    cfg = p.config ?? {};
    name = p.name;
  }
  if (inline) cfg = { options: { ...(cfg.options ?? {}), ...(inline.options ?? {}) }, columns: inline.columns ?? cfg.columns };
  return { cfg, name };
}

export async function exportRoutes(app: FastifyInstance) {
  app.get('/exporters', async (req) => {
    requireUser(req);
    return {
      exporters: listExporters().map((e) => ({ id: e.id, label: e.label, format: e.format, description: e.description, baseColumns: e.baseColumns, supportsMapping: e.supportsMapping, defaults: { ...DEFAULT_EXPORT_OPTIONS, ...e.defaults } })),
      sourceFields: PRODUCT_FIELDS.map((f) => ({ key: f.key, label: f.label, group: f.group })),
    };
  });

  app.get('/export-profiles', async (req) => {
    const user = requireUser(req);
    const orgIds = user.memberships.map((m) => m.orgId);
    const r = await db().query(
      `SELECT e.*, o.name AS org_name FROM export_profiles e LEFT JOIN organizations o ON o.id = e.org_id
        WHERE e.org_id IS NULL OR ${isStaff(user) ? 'TRUE' : 'e.org_id = ANY($1::uuid[])'} ORDER BY e.is_system DESC, e.name`,
      isStaff(user) ? [] : [orgIds],
    );
    return { profiles: r.rows.map(profileDto) };
  });

  app.post('/export-profiles', async (req) => {
    const user = requireUser(req);
    const body = parseBody(z.object({ name: z.string().trim().min(1).max(160), platform: z.string(), orgId: z.guid().nullable(), config: profileConfigSchema }), req.body);
    if (!getExporter(body.platform)) throw badRequest('Unknown platform');
    if (!body.orgId && !isStaff(user)) throw forbidden('Only administrators can create global export profiles');
    if (body.orgId && !isStaff(user)) requireOrgRole(user, body.orgId, ['owner', 'member']);
    const r = await db().query(`INSERT INTO export_profiles (org_id, name, platform, config, created_by) VALUES ($1, $2, $3, $4::jsonb, $5) RETURNING *`, [
      body.orgId, body.name, body.platform, body.config, user.id,
    ]);
    await activityFromReq(req, { orgId: body.orgId, action: 'export_profile.created', entityType: 'export_profile', entityId: r.rows[0].id, details: { name: body.name, platform: body.platform } });
    return { profile: profileDto(r.rows[0]) };
  });

  app.patch('/export-profiles/:id', async (req) => {
    const user = requireUser(req);
    const id = assertUuid((req.params as any).id);
    const p = (await db().query(`SELECT * FROM export_profiles WHERE id = $1`, [id])).rows[0];
    if (!p) throw notFound();
    if (p.is_system && user.role !== 'super_admin') throw forbidden('System profiles can only be changed by a super admin');
    if (!p.org_id && !isStaff(user)) throw forbidden();
    if (p.org_id && !isStaff(user)) requireOrgRole(user, p.org_id, ['owner', 'member']);
    const body = parseBody(z.object({ name: z.string().trim().min(1).max(160).optional(), config: profileConfigSchema.optional() }), req.body);
    const r = await db().query(`UPDATE export_profiles SET name = coalesce($2, name), config = coalesce($3::jsonb, config), updated_at = now() WHERE id = $1 RETURNING *`, [
      id, body.name ?? null, body.config ? JSON.stringify(body.config) : null,
    ]);
    return { profile: profileDto(r.rows[0]) };
  });

  app.delete('/export-profiles/:id', async (req) => {
    const user = requireUser(req);
    const id = assertUuid((req.params as any).id);
    const p = (await db().query(`SELECT * FROM export_profiles WHERE id = $1`, [id])).rows[0];
    if (!p) throw notFound();
    if (p.is_system) throw forbidden('System profiles cannot be deleted');
    if (!p.org_id && !isStaff(user)) throw forbidden();
    if (p.org_id && !isStaff(user)) requireOrgRole(user, p.org_id, ['owner', 'member']);
    await db().query(`DELETE FROM export_profiles WHERE id = $1`, [id]);
    return { ok: true };
  });

  const runSchema = z.object({ platform: z.string(), profileId: z.guid().nullable().optional(), config: profileConfigSchema.optional() });

  app.post('/projects/:projectId/exports/preview', async (req) => {
    const projectId = (req.params as any).projectId;
    await projectAccess(req, projectId);
    const body = parseBody(runSchema, req.body);
    const { cfg } = await resolveConfig(req, body.platform, body.profileId, body.config);
    const out = await performExport(db(), projectId, body.platform, cfg);
    const cfs = await loadCustomFields(db(), projectId);
    return {
      headers: out.headers,
      rows: out.rows.slice(0, 60),
      document: out.document ? JSON.stringify(out.document, null, 2).slice(0, 20000) : undefined,
      issues: out.issues.slice(0, 300),
      failed: out.failed.slice(0, 300),
      stats: out.stats,
      totalIssues: out.issues.length,
      errorCount: out.issues.filter((i) => i.severity === 'error').length,
      customFields: cfs.map((c) => ({ key: `cf:${c.id}`, label: c.name })),
    };
  });

  app.post('/projects/:projectId/exports', async (req) => {
    const projectId = (req.params as any).projectId;
    const access = await projectAccess(req, projectId, 'export');
    const body = parseBody(runSchema, req.body);
    const exporter = getExporter(body.platform);
    if (!exporter) throw badRequest('Unknown platform');
    const { cfg, name } = await resolveConfig(req, body.platform, body.profileId, body.config);
    const r = await db().query<{ id: string }>(
      `INSERT INTO export_jobs (project_id, profile_id, profile_name, platform, config, created_by) VALUES ($1, $2, $3, $4, $5::jsonb, $6) RETURNING id`,
      [projectId, body.profileId ?? null, name || exporter.label, body.platform, cfg, access.user.id],
    );
    await enqueue('export.run', { exportJobId: r.rows[0].id }, { projectId, maxAttempts: 2, priority: 3 });
    nudgeWorkers();
    await activityFromReq(req, { orgId: access.project.org_id, projectId, action: 'export.requested', entityType: 'export', entityId: r.rows[0].id, details: { platform: body.platform, profile: name } });
    return { id: r.rows[0].id };
  });

  app.get('/projects/:projectId/exports', async (req) => {
    const projectId = (req.params as any).projectId;
    await projectAccess(req, projectId);
    const r = await db().query(
      `SELECT e.id, e.platform, e.profile_name, e.status, e.file_name, e.row_count, e.error, e.created_at, e.finished_at,
              e.report->'stats' AS stats, (e.report->>'errorCount')::int AS error_count, (e.report->>'failedCount')::int AS failed_count, u.name AS user_name
         FROM export_jobs e LEFT JOIN users u ON u.id = e.created_by WHERE e.project_id = $1 ORDER BY e.created_at DESC LIMIT 100`,
      [projectId],
    );
    return {
      exports: r.rows.map((e) => ({
        id: e.id, platform: e.platform, profileName: e.profile_name, status: e.status, fileName: e.file_name, rowCount: e.row_count, error: e.error,
        createdAt: iso(e.created_at), finishedAt: iso(e.finished_at), stats: e.stats, errorCount: e.error_count ?? 0, failedCount: e.failed_count ?? 0, userName: e.user_name,
      })),
    };
  });

  app.get('/exports/:id', async (req) => {
    const id = assertUuid((req.params as any).id);
    const e = (await db().query(`SELECT * FROM export_jobs WHERE id = $1`, [id])).rows[0];
    if (!e) throw notFound();
    await projectAccess(req, e.project_id);
    return { export: { id: e.id, platform: e.platform, profileName: e.profile_name, status: e.status, fileName: e.file_name, rowCount: e.row_count, report: e.report, error: e.error, config: e.config, createdAt: iso(e.created_at), finishedAt: iso(e.finished_at) } };
  });

  app.get('/exports/:id/download', async (req, reply) => {
    const id = assertUuid((req.params as any).id);
    const e = (await db().query(`SELECT * FROM export_jobs WHERE id = $1`, [id])).rows[0];
    if (!e || !e.file_key) throw notFound('Export file not available');
    await projectAccess(req, e.project_id, 'export');
    const stream = await storage().stream(e.file_key);
    const type = e.file_name.endsWith('.json') ? 'application/json' : e.file_name.endsWith('.xlsx') ? 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' : 'text/csv; charset=utf-8';
    reply.type(type);
    reply.header('Content-Disposition', `attachment; filename="${e.file_name.replace(/"/g, '')}"`);
    return reply.send(stream);
  });

  app.get('/exports/:id/report.csv', async (req, reply) => {
    const id = assertUuid((req.params as any).id);
    const e = (await db().query(`SELECT * FROM export_jobs WHERE id = $1`, [id])).rows[0];
    if (!e) throw notFound();
    await projectAccess(req, e.project_id);
    const { toCsv } = await import('../lib/csv');
    const rows = [
      ...(e.report?.failedRecords ?? []).map((f: any) => ({ Type: 'Failed record', Severity: 'error', SKU: f.sku, Product: f.name, Message: f.reason })),
      ...(e.report?.issues ?? []).map((i: any) => ({ Type: 'Issue', Severity: i.severity, SKU: i.sku ?? '', Product: '', Message: i.message })),
    ];
    reply.type('text/csv; charset=utf-8');
    reply.header('Content-Disposition', `attachment; filename="export-report-${id.slice(0, 8)}.csv"`);
    return toCsv(['Type', 'Severity', 'SKU', 'Product', 'Message'], rows);
  });
}
