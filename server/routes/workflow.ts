// Submission / review / approval workflow and comments.

import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { db } from '../db';
import { projectAccess } from '../lib/access';
import { badRequest, forbidden, notFound } from '../lib/errors';
import { assertUuid, iso, parseBody } from '../lib/util';
import { activityFromReq } from '../lib/activity';
import { clientRecipients, notify, staffRecipients } from '../lib/notify';
import { availableTransitions, nextStatus, STATUS_LABEL, TRANSITIONS } from '../../shared/workflow';
import { createSnapshot } from '../services/snapshots';
import { refreshProjectStats } from '../services/stats';
import { projectInfo } from '../services/projects';
import { projectDto } from './projects';
import { computeAccess } from '../lib/access';
import { requireUser } from '../lib/auth';

export async function workflowRoutes(app: FastifyInstance) {
  app.post('/projects/:projectId/workflow', async (req) => {
    const projectId = (req.params as any).projectId;
    const access = await projectAccess(req, projectId, 'view');
    const body = parseBody(z.object({ action: z.enum(['submit', 'start_review', 'request_changes', 'approve', 'reject', 'reopen', 'withdraw']), note: z.string().max(5000).default('') }), req.body);
    const status = access.project.status;
    const clientCanAct = access.user.memberships.some((m) => m.orgId === access.project.org_id && m.role !== 'viewer');
    const allowed = availableTransitions(status, access.perms.isStaff, clientCanAct);
    const t = allowed.find((x) => x.action === body.action);
    if (!t) {
      const exists = TRANSITIONS.find((x) => x.action === body.action);
      if (exists && exists.actor === 'staff' && !access.perms.isStaff) throw forbidden('Only reviewers can do that');
      throw badRequest(`Cannot ${body.action.replace('_', ' ')} while the catalog is "${STATUS_LABEL[status] ?? status}"`);
    }
    if (t.requiresNote && !body.note.trim()) throw badRequest('Please describe what needs to change');
    const to = nextStatus(t, status);
    const user = access.user;

    let submissionId: string | null = null;
    if (body.action === 'submit') {
      const stats = await refreshProjectStats(projectId);
      const snap = await createSnapshot(projectId, 'submission', '', user.id);
      const num = Number((await db().query(`SELECT coalesce(max(number), 0) + 1 AS n FROM submissions WHERE project_id = $1`, [projectId])).rows[0].n);
      await db().query(`UPDATE project_snapshots SET label = $2 WHERE id = $1`, [snap.id, `Submission #${num}`]);
      submissionId = (
        await db().query<{ id: string }>(
          `INSERT INTO submissions (project_id, number, snapshot_id, status, message, stats, submitted_by) VALUES ($1, $2, $3, 'submitted', $4, $5::jsonb, $6) RETURNING id`,
          [projectId, num, snap.id, body.note, stats ?? {}, user.id],
        )
      ).rows[0].id;
    } else {
      submissionId = (await db().query(`SELECT id FROM submissions WHERE project_id = $1 ORDER BY number DESC LIMIT 1`, [projectId])).rows[0]?.id ?? null;
      if (submissionId) {
        const subStatus = { start_review: 'under_review', request_changes: 'changes_requested', reject: 'changes_requested', approve: 'approved', withdraw: 'withdrawn', reopen: null }[body.action];
        if (subStatus)
          await db().query(`UPDATE submissions SET status = $2, closed_at = CASE WHEN $2 IN ('approved','changes_requested','withdrawn') THEN now() ELSE closed_at END WHERE id = $1`, [submissionId, subStatus]);
      }
      if (body.action === 'approve') {
        const snap = await createSnapshot(projectId, 'approval', 'Approved version', user.id);
        void snap;
      }
    }
    await db().query(`UPDATE projects SET status = $2, updated_at = now(), last_activity_at = now() WHERE id = $1`, [projectId, to]);
    await db().query(`INSERT INTO approval_records (project_id, submission_id, action, from_status, to_status, note, user_id) VALUES ($1, $2, $3, $4, $5, $6, $7)`, [
      projectId, submissionId, body.action, status, to, body.note, user.id,
    ]);
    await db().query(`INSERT INTO change_log (project_id, entity_type, entity_id, op) VALUES ($1, 'project', $1, 'upsert')`, [projectId]);
    if (body.note.trim() && body.action !== 'submit')
      await db().query(`INSERT INTO comments (project_id, kind, body, author_id, is_internal) VALUES ($1, $2, $3, $4, false)`, [
        projectId, body.action === 'request_changes' || body.action === 'reject' ? 'correction' : 'comment', `${t.label}: ${body.note}`, user.id,
      ]);
    await activityFromReq(req, { orgId: access.project.org_id, projectId, action: `workflow.${body.action}`, details: { from: status, to, note: body.note.slice(0, 500) } });

    const pname = access.project.name;
    const link = `/projects/${projectId}/review`;
    if (t.actor === 'client') {
      await notify({ userIds: await staffRecipients(projectId), projectId, type: `workflow.${body.action}`, title: `${user.name} ${body.action === 'withdraw' ? 'withdrew' : status === 'changes_requested' ? 'resubmitted' : 'submitted'} "${pname}"`, body: body.note, link });
    } else {
      const titles: Record<string, string> = {
        start_review: `Review started for "${pname}"`,
        request_changes: `Changes requested on "${pname}"`,
        reject: `"${pname}" was not approved — changes needed`,
        approve: `"${pname}" was approved`,
        reopen: `"${pname}" was reopened for editing`,
      };
      await notify({ userIds: await clientRecipients(projectId), projectId, type: `workflow.${body.action}`, title: titles[body.action] ?? `Status changed: ${pname}`, body: body.note, link });
    }
    const updated = await computeAccess(user, projectId);
    return { project: projectDto(await projectInfo(db(), projectId), updated!.perms) };
  });

  app.get('/projects/:projectId/review', async (req) => {
    const projectId = (req.params as any).projectId;
    await projectAccess(req, projectId);
    const [subs, approvals] = await Promise.all([
      db().query(
        `SELECT s.*, u.name AS user_name FROM submissions s LEFT JOIN users u ON u.id = s.submitted_by WHERE s.project_id = $1 ORDER BY s.number DESC`,
        [projectId],
      ),
      db().query(
        `SELECT a.*, u.name AS user_name, u.role AS user_role FROM approval_records a LEFT JOIN users u ON u.id = a.user_id WHERE a.project_id = $1 ORDER BY a.created_at DESC LIMIT 200`,
        [projectId],
      ),
    ]);
    return {
      submissions: subs.rows.map((s) => ({ id: s.id, number: s.number, status: s.status, message: s.message, stats: s.stats, snapshotId: s.snapshot_id, submittedAt: iso(s.submitted_at), closedAt: iso(s.closed_at), userName: s.user_name })),
      history: approvals.rows.map((a) => ({ id: a.id, action: a.action, from: a.from_status, to: a.to_status, note: a.note, at: iso(a.created_at), userName: a.user_name, userRole: a.user_role })),
    };
  });

  // ------------------------------------------------------------------ comments
  app.get('/projects/:projectId/comments', async (req) => {
    const projectId = (req.params as any).projectId;
    const access = await projectAccess(req, projectId);
    const qs = req.query as { productId?: string; variationId?: string; field?: string; open?: string; kind?: string };
    const params: unknown[] = [projectId];
    let where = 'c.project_id = $1';
    if (!access.perms.isStaff) where += ' AND NOT c.is_internal';
    if (qs.productId) {
      params.push(assertUuid(qs.productId, 'productId'));
      where += ` AND (c.product_id = $${params.length} OR c.parent_id IN (SELECT id FROM comments WHERE product_id = $${params.length}))`;
    }
    if (qs.variationId) {
      params.push(assertUuid(qs.variationId, 'variationId'));
      where += ` AND (c.variation_id = $${params.length} OR c.parent_id IN (SELECT id FROM comments WHERE variation_id = $${params.length}))`;
    }
    if (qs.field) {
      params.push(qs.field);
      where += ` AND (c.field = $${params.length} OR c.parent_id IS NOT NULL)`;
    }
    if (qs.kind) {
      params.push(qs.kind);
      where += ` AND c.kind = $${params.length}`;
    }
    if (qs.open === 'true') where += ' AND (c.resolved_at IS NULL OR c.parent_id IS NOT NULL)';
    const r = await db().query(
      `SELECT c.*, u.name AS author_name, u.role AS author_role, p.name AS product_name, p.sku AS product_sku, v.sku AS variation_sku, ru.name AS resolved_by_name
         FROM comments c LEFT JOIN users u ON u.id = c.author_id LEFT JOIN products p ON p.id = c.product_id
         LEFT JOIN product_variations v ON v.id = c.variation_id LEFT JOIN users ru ON ru.id = c.resolved_by
        WHERE ${where} ORDER BY c.created_at ASC LIMIT 2000`,
      params,
    );
    return {
      comments: r.rows.map((c) => ({
        id: c.id,
        parentId: c.parent_id,
        productId: c.product_id,
        variationId: c.variation_id,
        field: c.field,
        kind: c.kind,
        body: c.body,
        isInternal: c.is_internal,
        authorId: c.author_id,
        authorName: c.author_name,
        authorRole: c.author_role,
        productName: c.product_name,
        productSku: c.product_sku,
        variationSku: c.variation_sku,
        resolvedAt: iso(c.resolved_at),
        resolvedByName: c.resolved_by_name,
        createdAt: iso(c.created_at),
        updatedAt: iso(c.updated_at),
      })),
    };
  });

  app.post('/projects/:projectId/comments', async (req) => {
    const projectId = (req.params as any).projectId;
    const access = await projectAccess(req, projectId);
    const body = parseBody(
      z.object({
        body: z.string().trim().min(1).max(10_000),
        productId: z.guid().nullable().optional(),
        variationId: z.guid().nullable().optional(),
        field: z.string().max(80).nullable().optional(),
        parentId: z.guid().nullable().optional(),
        kind: z.enum(['comment', 'correction', 'note']).default('comment'),
        isInternal: z.boolean().default(false),
      }),
      req.body,
    );
    const isStaff = access.perms.isStaff;
    if ((body.isInternal || body.kind === 'note') && !isStaff) throw forbidden('Only staff can add internal notes');
    if (body.kind === 'correction' && !isStaff) body.kind = 'comment';
    const isViewer = !isStaff && access.user.memberships.find((m) => m.orgId === access.project.org_id)?.role === 'viewer';
    if (isViewer) throw forbidden('Viewers cannot comment');
    let { productId, variationId, field } = body;
    let internal = body.isInternal || body.kind === 'note';
    if (body.parentId) {
      const parent = (await db().query(`SELECT * FROM comments WHERE id = $1 AND project_id = $2`, [body.parentId, projectId])).rows[0];
      if (!parent || (parent.is_internal && !isStaff)) throw notFound('Comment not found');
      productId = parent.product_id;
      variationId = parent.variation_id;
      field = parent.field;
      internal = parent.is_internal;
    }
    if (productId && !(await db().query(`SELECT 1 FROM products WHERE id = $1 AND project_id = $2`, [productId, projectId])).rows.length) throw badRequest('Unknown product');
    if (variationId && !(await db().query(`SELECT 1 FROM product_variations WHERE id = $1 AND project_id = $2`, [variationId, projectId])).rows.length) throw badRequest('Unknown variation');
    const r = await db().query<{ id: string }>(
      `INSERT INTO comments (project_id, product_id, variation_id, field, parent_id, kind, body, is_internal, author_id) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`,
      [projectId, productId ?? null, variationId ?? null, field ?? null, body.parentId ?? null, body.parentId ? 'comment' : body.kind, body.body, internal, access.user.id],
    );
    await db().query(`INSERT INTO change_log (project_id, entity_type, entity_id, op) VALUES ($1, 'comment', $2, 'upsert')`, [projectId, r.rows[0].id]);
    await activityFromReq(req, { orgId: access.project.org_id, projectId, action: internal ? 'comment.internal' : `comment.${body.kind}`, entityType: 'comment', entityId: r.rows[0].id, details: { productId, field } });
    if (!internal) {
      const recipients = isStaff ? await clientRecipients(projectId) : await staffRecipients(projectId);
      const where = productId ? ` on ${(await db().query(`SELECT coalesce(nullif(sku,''), name) AS n FROM products WHERE id = $1`, [productId])).rows[0]?.n ?? 'a product'}` : '';
      await notify({
        userIds: recipients.filter((u) => u !== access.user.id),
        projectId,
        type: body.kind === 'correction' ? 'comment.correction' : 'comment.new',
        title: `${access.user.name} ${body.kind === 'correction' ? 'requested a correction' : 'commented'}${where} in "${access.project.name}"`,
        body: body.body.slice(0, 500),
        link: `/projects/${projectId}/review`,
        email: true,
      });
    }
    return { id: r.rows[0].id };
  });

  app.patch('/comments/:commentId', async (req) => {
    const user = requireUser(req);
    const cid = assertUuid((req.params as any).commentId);
    const c = (await db().query(`SELECT * FROM comments WHERE id = $1`, [cid])).rows[0];
    if (!c) throw notFound();
    const access = await projectAccess(req, c.project_id);
    if (c.is_internal && !access.perms.isStaff) throw notFound();
    const body = parseBody(z.object({ body: z.string().trim().min(1).max(10_000).optional(), resolved: z.boolean().optional() }), req.body);
    if (body.body !== undefined && c.author_id !== user.id) throw forbidden('You can only edit your own comments');
    if (body.resolved !== undefined && !access.perms.isStaff && c.author_id !== user.id && !access.perms.edit && c.kind !== 'correction') throw forbidden();
    await db().query(
      `UPDATE comments SET body = coalesce($2, body), resolved_at = CASE WHEN $3::boolean IS NULL THEN resolved_at WHEN $3 THEN now() ELSE NULL END,
              resolved_by = CASE WHEN $3::boolean IS NULL THEN resolved_by WHEN $3 THEN $4::uuid ELSE NULL END, updated_at = now() WHERE id = $1`,
      [cid, body.body ?? null, body.resolved ?? null, user.id],
    );
    await db().query(`INSERT INTO change_log (project_id, entity_type, entity_id, op) VALUES ($1, 'comment', $2, 'upsert')`, [c.project_id, cid]);
    if (body.resolved) await activityFromReq(req, { orgId: access.project.org_id, projectId: c.project_id, action: 'comment.resolved', entityType: 'comment', entityId: cid });
    return { ok: true };
  });

  app.delete('/comments/:commentId', async (req) => {
    const user = requireUser(req);
    const cid = assertUuid((req.params as any).commentId);
    const c = (await db().query(`SELECT * FROM comments WHERE id = $1`, [cid])).rows[0];
    if (!c) throw notFound();
    const access = await projectAccess(req, c.project_id);
    if (c.author_id !== user.id && user.role !== 'super_admin') throw forbidden('You can only delete your own comments');
    await db().query(`DELETE FROM comments WHERE id = $1`, [cid]);
    await db().query(`INSERT INTO change_log (project_id, entity_type, entity_id, op) VALUES ($1, 'comment', $2, 'delete')`, [c.project_id, cid]);
    void access;
    return { ok: true };
  });
}
