// Catalog loaders: assemble the client/exporter representation of products and
// variations from the normalized relational tables.

import type { Q } from '../db';
import { config } from '../config';
import type {
  Attribute,
  Category,
  Collection,
  CommentIndexEntry,
  CustomFieldDef,
  MediaAsset,
  ProductAttr,
  ProductRow,
  VariationRow,
} from '../../shared/types';
import { iso } from '../lib/util';

export type LoadedProduct = ProductRow & { deleted?: boolean };
export type LoadedVariation = VariationRow & { deleted?: boolean };

const num = (v: unknown) => (v === null || v === undefined ? null : Number(v));

export async function loadProducts(q: Q, projectId: string, opts: { ids?: string[]; includeDeleted?: boolean } = {}): Promise<LoadedProduct[]> {
  if (opts.ids && opts.ids.length === 0) return [];
  const params: unknown[] = [projectId];
  let where = 'p.project_id = $1';
  if (opts.ids) {
    params.push(opts.ids);
    where += ` AND p.id = ANY($2::uuid[])`;
  }
  if (!opts.includeDeleted) where += ' AND p.deleted_at IS NULL';
  const rows = (
    await q.query(
      `SELECT p.* FROM products p WHERE ${where} ORDER BY p.sheet_position, p.created_at, p.id`,
      params,
    )
  ).rows;
  if (!rows.length) return [];
  const ids = rows.map((r) => r.id);

  const [tags, images, attrs, links] = await Promise.all([
    q.query(
      `SELECT pt.product_id, t.name FROM product_tags pt JOIN tags t ON t.id = pt.tag_id
        WHERE pt.product_id = ANY($1::uuid[]) ORDER BY pt.product_id, pt.position, t.name`,
      [ids],
    ),
    q.query(
      `SELECT pi.product_id, pi.media_id, pi.role FROM product_images pi
         JOIN media_assets m ON m.id = pi.media_id AND m.deleted_at IS NULL
        WHERE pi.product_id = ANY($1::uuid[]) ORDER BY pi.product_id, pi.position, pi.created_at`,
      [ids],
    ),
    q.query(
      `SELECT pa.product_id, pa.attribute_id, a.name, pa.used_for_variations, pa.visible,
              coalesce((SELECT array_agg(t.value ORDER BY pat.position, t.position)
                          FROM product_attribute_terms pat JOIN attribute_terms t ON t.id = pat.term_id
                         WHERE pat.product_attribute_id = pa.id), '{}') AS values
         FROM product_attributes pa JOIN attributes a ON a.id = pa.attribute_id
        WHERE pa.product_id = ANY($1::uuid[]) ORDER BY pa.product_id, pa.position`,
      [ids],
    ),
    q.query(
      `SELECT product_id, linked_sku FROM product_links WHERE kind = 'grouped' AND product_id = ANY($1::uuid[]) ORDER BY product_id, position`,
      [ids],
    ),
  ]);

  const tagMap = groupBy(tags.rows, 'product_id');
  const imgMap = groupBy(images.rows, 'product_id');
  const attrMap = groupBy(attrs.rows, 'product_id');
  const linkMap = groupBy(links.rows, 'product_id');

  return rows.map((r) => {
    const imgs = imgMap.get(r.id) ?? [];
    const featured = imgs.find((i) => i.role === 'featured');
    const pa: ProductAttr[] = (attrMap.get(r.id) ?? []).map((a) => ({
      attributeId: a.attribute_id,
      name: a.name,
      values: a.values ?? [],
      variation: a.used_for_variations,
      visible: a.visible,
    }));
    const p: LoadedProduct = {
      id: r.id,
      version: r.version,
      sheetPosition: r.sheet_position,
      manualPosition: r.manual_position,
      product_type: r.product_type,
      name: r.name,
      sku: r.sku,
      short_description: r.short_description,
      description: r.description,
      brand: r.brand,
      category_id: r.category_id,
      barcode: r.barcode,
      regular_price: num(r.regular_price),
      sale_price: num(r.sale_price),
      cost_price: num(r.cost_price),
      currency: r.currency,
      tax_status: r.tax_status,
      stock_quantity: num(r.stock_quantity),
      stock_status: r.stock_status,
      manage_stock: r.manage_stock,
      allow_backorders: r.allow_backorders,
      weight: num(r.weight),
      length: num(r.length),
      width: num(r.width),
      height: num(r.height),
      shipping_class: r.shipping_class,
      image_alt: r.image_alt,
      seo_title: r.seo_title,
      seo_description: r.seo_description,
      slug: r.slug,
      status: r.status,
      visibility: r.visibility,
      published_at: r.published_at,
      download_url: r.download_url,
      tags: (tagMap.get(r.id) ?? []).map((t) => t.name),
      featured_image: featured ? featured.media_id : null,
      gallery_images: imgs.filter((i) => i.role === 'gallery').map((i) => i.media_id),
      attributes: pa,
      grouped_children: (linkMap.get(r.id) ?? []).map((l) => l.linked_sku),
      custom: r.custom_values ?? {},
      invalid: r.raw_invalid ?? {},
      createdAt: iso(r.created_at),
      updatedAt: iso(r.updated_at),
    };
    if (r.deleted_at) p.deleted = true;
    return p;
  });
}

