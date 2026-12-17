// Media pipeline: uploads (single, multiple, ZIP), duplicate detection by
// content hash, and asynchronous optimisation (preview + thumbnail WebP).

import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { Transform, type Readable } from 'node:stream';
import sharp from 'sharp';
import yauzl from 'yauzl';
import { db, type Q } from '../db';
import { storage } from '../lib/storage';
import { enqueue, nudgeWorkers, registerJob } from '../lib/queue';
import { randomToken, safeFilename, uuid } from '../lib/util';
import { config } from '../config';

export const IMAGE_EXT = /\.(jpe?g|png|webp)$/i;
const MIME: Record<string, string> = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp' };

sharp.cache(false);
sharp.concurrency(Math.max(1, Math.min(4, os.cpus().length - 1)));

function mimeFor(name: string) {
  const ext = name.split('.').pop()?.toLowerCase() ?? '';
  return MIME[ext] ?? 'application/octet-stream';
}

async function logMediaChange(q: Q, projectId: string, mediaId: string) {
  await q.query(`INSERT INTO change_log (project_id, entity_type, entity_id, op) VALUES ($1, 'media', $2, 'upsert')`, [projectId, mediaId]);
}

/** Stream an incoming file to a temp path while hashing it. */
export async function spoolToTemp(stream: Readable, maxBytes: number): Promise<{ tmp: string; size: number; sha: string; truncated: boolean }> {
  const tmp = path.join(os.tmpdir(), `cf-up-${Date.now()}-${crypto.randomBytes(6).toString('hex')}`);
  const hash = crypto.createHash('sha256');
  let size = 0;
  let truncated = false;
  const counter = new Transform({
    transform(chunk, _enc, cb) {
      size += chunk.length;
      if (size > maxBytes) {
        truncated = true;
        cb(new Error('File too large'));
        return;
      }
      hash.update(chunk);
      cb(null, chunk);
    },
  });
  try {
    await pipeline(stream, counter, fs.createWriteStream(tmp));
  } catch (e) {
    await fsp.rm(tmp, { force: true });
    if (truncated) return { tmp: '', size, sha: '', truncated: true };
    throw e;
  }
  return { tmp, size, sha: hash.digest('hex'), truncated };
}

export interface StoredMedia {
  id: string;
  filename: string;
  status: string;
  duplicateOf: string | null;
  error: string | null;
}

/** Register an image whose bytes are in a local temp file. */
export async function registerImageFile(opts: {
  projectId: string;
  userId: string | null;
  tmpPath: string;
  filename: string;
  originalPath?: string;
  size: number;
  sha: string;
  source: 'upload' | 'zip';
  batchId: string;
}): Promise<StoredMedia> {
  const id = uuid();
  const filename = safeFilename(opts.filename);
  const ext = filename.split('.').pop()?.toLowerCase() ?? 'bin';
  const key = `projects/${opts.projectId}/originals/${id}.${ext}`;
  const dup = (await db().query(`SELECT id FROM media_assets WHERE project_id = $1 AND sha256 = $2 AND deleted_at IS NULL ORDER BY created_at LIMIT 1`, [opts.projectId, opts.sha]))
    .rows[0];
  await storage().putFile(key, opts.tmpPath, mimeFor(filename));
  await db().query(
    `INSERT INTO media_assets (id, project_id, filename, original_path, mime, size_bytes, sha256, status, duplicate_of, storage_key, public_token, source, upload_batch_id, uploaded_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7, 'pending', $8, $9, $10, $11, $12, $13)`,
    [id, opts.projectId, filename, opts.originalPath ?? filename, mimeFor(filename), opts.size, opts.sha, dup?.id ?? null, key, randomToken(18), opts.source, opts.batchId, opts.userId],
  );
  await logMediaChange(db(), opts.projectId, id);
  await enqueue('media.process', { mediaId: id }, { projectId: opts.projectId, priority: 1 });
  return { id, filename, status: 'pending', duplicateOf: dup?.id ?? null, error: null };
}

