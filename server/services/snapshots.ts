// Full project snapshots (gzipped JSON in object storage). Created on every
// submission, on demand, and automatically before a restore, so restoring an
// old version can itself always be undone.

import zlib from 'node:zlib';
import { promisify } from 'node:util';
import { db, type Q } from '../db';
import { storage } from '../lib/storage';
import { loadCatalog, type FullCatalog } from './catalog';
import { evaluateCatalog } from './stats';
import { registerJob } from '../lib/queue';
import { applyOps, type Op } from './ops';
import { uuid } from '../lib/util';

const gzip = promisify(zlib.gzip);
const gunzip = promisify(zlib.gunzip);

export interface SnapshotData {
  version: 1;
  projectId: string;
  createdAt: string;
  settings: unknown;
  catalog: FullCatalog;
}

export async function createSnapshot(projectId: string, kind: string, label: string, userId: string | null, q: Q = db()) {
  const p = (await q.query(`SELECT settings FROM projects WHERE id = $1`, [projectId])).rows[0];
  const catalog = await loadCatalog(q, projectId);
  const id = uuid();
  const data: SnapshotData = { version: 1, projectId, createdAt: new Date().toISOString(), settings: p?.settings ?? {}, catalog };
  const key = `projects/${projectId}/snapshots/${id}.json.gz`;
  await storage().put(key, await gzip(Buffer.from(JSON.stringify(data))), 'application/gzip');
  const { completion } = evaluateCatalog(catalog, (p?.settings ?? {}) as any);
  await q.query(
    `INSERT INTO project_snapshots (id, project_id, kind, label, storage_key, stats, product_count, variation_count, created_by)
     VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, $8, $9)`,
    [id, projectId, kind, label, key, completion.summary, catalog.products.length, catalog.variations.length, userId],
  );
  return { id, stats: completion.summary };
}

export async function readSnapshot(snapshotId: string): Promise<{ meta: any; data: SnapshotData }> {
  const meta = (await db().query(`SELECT * FROM project_snapshots WHERE id = $1`, [snapshotId])).rows[0];
  if (!meta) throw new Error('Snapshot not found');
  const buf = await storage().get(meta.storage_key);
  return { meta, data: JSON.parse((await gunzip(buf)).toString('utf8')) };
}

/**
 * Restore a snapshot by computing ops that move the live catalog to the
 * snapshot state. Runs through the normal op engine so it is fully recorded
 * in revision history and synchronised to every open browser.
 */