export async function loadVariations(
  q: Q,
  projectId: string,
  opts: { ids?: string[]; productIds?: string[]; includeDeleted?: boolean } = {},
): Promise<LoadedVariation[]> {
  if ((opts.ids && !opts.ids.length) || (opts.productIds && !opts.productIds.length)) return [];
  const params: unknown[] = [projectId];
  let where = 'v.project_id = $1';
  if (opts.ids) {
    params.push(opts.ids);
    where += ` AND v.id = ANY($${params.length}::uuid[])`;
  }
  if (opts.productIds) {
    params.push(opts.productIds);
    where += ` AND v.product_id = ANY($${params.length}::uuid[])`;
  }
  if (!opts.includeDeleted) where += ' AND v.deleted_at IS NULL AND p.deleted_at IS NULL';
  const rows = (
    await q.query(
      `SELECT v.*, (v.deleted_at IS NOT NULL OR p.deleted_at IS NOT NULL) AS is_deleted
         FROM product_variations v JOIN products p ON p.id = v.product_id
        WHERE ${where} ORDER BY p.sheet_position, v.product_id, v.position, v.created_at`,
      params,
    )
  ).rows;
  if (!rows.length) return [];
  const ids = rows.map((r) => r.id);
  const av = await q.query(
    `SELECT vav.variation_id, vav.attribute_id, t.value FROM variation_attribute_values vav
       JOIN attribute_terms t ON t.id = vav.term_id WHERE vav.variation_id = ANY($1::uuid[])`,
    [ids],
  );
  const avMap = groupBy(av.rows, 'variation_id');
  return rows.map((r) => {
    const attrs: Record<string, string> = {};
    for (const a of avMap.get(r.id) ?? []) attrs[a.attribute_id] = a.value;
    const v: LoadedVariation = {
      id: r.id,
      productId: r.product_id,
      version: r.version,
      position: r.position,
      sku: r.sku,
      enabled: r.enabled,
      regular_price: num(r.regular_price),
      sale_price: num(r.sale_price),
      stock_quantity: num(r.stock_quantity),
      stock_status: r.stock_status,
      image: r.image_id,
      weight: num(r.weight),
      length: num(r.length),
      width: num(r.width),
      height: num(r.height),
      barcode: r.barcode,
      description: r.description,
      attrs,
      invalid: r.raw_invalid ?? {},
    };
    if (r.is_deleted) v.deleted = true;
    return v;
  });
}

export async function loadCategories(q: Q, projectId: string): Promise<Category[]> {
  const r = await q.query(`SELECT id, parent_id, name, slug, position FROM categories WHERE project_id = $1 ORDER BY position, name`, [projectId]);
  return r.rows.map((c) => ({ id: c.id, parentId: c.parent_id, name: c.name, slug: c.slug, position: c.position }));
}

export async function loadAttributes(q: Q, projectId: string, ids?: string[]): Promise<Attribute[]> {
  const params: unknown[] = [projectId];
  let where = 'a.project_id = $1';
  if (ids) {
    params.push(ids);
    where += ' AND a.id = ANY($2::uuid[])';
  }
  const r = await q.query(
    `SELECT a.id, a.name, a.slug, a.is_global, a.position,
            coalesce((SELECT array_agg(t.value ORDER BY t.position, t.value) FROM attribute_terms t WHERE t.attribute_id = a.id), '{}') AS terms
       FROM attributes a WHERE ${where} ORDER BY a.position, a.name`,
    params,
  );
  return r.rows.map((a) => ({ id: a.id, name: a.name, slug: a.slug, isGlobal: a.is_global, position: a.position, terms: a.terms ?? [] }));
}

export async function loadCustomFields(q: Q, projectId: string): Promise<CustomFieldDef[]> {
  const r = await q.query(`SELECT id, name, field_type, options, position FROM custom_field_definitions WHERE project_id = $1 ORDER BY position, created_at`, [
    projectId,
  ]);
  return r.rows.map((c) => ({ id: c.id, name: c.name, fieldType: c.field_type, options: c.options ?? [], position: c.position }));
}