/** Record a failed upload so it shows in the "Failed uploads" counter. */
export async function registerFailedUpload(projectId: string, userId: string | null, filename: string, error: string, batchId: string): Promise<StoredMedia> {
  const id = uuid();
  await db().query(
    `INSERT INTO media_assets (id, project_id, filename, original_path, status, error, public_token, source, upload_batch_id, uploaded_by)
     VALUES ($1, $2, $3, $3, 'failed', $4, $5, 'upload', $6, $7)`,
    [id, projectId, safeFilename(filename), error, randomToken(18), batchId, userId],
  );
  await logMediaChange(db(), projectId, id);
  return { id, filename, status: 'failed', duplicateOf: null, error };
}

export async function processMedia(mediaId: string) {
  const m = (await db().query(`SELECT * FROM media_assets WHERE id = $1`, [mediaId])).rows[0];
  if (!m || m.deleted_at || !m.storage_key) return { skipped: true };
  await db().query(`UPDATE media_assets SET status = 'processing' WHERE id = $1`, [mediaId]);
  try {
    const original = await storage().get(m.storage_key);
    const img = sharp(original, { failOn: 'error', limitInputPixels: 268_402_689 });
    const meta = await img.metadata();
    if (!meta.format || !['jpeg', 'png', 'webp'].includes(meta.format)) throw new Error(`Unsupported image format (${meta.format ?? 'unknown'}). Use JPG, PNG or WebP.`);
    const base = sharp(original).rotate();
    const [preview, thumb] = await Promise.all([
      base.clone().resize({ width: 1600, height: 1600, fit: 'inside', withoutEnlargement: true }).webp({ quality: 82 }).toBuffer(),
      base.clone().resize({ width: 320, height: 320, fit: 'inside', withoutEnlargement: true }).webp({ quality: 72 }).toBuffer(),
    ]);
    const pk = `projects/${m.project_id}/previews/${mediaId}.webp`;
    const tk = `projects/${m.project_id}/thumbs/${mediaId}.webp`;
    await storage().put(pk, preview, 'image/webp');
    await storage().put(tk, thumb, 'image/webp');
    const oriented = (meta.orientation ?? 1) >= 5;
    await db().query(
      `UPDATE media_assets SET status = 'ready', error = NULL, preview_key = $2, thumb_key = $3, width = $4, height = $5, mime = $6, processed_at = now() WHERE id = $1`,
      [mediaId, pk, tk, oriented ? meta.height : meta.width, oriented ? meta.width : meta.height, `image/${meta.format}`],
    );
  } catch (e: any) {
    await db().query(`UPDATE media_assets SET status = 'failed', error = $2, processed_at = now() WHERE id = $1`, [mediaId, String(e?.message || e).slice(0, 500)]);
  }
  await logMediaChange(db(), m.project_id, mediaId);
  return { ok: true };
}

registerJob('media.process', async ({ mediaId }) => processMedia(mediaId));

// ---------------------------------------------------------------------------
// ZIP archives
// ---------------------------------------------------------------------------

function openZip(file: string): Promise<yauzl.ZipFile> {
  return new Promise((resolve, reject) => yauzl.open(file, { lazyEntries: true, autoClose: true, decodeStrings: true }, (err, zf) => (err ? reject(err) : resolve(zf!))));
}