export async function restoreSnapshot(snapshotId: string, userId: string | null) {
  const { meta, data } = await readSnapshot(snapshotId);
  const projectId = meta.project_id;
  const pre = await createSnapshot(projectId, 'pre_restore', `Automatic backup before restoring "${meta.label || meta.kind}"`, userId);
  const snap = data.catalog;
  const ops: Op[] = [];

  return db().tx(async (q) => {
    const live = await loadCatalog(q, projectId);
    // Structural records first: categories (parents before children), attributes, custom fields
    const liveCats = new Set(live.categories.map((c) => c.id));
    const depth = (id: string | null, guard = 0): number => {
      const c = snap.categories.find((x) => x.id === id);
      return c && c.parentId && guard < 20 ? 1 + depth(c.parentId, guard + 1) : 0;
    };
    for (const c of [...snap.categories].sort((a, b) => depth(a.id) - depth(b.id)))
      ops.push({ op: 'category.upsert', id: c.id, name: c.name, parentId: c.parentId, position: c.position });
    for (const a of snap.attributes) ops.push({ op: 'attribute.upsert', id: a.id, name: a.name, isGlobal: a.isGlobal, position: a.position, terms: a.terms });
    for (const cf of snap.customFields) ops.push({ op: 'customField.upsert', id: cf.id, name: cf.name, fieldType: cf.fieldType, options: cf.options, position: cf.position });

    const liveProducts = new Map(live.products.map((p) => [p.id, p]));
    const snapIds = new Set(snap.products.map((p) => p.id));
    // Products that exist now but not in the snapshot are soft-deleted (restorable)
    const toDelete = live.products.filter((p) => !snapIds.has(p.id)).map((p) => p.id);
    if (toDelete.length) ops.push({ op: 'product.delete', ids: toDelete });
    // Previously deleted products that exist in the snapshot are restored
    const deletedNow = (await q.query(`SELECT id FROM products WHERE project_id = $1 AND deleted_at IS NOT NULL AND id = ANY($2::uuid[])`, [projectId, [...snapIds]])).rows.map(
      (r) => r.id,
    );
    if (deletedNow.length) ops.push({ op: 'product.restore', ids: deletedNow });
    const allIdsInDb = new Set((await q.query(`SELECT id FROM products WHERE project_id = $1`, [projectId])).rows.map((r) => r.id));
    const mediaIds = new Set(live.media.map((m) => m.id));
    const moves: { id: string; sheetPosition: number; manualPosition: number }[] = [];
    const FIELDS = [
      'product_type', 'name', 'sku', 'short_description', 'description', 'brand', 'category_id', 'barcode', 'regular_price', 'sale_price', 'cost_price',
      'currency', 'tax_status', 'stock_quantity', 'stock_status', 'manage_stock', 'allow_backorders', 'weight', 'length', 'width', 'height',
      'shipping_class', 'image_alt', 'seo_title', 'seo_description', 'slug', 'status', 'visibility', 'published_at', 'download_url', 'tags',
      'featured_image', 'gallery_images', 'attributes', 'grouped_children',
    ];
    for (const sp of snap.products) {
      const values: Record<string, unknown> = {};
      for (const f of FIELDS) {
        let v = (sp as any)[f];
        if (f === 'featured_image' && v && !mediaIds.has(v)) v = null;
        if (f === 'gallery_images') v = (v ?? []).filter((m: string) => mediaIds.has(m));
        if (f === 'category_id' && v && !snap.categories.some((c) => c.id === v) && !liveCats.has(v)) v = null;
        values[f] = sp.invalid?.[f] ?? v;
      }
      for (const [k, v] of Object.entries(sp.custom ?? {})) values[`cf:${k}`] = sp.invalid?.[`cf:${k}`] ?? v;
      if (!allIdsInDb.has(sp.id)) ops.push({ op: 'product.create', id: sp.id, values, sheetPosition: sp.sheetPosition, manualPosition: sp.manualPosition });
      else {
        const changes: Record<string, { value: unknown }> = {};
        for (const [k, v] of Object.entries(values)) changes[k] = { value: v };
        // Fields that exist now but not in the snapshot's custom values are cleared
        const lp = liveProducts.get(sp.id);
        for (const k of Object.keys(lp?.custom ?? {})) if (!(k in (sp.custom ?? {}))) changes[`cf:${k}`] = { value: null };
        ops.push({ op: 'product.update', id: sp.id, changes, force: true });
        moves.push({ id: sp.id, sheetPosition: sp.sheetPosition, manualPosition: sp.manualPosition });
      }
    }
    if (moves.length) ops.push({ op: 'product.move', moves });
    // Variations
    const snapVarIds = new Set(snap.variations.map((v) => v.id));
    const liveVarDelete = live.variations.filter((v) => !snapVarIds.has(v.id)).map((v) => v.id);
    if (liveVarDelete.length) ops.push({ op: 'variation.delete', ids: liveVarDelete });
    const allVarIds = new Set((await q.query(`SELECT id, deleted_at FROM product_variations WHERE project_id = $1`, [projectId])).rows.map((r) => r.id));
    const deletedVars = (await q.query(`SELECT id FROM product_variations WHERE project_id = $1 AND deleted_at IS NOT NULL AND id = ANY($2::uuid[])`, [projectId, [...snapVarIds]]))
      .rows.map((r) => r.id);
    if (deletedVars.length) ops.push({ op: 'variation.restore', ids: deletedVars });
    for (const sv of snap.variations) {
      const values: Record<string, unknown> = {};
      for (const f of ['sku', 'enabled', 'regular_price', 'sale_price', 'stock_quantity', 'stock_status', 'image', 'weight', 'length', 'width', 'height', 'barcode', 'description']) {
        let v = (sv as any)[f];
        if (f === 'image' && v && !mediaIds.has(v)) v = null;
        values[f] = sv.invalid?.[f] ?? v;
      }
      for (const [aid, val] of Object.entries(sv.attrs)) if (snap.attributes.some((a) => a.id === aid)) values[`attr:${aid}`] = val;
      if (!allVarIds.has(sv.id)) ops.push({ op: 'variation.create', id: sv.id, productId: sv.productId, values, position: sv.position });
      else {
        const changes: Record<string, { value: unknown }> = {};
        for (const [k, v] of Object.entries(values)) changes[k] = { value: v };
        ops.push({ op: 'variation.update', id: sv.id, changes, force: true });
      }
    }
    // Categories / custom fields created after the snapshot are kept (no data loss); products simply no longer reference them.
    const ctx = { q, projectId, userId, clientId: 'restore', batchId: uuid() };
    const { results } = await applyOps(ctx, ops);
    const failed = results.filter((r) => !r.ok);
    return { preRestoreSnapshotId: pre.id, operations: ops.length, failed: failed.length, errors: failed.slice(0, 20).map((f) => f.error) };
  });
}

registerJob('snapshot.restore', async ({ snapshotId, userId }) => restoreSnapshot(snapshotId, userId));
