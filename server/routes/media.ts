import type { FastifyInstance } from 'fastify';
import fsp from 'node:fs/promises';
import { z } from 'zod';
import { db } from '../db';
import { projectAccess } from '../lib/access';
import { badRequest, notFound } from '../lib/errors';
import { assertUuid, isUuid, parseBody, uuid } from '../lib/util';
import { storage } from '../lib/storage';
import { enqueue, nudgeWorkers } from '../lib/queue';
import { IMAGE_EXT, mediaStats, registerFailedUpload, registerImageFile, spoolToTemp, type StoredMedia } from '../services/media';
import { loadMedia, loadProducts, loadVariations } from '../services/catalog';
import { matchImages } from '../../shared/matching';
import { config } from '../config';
import { activityFromReq } from '../lib/activity';

export async function mediaRoutes(app: FastifyInstance) {
  app.post('/api/projects/:projectId/media', async (req) => {
    const projectId = (req.params as any).projectId;
    const access = await projectAccess(req, projectId, 'edit');
    if (!req.isMultipart()) throw badRequest('Expected multipart/form-data');
    const batchId = uuid();
    const created: StoredMedia[] = [];
    const zipJobs: number[] = [];
    for await (const part of req.files({ limits: { fileSize: config.maxZipBytes } })) {
      const name = part.filename || 'file';
      const isZip = /\.zip$/i.test(name) || part.mimetype === 'application/zip' || part.mimetype === 'application/x-zip-compressed';
      if (!isZip && !IMAGE_EXT.test(name)) {
        part.file.resume();
        created.push(await registerFailedUpload(projectId, access.user.id, name, 'Unsupported file type. Use JPG, JPEG, PNG, WebP or a ZIP archive.', batchId));
        continue;
      }
      const spooled = await spoolToTemp(part.file, isZip ? config.maxZipBytes : config.maxUploadBytes);
      if (spooled.truncated || (part.file as any).truncated) {
        created.push(await registerFailedUpload(projectId, access.user.id, name, `File exceeds the ${Math.round((isZip ? config.maxZipBytes : config.maxUploadBytes) / 1048576)} MB limit`, batchId));
        continue;
      }
      try {
        if (isZip) {
          const key = `tmp/zips/${uuid()}.zip`;
          await storage().putFile(key, spooled.tmp, 'application/zip');
          const jobId = await enqueue('media.unzip', { projectId, userId: access.user.id, zipKey: key, filename: name, batchId }, { projectId, maxAttempts: 1, priority: 2 });
          if (jobId) zipJobs.push(jobId);
        } else {
          created.push(
            await registerImageFile({ projectId, userId: access.user.id, tmpPath: spooled.tmp, filename: name, size: spooled.size, sha: spooled.sha, source: 'upload', batchId }),
          );
        }
      } finally {
        await fsp.rm(spooled.tmp, { force: true });
      }
    }
    nudgeWorkers();
    await enqueue('project.stats', { projectId }, { projectId, dedupeKey: `stats:${projectId}`, delayMs: 3000 });
    await activityFromReq(req, {
      orgId: access.project.org_id,
      projectId,
      action: 'media.uploaded',
      details: { files: created.length, failed: created.filter((c) => c.status === 'failed').length, duplicates: created.filter((c) => c.duplicateOf).length, zips: zipJobs.length },
    });
    const media = created.length ? await loadMedia(db(), projectId, created.map((c) => c.id)) : [];
    return { batchId, media, zipJobs };
  });

  app.get('/api/projects/:projectId/media/stats', async (req) => {
    const projectId = (req.params as any).projectId;
    await projectAccess(req, projectId);
    return { stats: await mediaStats(projectId) };
  });

  app.post('/api/projects/:projectId/media/match', async (req) => {
    const projectId = (req.params as any).projectId;
    const access = await projectAccess(req, projectId);
    const body = parseBody(
      z.object({
        mediaIds: z.array(z.guid()).max(100_000).optional(),
        onlyUnassigned: z.boolean().default(true),
        config: z
          .object({
            patterns: z.array(z.string().max(100)).max(50).optional(),
            caseSensitive: z.boolean().optional(),
            matchBarcode: z.boolean().optional(),
            matchVariations: z.boolean().optional(),
            matchFolders: z.boolean().optional(),
            firstAsFeatured: z.boolean().optional(),
          })
          .optional(),
      }),
      req.body,
    );
    const [products, variations, media] = await Promise.all([loadProducts(db(), projectId), loadVariations(db(), projectId), loadMedia(db(), projectId)]);
    const used = new Set<string>();
    for (const p of products) {
      if (p.featured_image) used.add(p.featured_image);
      p.gallery_images.forEach((g) => used.add(g));
    }
    for (const v of variations) if (v.image) used.add(v.image);
    let candidates = media.filter((m) => m.status !== 'failed');
    if (body.mediaIds) {
      const s = new Set(body.mediaIds);
      candidates = candidates.filter((m) => s.has(m.id));
    }
    if (body.onlyUnassigned) candidates = candidates.filter((m) => !used.has(m.id));
    const result = matchImages({
      media: candidates.map((m) => ({ id: m.id, filename: m.filename, originalPath: m.originalPath })),
      products,
      variations,
      config: { ...(access.project.settings?.imageMatching ?? {}), ...(body.config ?? {}) },
    });
    return { ...result, considered: candidates.length };
  });

  // Authenticated previews/thumbnails for the app
  app.get('/api/media/:mediaId/:variant', async (req, reply) => {
    const { mediaId, variant } = req.params as { mediaId: string; variant: string };
    if (!isUuid(mediaId) || !['thumb', 'preview', 'original'].includes(variant)) throw notFound();
    const m = (await db().query(`SELECT * FROM media_assets WHERE id = $1`, [mediaId])).rows[0];
    if (!m) throw notFound();
    await projectAccess(req, m.project_id);
    const key = variant === 'thumb' ? m.thumb_key : variant === 'preview' ? m.preview_key : m.storage_key;
    if (!key) throw notFound('Image is still processing');
    const stream = await storage().stream(key).catch(() => null);
    if (!stream) throw notFound();
    reply.header('Cache-Control', 'private, max-age=86400, immutable');
    reply.type(variant === 'original' ? m.mime || 'application/octet-stream' : 'image/webp');
    if (variant === 'original') reply.header('Content-Disposition', `inline; filename="${encodeURIComponent(m.filename)}"`);
    return reply.send(stream);
  });

  // Public original files (unguessable token) — used as image URLs in CMS exports
  app.get('/files/:token/:filename', async (req, reply) => {
    const { token } = req.params as { token: string };
    if (!/^[A-Za-z0-9_-]{16,64}$/.test(token)) throw notFound();
    const m = (await db().query(`SELECT storage_key, mime, filename FROM media_assets WHERE public_token = $1 AND deleted_at IS NULL AND storage_key IS NOT NULL`, [token])).rows[0];
    if (!m) throw notFound();
    const stream = await storage().stream(m.storage_key).catch(() => null);
    if (!stream) throw notFound();
    reply.header('Cache-Control', 'public, max-age=31536000, immutable');
    reply.header('X-Content-Type-Options', 'nosniff');
    reply.type(m.mime || 'application/octet-stream');
    return reply.send(stream);
  });

  app.get('/api/projects/:projectId/media/batches/:batchId', async (req) => {
    const projectId = (req.params as any).projectId;
    await projectAccess(req, projectId);
    const batchId = assertUuid((req.params as any).batchId);
    const r = await db().query(
      `SELECT status, count(*) AS n FROM media_assets WHERE project_id = $1 AND upload_batch_id = $2 GROUP BY status`,
      [projectId, batchId],
    );
    return { counts: Object.fromEntries(r.rows.map((x) => [x.status, Number(x.n)])) };
  });
}
