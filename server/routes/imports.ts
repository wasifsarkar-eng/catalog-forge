import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { db } from '../db';
import { projectAccess } from '../lib/access';
import { badRequest, notFound } from '../lib/errors';
import { assertUuid, iso, parseBody, safeFilename, uuid } from '../lib/util';
import { storage } from '../lib/storage';
import { enqueue, nudgeWorkers } from '../lib/queue';
import { IMPORT_TARGETS, parseSpreadsheet, suggestMapping } from '../services/imports';
import { loadAttributes, loadCustomFields } from '../services/catalog';
import { activityFromReq } from '../lib/activity';

export async function importRoutes(app: FastifyInstance) {
  app.post('/projects/:projectId/imports', async (req) => {
    const projectId = (req.params as any).projectId;
    const access = await projectAccess(req, projectId, 'edit');
    const file = await req.file({ limits: { fileSize: 200 * 1024 * 1024 } });
    if (!file) throw badRequest('Upload a CSV or XLSX file');
    const name = safeFilename(file.filename);
    if (!/\.(csv|tsv|txt|xlsx|xlsm)$/i.test(name)) throw badRequest('Supported formats: CSV, TSV, XLSX');
    const buf = await file.toBuffer();
    const sheet = await parseSpreadsheet(buf, name);
    if (!sheet.headers.length) throw badRequest('The file has no header row');
    const key = `projects/${projectId}/imports/${uuid()}-${name}`;
    await storage().put(key, buf);
    const cfs = await loadCustomFields(db(), projectId);
    const mapping = suggestMapping(sheet.headers, cfs);
    const r = await db().query<{ id: string }>(
      `INSERT INTO import_jobs (project_id, file_key, file_name, headers, mapping, row_count, created_by) VALUES ($1, $2, $3, $4::jsonb, $5::jsonb, $6, $7) RETURNING id`,
      [projectId, key, name, JSON.stringify(sheet.headers), mapping, sheet.rows.length, access.user.id],
    );
    const attrs = await loadAttributes(db(), projectId);
    return {
      id: r.rows[0].id,
      fileName: name,
      headers: sheet.headers,
      sample: sheet.rows.slice(0, 8),
      rowCount: sheet.rows.length,
      mapping,
      targets: [
        ...IMPORT_TARGETS,
        ...cfs.map((c) => ({ value: `cf:${c.id}`, label: c.name, group: 'Custom Fields' })),
        ...attrs.map((a) => ({ value: `vattr:${a.name}`, label: `Variation attribute: ${a.name}`, group: 'Variations' })),
      ],
    };
  });

  app.post('/imports/:id/start', async (req) => {
    const id = assertUuid((req.params as any).id);
    const job = (await db().query(`SELECT * FROM import_jobs WHERE id = $1`, [id])).rows[0];
    if (!job) throw notFound();
    const access = await projectAccess(req, job.project_id, 'edit');
    if (job.status !== 'uploaded' && job.status !== 'failed') throw badRequest('Import already started');
    const body = parseBody(
      z.object({ mapping: z.record(z.string(), z.string().max(200)), options: z.object({ mode: z.enum(['append', 'upsert']).default('upsert'), skipEmpty: z.boolean().default(true) }).default({ mode: 'upsert', skipEmpty: true }) }),
      req.body,
    );
    await db().query(`UPDATE import_jobs SET mapping = $2::jsonb, options = $3::jsonb, status = 'queued', error = NULL WHERE id = $1`, [id, body.mapping, body.options]);
    const jobId = await enqueue('import.run', { importId: id }, { projectId: job.project_id, maxAttempts: 1, priority: 3 });
    nudgeWorkers();
    await activityFromReq(req, { orgId: access.project.org_id, projectId: job.project_id, action: 'import.started', entityType: 'import', entityId: id, details: { file: job.file_name, rows: job.row_count } });
    return { jobId };
  });

  app.get('/imports/:id', async (req) => {
    const id = assertUuid((req.params as any).id);
    const job = (await db().query(`SELECT * FROM import_jobs WHERE id = $1`, [id])).rows[0];
    if (!job) throw notFound();
    await projectAccess(req, job.project_id);
    const progress = (await db().query(`SELECT progress FROM jobs WHERE type = 'import.run' AND payload->>'importId' = $1 ORDER BY id DESC LIMIT 1`, [id])).rows[0]?.progress;
    return { import: { id: job.id, status: job.status, fileName: job.file_name, rowCount: job.row_count, report: job.report, error: job.error, createdAt: iso(job.created_at), finishedAt: iso(job.finished_at), progress } };
  });
}
