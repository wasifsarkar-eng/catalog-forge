import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { db } from '../db';
import { projectAccess } from '../lib/access';
import { badRequest, notFound } from '../lib/errors';
import { iso, parseBody, uuid, assertUuid } from '../lib/util';
import { applyOps, entitiesFor, opsBodySchema, type Op } from '../services/ops';
import { currentCursor, loadCatalog, loadCommentIndex, loadProducts } from '../services/catalog';
import { projectInfo } from '../services/projects';
import { projectDto } from './projects';
import { createSnapshot, readSnapshot } from '../services/snapshots';
import { enqueue, nudgeWorkers } from '../lib/queue';
import { evaluateCatalog, refreshProjectStats } from '../services/stats';
import { activityFromReq } from '../lib/activity';
import type { CatalogPayload } from '../../shared/types';

export async function catalogRoutes(app: FastifyInstance) {
  app.get('/projects/:projectId/catalog', async (req) => {
    const projectId = (req.params as any).projectId;
    const access = await projectAccess(req, projectId);
    const [cursor, catalog, info, commentIndex] = await Promise.all([
      currentCursor(db(), projectId),
      loadCatalog(db(), projectId),
      projectInfo(db(), projectId),
      loadCommentIndex(db(), projectId, access.perms.isStaff),
    ]);
    const payload: CatalogPayload = { project: projectDto(info, access.perms), ...catalog, commentIndex, cursor };
    return payload;
  });

  app.post('/projects/:projectId/ops', async (req) => {
    const projectId = (req.params as any).projectId;
    const access = await projectAccess(req, projectId, 'edit');
    const body = parseBody(opsBodySchema, req.body);
    const batchId = uuid();
    const out = await db().tx(async (q) => {
      const { results, affected } = await applyOps({ q, projectId, userId: access.user.id, clientId: body.clientId ?? null, batchId }, body.ops as Op[]);
      return { results, affected };
    });
    nudgeWorkers();
    const entities = await entitiesFor(db(), projectId, out.affected.sets, out.affected.deleted);
    const cursor = await currentCursor(db(), projectId);
    return { batchId, results: out.results, entities, cursor };
  });

  // Change feed for multi-user synchronisation (polled by open browsers)
  app.get('/projects/:projectId/changes', async (req) => {
    const projectId = (req.params as any).projectId;
    const access = await projectAccess(req, projectId);
    const qs = req.query as { since?: string; clientId?: string };
    const since = Number(qs.since ?? 0);
    const r = await db().query(
      `SELECT entity_type, entity_id, max(id) AS id, (array_agg(op ORDER BY id DESC))[1] AS op, bool_and(client_id IS NOT DISTINCT FROM $3) AS own
         FROM change_log WHERE project_id = $1 AND id > $2 GROUP BY entity_type, entity_id LIMIT 20001`,
      [projectId, since, qs.clientId ?? null],
    );
    const cursor = r.rows.reduce((m, x) => Math.max(m, Number(x.id)), since);
    if (r.rows.length > 20000) return { reload: true, cursor };
    const sets: any = { product: new Set(), variation: new Set(), category: new Set(), attribute: new Set(), media: new Set(), collection: new Set(), customField: new Set() };
    const deleted: any = { product: new Set(), variation: new Set(), category: new Set(), attribute: new Set(), media: new Set(), collection: new Set(), customField: new Set() };
    let projectChanged = false;
    for (const row of r.rows) {
      if (row.own) continue;
      if (row.entity_type === 'project') {
        projectChanged = true;
        continue;
      }
      if (!sets[row.entity_type]) continue;
      (row.op === 'delete' ? deleted : sets)[row.entity_type].add(row.entity_id);
    }
    const anything = Object.values(sets).some((s: any) => s.size) || Object.values(deleted).some((s: any) => s.size);
    const entities = anything ? await entitiesFor(db(), projectId, sets, deleted) : null;
    const project = projectChanged || anything ? projectDto(await projectInfo(db(), projectId), access.perms) : null;
    const commentIndex = await loadCommentIndex(db(), projectId, access.perms.isStaff);
    return { cursor, entities, project, commentIndex };
  });

  app.get('/projects/:projectId/validation', async (req) => {
    const projectId = (req.params as any).projectId;
    const access = await projectAccess(req, projectId);
    const catalog = await loadCatalog(db(), projectId);
    const { validation, completion } = evaluateCatalog(catalog, access.project.settings ?? {});
    return { summary: completion.summary, issues: validation.issues.slice(0, 2000), errorCount: validation.errorCount, warningCount: validation.warningCount };
  });

  app.post('/projects/:projectId/recalculate', async (req) => {
    const projectId = (req.params as any).projectId;
    await projectAccess(req, projectId);
    return { summary: await refreshProjectStats(projectId) };
  });

  // ------------------------------------------------------------------ history
  app.get('/projects/:projectId/revisions', async (req) => {
    const projectId = (req.params as any).projectId;
    await projectAccess(req, projectId);
    const qs = req.query as { entityId?: string; before?: string; limit?: string; batches?: string };
    const params: unknown[] = [projectId];
    let where = 'r.project_id = $1';
    if (qs.entityId) {
      params.push(assertUuid(qs.entityId, 'entityId'));
      where += ` AND r.entity_id = $${params.length}`;
    }
    if (qs.before) {
      params.push(Number(qs.before));
      where += ` AND r.id < $${params.length}`;
    }
    const limit = Math.min(500, Number(qs.limit) || 200);
    if (qs.batches === 'true') {
      // Grouped by save batch: one line per user action
      const r = await db().query(
        `SELECT r.batch_id, min(r.id) AS first_id, max(r.id) AS last_id, count(*) AS changes, count(DISTINCT r.entity_id) AS entities,
                min(r.created_at) AS at, max(u.name) AS user_name, array_agg(DISTINCT r.field) AS fields, array_agg(DISTINCT r.entity_type) AS types
           FROM revisions r LEFT JOIN users u ON u.id = r.user_id WHERE ${where}
          GROUP BY r.batch_id ORDER BY max(r.id) DESC LIMIT ${limit}`,
        params,
      );
      return {
        batches: r.rows.map((b) => ({ batchId: b.batch_id, firstId: Number(b.first_id), lastId: Number(b.last_id), changes: Number(b.changes), entities: Number(b.entities), at: iso(b.at), userName: b.user_name, fields: b.fields, types: b.types })),
      };
    }
    const r = await db().query(
      `SELECT r.id, r.entity_type, r.entity_id, r.field, r.old_value, r.new_value, r.batch_id, r.created_at, u.name AS user_name
         FROM revisions r LEFT JOIN users u ON u.id = r.user_id WHERE ${where} ORDER BY r.id DESC LIMIT ${limit}`,
      params,
    );
    return {
      revisions: r.rows.map((x) => ({ id: Number(x.id), entityType: x.entity_type, entityId: x.entity_id, field: x.field, oldValue: x.old_value, newValue: x.new_value, batchId: x.batch_id, at: iso(x.created_at), userName: x.user_name })),
    };
  });

  app.post('/projects/:projectId/revisions/revert', async (req) => {
    const projectId = (req.params as any).projectId;
    const access = await projectAccess(req, projectId, 'edit');
    const body = parseBody(z.object({ revisionIds: z.array(z.number().int()).max(20000).optional(), batchId: z.guid().optional(), clientId: z.string().optional() }), req.body);
    if (!body.revisionIds?.length && !body.batchId) throw badRequest('Nothing to revert');
    const r = await db().query(
      `SELECT * FROM revisions WHERE project_id = $1 AND ${body.batchId ? 'batch_id = $2' : 'id = ANY($2::bigint[])'} ORDER BY id DESC`,
      [projectId, body.batchId ?? body.revisionIds],
    );
    const ops: Op[] = [];
    const del: Record<string, string[]> = { product: [], variation: [] };
    const res: Record<string, string[]> = { product: [], variation: [] };
    const updates = new Map<string, { type: string; changes: Record<string, { value: unknown }> }>();
    for (const rev of r.rows) {
      if (rev.field === '_created') del[rev.entity_type]?.push(rev.entity_id);
      else if (rev.field === '_deleted') res[rev.entity_type]?.push(rev.entity_id);
      else if (rev.field === '_restored') del[rev.entity_type]?.push(rev.entity_id);
      else if (rev.entity_type === 'product' || rev.entity_type === 'variation') {
        const key = `${rev.entity_type}:${rev.entity_id}`;
        const u = updates.get(key) ?? { type: rev.entity_type as string, changes: {} as Record<string, { value: unknown }> };
        // Oldest revision wins when reverting several changes to the same field
        u.changes[rev.field] = { value: rev.old_value?.i ?? rev.old_value?.v ?? null };
        updates.set(key, u);
      }
    }
    if (res.product.length) ops.push({ op: 'product.restore', ids: res.product });
    if (res.variation.length) ops.push({ op: 'variation.restore', ids: res.variation });
    for (const [key, u] of updates) {
      const id = key.split(':')[1];
      ops.push(u.type === 'product' ? { op: 'product.update', id, changes: u.changes, force: true } : { op: 'variation.update', id, changes: u.changes, force: true });
    }
    if (del.variation.length) ops.push({ op: 'variation.delete', ids: del.variation });
    if (del.product.length) ops.push({ op: 'product.delete', ids: del.product });
    const out = await db().tx((q) => applyOps({ q, projectId, userId: access.user.id, clientId: body.clientId ?? null, batchId: uuid() }, ops));
    await activityFromReq(req, { orgId: access.project.org_id, projectId, action: 'history.reverted', details: { revisions: r.rows.length } });
    const entities = await entitiesFor(db(), projectId, out.affected.sets, out.affected.deleted);
    return { results: out.results, entities, cursor: await currentCursor(db(), projectId) };
  });

  app.get('/projects/:projectId/deleted', async (req) => {
    const projectId = (req.params as any).projectId;
    await projectAccess(req, projectId);
    const r = await db().query(
      `SELECT id, name, sku, deleted_at FROM products WHERE project_id = $1 AND deleted_at IS NOT NULL ORDER BY deleted_at DESC LIMIT 2000`,
      [projectId],
    );
    return { products: r.rows.map((p) => ({ id: p.id, name: p.name, sku: p.sku, deletedAt: iso(p.deleted_at) })) };
  });

  // ---------------------------------------------------------------- snapshots
  app.get('/projects/:projectId/snapshots', async (req) => {
    const projectId = (req.params as any).projectId;
    await projectAccess(req, projectId);
    const r = await db().query(
      `SELECT s.id, s.kind, s.label, s.stats, s.product_count, s.variation_count, s.created_at, u.name AS user_name,
              (SELECT number FROM submissions sub WHERE sub.snapshot_id = s.id) AS submission_number
         FROM project_snapshots s LEFT JOIN users u ON u.id = s.created_by WHERE s.project_id = $1 ORDER BY s.created_at DESC`,
      [projectId],
    );
    return {
      snapshots: r.rows.map((s) => ({ id: s.id, kind: s.kind, label: s.label, stats: s.stats, productCount: s.product_count, variationCount: s.variation_count, at: iso(s.created_at), userName: s.user_name, submissionNumber: s.submission_number })),
    };
  });

  app.post('/projects/:projectId/snapshots', async (req) => {
    const projectId = (req.params as any).projectId;
    const access = await projectAccess(req, projectId);
    const body = parseBody(z.object({ label: z.string().max(200).default('') }), req.body);
    const s = await createSnapshot(projectId, 'manual', body.label || 'Manual snapshot', access.user.id);
    await activityFromReq(req, { orgId: access.project.org_id, projectId, action: 'snapshot.created', entityType: 'snapshot', entityId: s.id, details: { label: body.label } });
    return s;
  });

  app.get('/snapshots/:snapshotId', async (req) => {
    const sid = assertUuid((req.params as any).snapshotId);
    const meta = (await db().query(`SELECT project_id FROM project_snapshots WHERE id = $1`, [sid])).rows[0];
    if (!meta) throw notFound();
    await projectAccess(req, meta.project_id);
    const { data, meta: m } = await readSnapshot(sid);
    const current = await loadProducts(db(), meta.project_id);
    const snapIds = new Set(data.catalog.products.map((p) => p.id));
    const curMap = new Map(current.map((p) => [p.id, p]));
    let changed = 0;
    for (const p of data.catalog.products) {
      const c = curMap.get(p.id);
      if (c && c.version !== p.version) changed++;
    }
    return {
      snapshot: { id: m.id, kind: m.kind, label: m.label, at: iso(m.created_at), stats: m.stats },
      catalog: data.catalog,
      diff: { added: current.filter((p) => !snapIds.has(p.id)).length, removed: data.catalog.products.filter((p) => !curMap.has(p.id)).length, changed },
    };
  });

  app.post('/snapshots/:snapshotId/restore', async (req) => {
    const sid = assertUuid((req.params as any).snapshotId);
    const meta = (await db().query(`SELECT project_id, label, kind FROM project_snapshots WHERE id = $1`, [sid])).rows[0];
    if (!meta) throw notFound();
    const access = await projectAccess(req, meta.project_id, 'edit');
    const jobId = await enqueue('snapshot.restore', { snapshotId: sid, userId: access.user.id }, { projectId: meta.project_id, maxAttempts: 1 });
    nudgeWorkers();
    await activityFromReq(req, { orgId: access.project.org_id, projectId: meta.project_id, action: 'snapshot.restore_requested', entityType: 'snapshot', entityId: sid, details: { label: meta.label } });
    return { jobId };
  });

  app.get('/jobs/:jobId', async (req) => {
    const jobId = Number((req.params as any).jobId);
    const j = (await db().query(`SELECT id, type, status, attempts, last_error, result, progress, project_id, created_at, finished_at FROM jobs WHERE id = $1`, [jobId])).rows[0];
    if (!j) throw notFound();
    if (j.project_id) await projectAccess(req, j.project_id);
    else if (req.user?.role !== 'super_admin') throw notFound();
    return { job: { id: Number(j.id), type: j.type, status: j.status, attempts: j.attempts, error: j.last_error, result: j.result, progress: j.progress, createdAt: iso(j.created_at), finishedAt: iso(j.finished_at) } };
  });
}
