import { db, type Q } from '../db';
import { applyOps, type Op } from './ops';
import { loadCatalog } from './catalog';
import { randomToken, uuid } from '../lib/util';
import { DEFAULT_IMAGE_MATCHING } from '../../shared/matching';
import type { TemplateConfig } from '../../shared/templates';
import type { ProjectSettings } from '../../shared/types';

/** Build project settings + structural ops (custom fields, attributes) from a template. */
export function settingsFromTemplate(config: TemplateConfig | null) {
  const cfIds = new Map<string, string>();
  const ops: Op[] = [];
  const resolveKey = (k: string) => (k.startsWith('cf:') ? (cfIds.has(k.slice(3)) ? `cf:${cfIds.get(k.slice(3))}` : null) : k);
  if (config) {
    config.customFields.forEach((cf, i) => {
      const id = uuid();
      cfIds.set(cf.name, id);
      ops.push({ op: 'customField.upsert', id, name: cf.name, fieldType: cf.fieldType, options: cf.options ?? [], position: i + 1 });
    });
    config.attributes.forEach((a, i) => ops.push({ op: 'attribute.upsert', id: uuid(), name: a.name, terms: a.values, isGlobal: true, position: i + 1 }));
  }
  const settings: ProjectSettings = {
    columns: config ? { products: config.columns.map(resolveKey).filter((k): k is string => !!k).map((key) => ({ key })) } : undefined,
    completion: config
      ? {
          requiredFields: config.requiredFields.map(resolveKey).filter((k): k is string => !!k),
          variationRequiredFields: config.variationRequiredFields,
          requiredAttributes: config.requiredAttributes,
          weights: config.weights ?? {},
        }
      : undefined,
    rules: config?.rules?.map((r) => ({ ...r, field: resolveKey(r.field) ?? r.field })) ?? [],
    imageMatching: DEFAULT_IMAGE_MATCHING,
    weightUnit: 'kg',
    dimensionUnit: 'cm',
    exportOrdering: 'sheet',
    defaultProductType: config?.defaultProductType ?? 'simple',
  };
  return { settings, ops };
}

export async function createProject(input: { orgId: string; name: string; description?: string; templateId?: string | null; userId: string }) {
  return db().tx(async (q) => {
    let config: TemplateConfig | null = null;
    if (input.templateId) {
      const t = (await q.query(`SELECT config FROM product_templates WHERE id = $1 AND (org_id IS NULL OR org_id = $2)`, [input.templateId, input.orgId])).rows[0];
      if (!t) throw new Error('Template not found');
      config = t.config;
    }
    const { settings, ops } = settingsFromTemplate(config);
    const r = await q.query<{ id: string }>(
      `INSERT INTO projects (org_id, name, description, template_id, settings, created_by) VALUES ($1, $2, $3, $4, $5::jsonb, $6) RETURNING id`,
      [input.orgId, input.name, input.description ?? '', input.templateId ?? null, settings, input.userId],
    );
    const projectId = r.rows[0].id;
    if (ops.length) await applyOps({ q, projectId, userId: input.userId, clientId: 'setup', batchId: uuid() }, ops);
    await q.query(`UPDATE projects SET status = 'draft' WHERE id = $1`, [projectId]);
    return projectId;
  });
}