export async function extractZip(payload: { projectId: string; userId: string | null; zipKey: string; filename: string; batchId: string }, progress: (p: unknown) => Promise<void>) {
  const { path: zipPath, cleanup } = await storage().localPath(payload.zipKey);
  const report = { archive: payload.filename, images: 0, skipped: 0, failed: 0, duplicates: 0, totalEntries: 0, errors: [] as string[] };
  const maxEntry = config.maxUploadBytes;
  let totalBytes = 0;
  try {
    const zf = await openZip(zipPath);
    await new Promise<void>((resolve, reject) => {
      zf.on('error', reject);
      zf.on('end', () => resolve());
      zf.on('entry', async (entry: yauzl.Entry) => {
        report.totalEntries++;
        const name = entry.fileName;
        const base = name.split('/').pop() ?? '';
        const isDir = name.endsWith('/');
        if (isDir || name.startsWith('__MACOSX/') || base.startsWith('.') || !base) {
          zf.readEntry();
          return;
        }
        if (!IMAGE_EXT.test(base)) {
          report.skipped++;
          zf.readEntry();
          return;
        }
        if (entry.uncompressedSize > maxEntry) {
          report.failed++;
          await registerFailedUpload(payload.projectId, payload.userId, base, `File inside ZIP exceeds ${Math.round(maxEntry / 1048576)} MB`, payload.batchId);
          zf.readEntry();
          return;
        }
        totalBytes += entry.uncompressedSize;
        if (totalBytes > config.maxZipBytes * 2 || report.totalEntries > 200_000) {
          reject(new Error('Archive expands beyond the allowed size'));
          return;
        }
        zf.openReadStream(entry, async (err, rs) => {
          if (err || !rs) {
            report.failed++;
            report.errors.push(`${name}: ${err?.message}`);
            zf.readEntry();
            return;
          }
          try {
            const spooled = await spoolToTemp(rs, maxEntry);
            if (spooled.truncated) throw new Error('File too large');
            const r = await registerImageFile({
              projectId: payload.projectId,
              userId: payload.userId,
              tmpPath: spooled.tmp,
              filename: base,
              originalPath: name,
              size: spooled.size,
              sha: spooled.sha,
              source: 'zip',
              batchId: payload.batchId,
            });
            await fsp.rm(spooled.tmp, { force: true });
            report.images++;
            if (r.duplicateOf) report.duplicates++;
            if (report.images % 50 === 0) {
              await progress({ ...report, errors: undefined });
              nudgeWorkers();
            }
          } catch (e: any) {
            report.failed++;
            await registerFailedUpload(payload.projectId, payload.userId, base, e.message, payload.batchId);
          }
          zf.readEntry();
        });
      });
      zf.readEntry();
    });
  } finally {
    await cleanup();
    await storage().delete(payload.zipKey).catch(() => {});
  }
  nudgeWorkers();
  await enqueue('project.stats', { projectId: payload.projectId }, { projectId: payload.projectId, dedupeKey: `stats:${payload.projectId}`, delayMs: 2000 });
  return report;
}

registerJob('media.unzip', async (payload, ctx) => extractZip(payload, ctx.progress));

export async function mediaStats(projectId: string) {
  const r = await db().query(
    `WITH m AS (SELECT * FROM media_assets WHERE project_id = $1 AND deleted_at IS NULL),
          used AS (SELECT DISTINCT media_id FROM product_images pi JOIN products p ON p.id = pi.product_id AND p.deleted_at IS NULL
                   UNION SELECT DISTINCT image_id FROM product_variations WHERE project_id = $1 AND deleted_at IS NULL AND image_id IS NOT NULL)
     SELECT count(*) AS total,
            count(*) FILTER (WHERE id IN (SELECT media_id FROM used)) AS assigned,
            count(*) FILTER (WHERE id NOT IN (SELECT media_id FROM used) AND status <> 'failed') AS unassigned,
            count(*) FILTER (WHERE duplicate_of IS NOT NULL) AS duplicates,
            count(*) FILTER (WHERE status = 'failed') AS failed,
            count(*) FILTER (WHERE status IN ('pending', 'processing')) AS processing,
            coalesce(sum(size_bytes), 0) AS bytes,
            (SELECT count(*) FROM products p WHERE p.project_id = $1 AND p.deleted_at IS NULL
               AND NOT EXISTS (SELECT 1 FROM product_images pi WHERE pi.product_id = p.id AND pi.role = 'featured')) AS products_missing_images
       FROM m`,
    [projectId],
  );
  const x = r.rows[0];
  return Object.fromEntries(Object.entries(x).map(([k, v]) => [k, Number(v)]));
}