export async function loadCollections(q: Q, projectId: string): Promise<Collection[]> {
  const r = await q.query(
    `SELECT c.id, c.name, c.description, c.position,
            coalesce((SELECT array_agg(cp.product_id ORDER BY cp.position)
                        FROM collection_products cp JOIN products p ON p.id = cp.product_id AND p.deleted_at IS NULL
                       WHERE cp.collection_id = c.id), '{}') AS product_ids
       FROM collections c WHERE c.project_id = $1 ORDER BY c.position, c.name`,
    [projectId],
  );
  return r.rows.map((c) => ({ id: c.id, name: c.name, description: c.description, position: c.position, productIds: c.product_ids ?? [] }));
}

export function mediaDto(m: any): MediaAsset {
  const ready = m.status === 'ready';
  const publicUrl = m.external_url
    ? m.external_url
    : config.storage.s3PublicBaseUrl && m.storage_key
      ? `${config.storage.s3PublicBaseUrl.replace(/\/$/, '')}/${m.storage_key}`
      : `${config.publicBaseUrl}/files/${m.public_token}/${encodeURIComponent(m.filename)}`;
  return {
    id: m.id,
    filename: m.filename,
    originalPath: m.original_path ?? '',
    mime: m.mime,
    size: Number(m.size_bytes ?? 0),
    width: m.width,
    height: m.height,
    sha256: m.sha256,
    status: m.status,
    error: m.error,
    duplicateOf: m.duplicate_of,
    externalUrl: m.external_url,
    thumbUrl: m.external_url ? m.external_url : ready && m.thumb_key ? `/api/media/${m.id}/thumb` : null,
    previewUrl: m.external_url ? m.external_url : ready && m.preview_key ? `/api/media/${m.id}/preview` : null,
    publicUrl: m.status === 'failed' ? null : publicUrl,
    createdAt: iso(m.created_at),
  };
}

export async function loadMedia(q: Q, projectId: string, ids?: string[], includeDeleted = false): Promise<(MediaAsset & { deleted?: boolean })[]> {
  const params: unknown[] = [projectId];
  let where = 'project_id = $1';
  if (ids) {
    params.push(ids);
    where += ' AND id = ANY($2::uuid[])';
  }
  if (!includeDeleted) where += ' AND deleted_at IS NULL';
  const r = await q.query(`SELECT * FROM media_assets WHERE ${where} ORDER BY created_at, filename`, params);
  return r.rows.map((m) => ({ ...mediaDto(m), ...(m.deleted_at ? { deleted: true } : {}) }));
}

export async function loadCommentIndex(q: Q, projectId: string, includeInternal: boolean): Promise<CommentIndexEntry[]> {
  const r = await q.query(
    `SELECT product_id, variation_id, field, count(*) FILTER (WHERE resolved_at IS NULL) AS open, count(*) AS total
       FROM comments WHERE project_id = $1 AND parent_id IS NULL AND (product_id IS NOT NULL OR variation_id IS NOT NULL)
        ${includeInternal ? '' : 'AND NOT is_internal'}
      GROUP BY product_id, variation_id, field`,
    [projectId],
  );
  return r.rows.map((x) => ({ productId: x.product_id, variationId: x.variation_id, field: x.field, open: Number(x.open), total: Number(x.total) }));
}

export async function currentCursor(q: Q, projectId: string): Promise<number> {
  const r = await q.query(`SELECT coalesce(max(id), 0) AS c FROM change_log WHERE project_id = $1`, [projectId]);
  return Number(r.rows[0].c);
}

export interface FullCatalog {
  products: LoadedProduct[];
  variations: LoadedVariation[];
  categories: Category[];
  attributes: Attribute[];
  customFields: CustomFieldDef[];
  collections: Collection[];
  media: MediaAsset[];
}

export async function loadCatalog(q: Q, projectId: string): Promise<FullCatalog> {
  const [products, variations, categories, attributes, customFields, collections, media] = await Promise.all([
    loadProducts(q, projectId),
    loadVariations(q, projectId),
    loadCategories(q, projectId),
    loadAttributes(q, projectId),
    loadCustomFields(q, projectId),
    loadCollections(q, projectId),
    loadMedia(q, projectId),
  ]);
  return { products, variations, categories, attributes, customFields, collections, media };
}

export function groupBy<T extends Record<string, any>>(rows: T[], key: string): Map<string, T[]> {
  const m = new Map<string, T[]>();
  for (const r of rows) {
    const k = r[key];
    const a = m.get(k);
    if (a) a.push(r);
    else m.set(k, [r]);
  }
  return m;
}

/** Category path helpers */
export function categoryPath(categories: Category[] | Map<string, Category>, id: string | null): string[] {
  const map = categories instanceof Map ? categories : new Map(categories.map((c) => [c.id, c]));
  const out: string[] = [];
  let cur = id ? map.get(id) : undefined;
  let guard = 0;
  while (cur && guard++ < 20) {
    out.unshift(cur.name);
    cur = cur.parentId ? map.get(cur.parentId) : undefined;
  }
  return out;
}