/** Duplicate a project's structure and (optionally) its catalog data into a new project. */
export async function duplicateProject(sourceId: string, input: { name: string; includeProducts: boolean; userId: string }) {
  const src = (await db().query(`SELECT * FROM projects WHERE id = $1`, [sourceId])).rows[0];
  if (!src) throw new Error('Project not found');
  const catalog = await loadCatalog(db(), sourceId);
  return db().tx(async (q) => {
    const r = await q.query<{ id: string }>(
      `INSERT INTO projects (org_id, name, description, template_id, settings, created_by) VALUES ($1, $2, $3, $4, $5::jsonb, $6) RETURNING id`,
      [src.org_id, input.name, src.description, src.template_id, src.settings, input.userId],
    );
    const projectId = r.rows[0].id;
    const idMap = new Map<string, string>();
    const map = (id: string | null | undefined) => {
      if (!id) return id ?? null;
      if (!idMap.has(id)) idMap.set(id, uuid());
      return idMap.get(id)!;
    };
    const ops: Op[] = [];
    // Custom fields keep their ids' mapping so settings references still resolve
    for (const cf of catalog.customFields) ops.push({ op: 'customField.upsert', id: map(cf.id)!, name: cf.name, fieldType: cf.fieldType, options: cf.options, position: cf.position });
    for (const a of catalog.attributes) ops.push({ op: 'attribute.upsert', id: map(a.id)!, name: a.name, isGlobal: a.isGlobal, position: a.position, terms: a.terms });
    const depth = (c: any, guard = 0): number => (c.parentId && guard < 20 ? 1 + depth(catalog.categories.find((x) => x.id === c.parentId), guard + 1) : 0);
    for (const c of [...catalog.categories].sort((a, b) => depth(a) - depth(b)))
      ops.push({ op: 'category.upsert', id: map(c.id)!, name: c.name, parentId: c.parentId ? map(c.parentId) : null, position: c.position });
    if (input.includeProducts) {
      // Media records point at the same stored files (copy-on-reference)
      for (const m of catalog.media) {
        const src = (await q.query(`SELECT * FROM media_assets WHERE id = $1`, [m.id])).rows[0];
        await q.query(
          `INSERT INTO media_assets (id, project_id, filename, original_path, mime, size_bytes, width, height, sha256, status, error, storage_key, preview_key, thumb_key, public_token, external_url, source, uploaded_by)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18)`,
          [map(m.id), projectId, src.filename, src.original_path, src.mime, src.size_bytes, src.width, src.height, src.sha256, src.status, src.error, src.storage_key, src.preview_key, src.thumb_key, randomToken(18), src.external_url, src.source, input.userId],
        );
      }
      for (const p of catalog.products) {
        const values: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(p)) {
          if (['id', 'version', 'sheetPosition', 'manualPosition', 'custom', 'invalid', 'createdAt', 'updatedAt', 'deleted'].includes(k)) continue;
          if (k === 'category_id') values[k] = map(v as string);
          else if (k === 'featured_image') values[k] = map(v as string);
          else if (k === 'gallery_images') values[k] = (v as string[]).map((x) => map(x));
          else if (k === 'attributes') values[k] = (v as any[]).map((a) => ({ ...a, attributeId: map(a.attributeId) }));
          else values[k] = p.invalid?.[k] ?? v;
        }
        for (const [k, v] of Object.entries(p.custom ?? {})) values[`cf:${map(k)}`] = v;
        ops.push({ op: 'product.create', id: map(p.id)!, values, sheetPosition: p.sheetPosition, manualPosition: p.manualPosition });
      }
      for (const v of catalog.variations) {
        const values: Record<string, unknown> = {};
        for (const k of ['sku', 'enabled', 'regular_price', 'sale_price', 'stock_quantity', 'stock_status', 'weight', 'length', 'width', 'height', 'barcode', 'description'])
          values[k] = v.invalid?.[k] ?? (v as any)[k];
        values.image = map(v.image);
        for (const [aid, val] of Object.entries(v.attrs)) values[`attr:${map(aid)}`] = val;
        ops.push({ op: 'variation.create', id: map(v.id)!, productId: map(v.productId)!, values, position: v.position });
      }
      for (const c of catalog.collections) {
        const cid = map(c.id)!;
        ops.push({ op: 'collection.upsert', id: cid, name: c.name, description: c.description, position: c.position });
        if (c.productIds.length) ops.push({ op: 'collection.setProducts', id: cid, productIds: c.productIds.map((x) => map(x)!), mode: 'replace' });
      }
    }
    // Remap custom field ids inside settings
    let settingsJson = JSON.stringify(src.settings ?? {});
    for (const cf of catalog.customFields) settingsJson = settingsJson.split(`cf:${cf.id}`).join(`cf:${map(cf.id)}`);
    await q.query(`UPDATE projects SET settings = $2::jsonb WHERE id = $1`, [projectId, settingsJson]);
    if (ops.length) await applyOps({ q, projectId, userId: input.userId, clientId: 'duplicate', batchId: uuid() }, ops);
    await q.query(`UPDATE projects SET status = 'draft' WHERE id = $1`, [projectId]);
    return projectId;
  });
}

export async function projectInfo(q: Q, projectId: string) {
  const r = await q.query(
    `SELECT p.*, o.name AS org_name, t.name AS template_name,
            coalesce((SELECT json_agg(json_build_object('id', u.id, 'name', u.name, 'email', u.email))
                        FROM project_assignees a JOIN users u ON u.id = a.user_id WHERE a.project_id = p.id), '[]') AS assignees
       FROM projects p JOIN organizations o ON o.id = p.org_id LEFT JOIN product_templates t ON t.id = p.template_id
      WHERE p.id = $1`,
    [projectId],
  );
  return r.rows[0];
}
