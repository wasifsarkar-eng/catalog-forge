// Batched, transactional catalog mutations ("ops").
//
// The spreadsheet sends small ops (cell changes, row creates, deletes...). Each
// field change carries the value the client last saw (`prev`), so concurrent
// edits are detected per field (compare-and-swap) instead of per row: two
// people editing different cells of the same product never conflict.
// Every applied change is written to `revisions` (history / restore) and
// `change_log` (live sync to other users) in the same transaction.

import { z } from 'zod';
import type { Q } from '../db';
import { savepoint } from '../db';
import {
  PRODUCT_FIELD_MAP,
  VARIATION_FIELD_MAP,
  casKey,
  customFieldDef,
  emptyProduct,
  emptyVariation,
  getProductValue,
  getVariationValue,
  parseFieldInput,
  slugify,
  type ParseResult,
} from '../../shared/fields';
import { cartesian, comboKey, MAX_COMBINATIONS, parseAttributesText, variationSku } from '../../shared/attributes';
import type { CustomFieldDef, ProductAttr, ProductRow, VariationRow } from '../../shared/types';
import { loadAttributes, loadCategories, loadCollections, loadCustomFields, loadMedia, loadProducts, loadVariations } from './catalog';
import { isUuid, randomToken, uuid } from '../lib/util';
import { enqueue } from '../lib/queue';

// ---------------------------------------------------------------------------
// Schemas
// ---------------------------------------------------------------------------

const id = z.guid();
const ids = z.array(z.guid()).max(50_000);
const change = z.object({ value: z.unknown(), prev: z.string().optional() });
const changes = z.record(z.string().max(80), change);
const values = z.record(z.string().max(80), z.unknown());

export const opSchema = z.discriminatedUnion('op', [
  z.object({ op: z.literal('product.create'), id, values: values.default({}), sheetPosition: z.number().optional(), manualPosition: z.number().optional() }),
  z.object({ op: z.literal('product.update'), id, changes, force: z.boolean().optional() }),
  z.object({ op: z.literal('product.delete'), ids }),
  z.object({ op: z.literal('product.restore'), ids }),
  z.object({
    op: z.literal('product.move'),
    moves: z.array(z.object({ id, sheetPosition: z.number().optional(), manualPosition: z.number().optional() })).max(50_000),
  }),
  z.object({ op: z.literal('variation.create'), id, productId: id, values: values.default({}), position: z.number().optional() }),
  z.object({ op: z.literal('variation.update'), id, changes, force: z.boolean().optional() }),
  z.object({ op: z.literal('variation.delete'), ids }),
  z.object({ op: z.literal('variation.restore'), ids }),
  z.object({ op: z.literal('variation.generate'), productId: id, removeObsolete: z.boolean().optional() }),
  z.object({ op: z.literal('category.upsert'), id, name: z.string().trim().min(1).max(200).optional(), parentId: id.nullable().optional(), position: z.number().optional() }),
  z.object({ op: z.literal('category.delete'), id }),
  z.object({
    op: z.literal('attribute.upsert'),
    id,
    name: z.string().trim().min(1).max(120).optional(),
    isGlobal: z.boolean().optional(),
    position: z.number().optional(),
    terms: z.array(z.string().max(300)).max(10_000).optional(),
  }),
  z.object({ op: z.literal('attribute.renameTerm'), id, from: z.string(), to: z.string().trim().min(1).max(300) }),
  z.object({ op: z.literal('attribute.removeTerm'), id, value: z.string() }),
  z.object({ op: z.literal('attribute.delete'), id }),
  z.object({ op: z.literal('media.addExternal'), id, url: z.string().max(2000).regex(/^https?:\/\/\S+$/i), filename: z.string().max(300).optional() }),
  z.object({ op: z.literal('media.delete'), ids }),
  z.object({ op: z.literal('collection.upsert'), id, name: z.string().trim().min(1).max(200).optional(), description: z.string().max(5000).optional(), position: z.number().optional() }),
  z.object({ op: z.literal('collection.delete'), id }),
  z.object({ op: z.literal('collection.setProducts'), id, productIds: ids, mode: z.enum(['add', 'remove', 'replace']) }),
  z.object({
    op: z.literal('customField.upsert'),
    id,
    name: z.string().trim().min(1).max(120).optional(),
    fieldType: z.enum(['text', 'longtext', 'number', 'integer', 'boolean', 'enum', 'date', 'url']).optional(),
    options: z.array(z.string().max(200)).max(500).optional(),
    position: z.number().optional(),
  }),
  z.object({ op: z.literal('customField.delete'), id }),
]);

export type Op = z.infer<typeof opSchema>;
export const opsBodySchema = z.object({ clientId: z.string().max(80).optional(), ops: z.array(opSchema).max(5000) });

export interface OpResult {
  ok: boolean;
  error?: string;
  conflicts?: { field: string; serverKey: string }[];
  data?: unknown;
}

// ---------------------------------------------------------------------------
// Column metadata
// ---------------------------------------------------------------------------

const PRODUCT_COLS: Record<string, string> = {
  product_type: 'text', name: 'text', sku: 'text', short_description: 'text', description: 'text', brand: 'text',
  category_id: 'uuid', barcode: 'text', regular_price: 'numeric', sale_price: 'numeric', cost_price: 'numeric',
  currency: 'text', tax_status: 'text', stock_quantity: 'integer', stock_status: 'text', manage_stock: 'boolean',
  allow_backorders: 'text', weight: 'numeric', length: 'numeric', width: 'numeric', height: 'numeric',
  shipping_class: 'text', image_alt: 'text', seo_title: 'text', seo_description: 'text', slug: 'text', status: 'text',
  visibility: 'text', published_at: 'text', download_url: 'text', custom_values: 'jsonb', raw_invalid: 'jsonb',
};
const VARIATION_COLS: Record<string, string> = {
  sku: 'text', enabled: 'boolean', regular_price: 'numeric', sale_price: 'numeric', stock_quantity: 'integer',
  stock_status: 'text', image_id: 'uuid', weight: 'numeric', length: 'numeric', width: 'numeric', height: 'numeric',
  barcode: 'text', description: 'text', raw_invalid: 'jsonb',
};

const PRODUCT_RELATION_FIELDS = new Set(['tags', 'featured_image', 'gallery_images', 'attributes', 'grouped_children']);

function productDbRow(p: ProductRow): Record<string, unknown> {
  const r: Record<string, unknown> = { id: p.id };
  for (const [c, t] of Object.entries(PRODUCT_COLS)) {
    if (c === 'custom_values') r[c] = p.custom ?? {};
    else if (c === 'raw_invalid') r[c] = p.invalid ?? {};
    else {
      const v = (p as any)[c];
      r[c] = t === 'text' ? (v ?? '') : v ?? null;
    }
  }
  return r;
}

function variationDbRow(v: VariationRow): Record<string, unknown> {
  const r: Record<string, unknown> = { id: v.id };
  for (const [c, t] of Object.entries(VARIATION_COLS)) {
    if (c === 'raw_invalid') r[c] = v.invalid ?? {};
    else if (c === 'image_id') r[c] = v.image ?? null;
    else {
      const val = (v as any)[c];
      r[c] = t === 'text' ? (val ?? '') : c === 'enabled' ? val !== false : val ?? null;
    }
  }
  return r;
}

const recordsetDef = (cols: Record<string, string>) =>
  Object.entries(cols)
    .map(([c, t]) => `${c} ${t}`)
    .join(', ');

// ---------------------------------------------------------------------------
// Context
// ---------------------------------------------------------------------------

export interface OpsContext {
  q: Q;
  projectId: string;
  userId: string | null;
  clientId: string | null;
  batchId: string;
}

type EntityKind = 'product' | 'variation' | 'category' | 'attribute' | 'media' | 'collection' | 'customField';

export class Affected {
  sets: Record<EntityKind, Set<string>> = {
    product: new Set(), variation: new Set(), category: new Set(), attribute: new Set(), media: new Set(), collection: new Set(), customField: new Set(),
  };
  deleted: Record<EntityKind, Set<string>> = {
    product: new Set(), variation: new Set(), category: new Set(), attribute: new Set(), media: new Set(), collection: new Set(), customField: new Set(),
  };
  revisions: { t: string; e: string; f: string; o: unknown; n: unknown }[] = [];
  touch(kind: EntityKind, id: string) {
    this.sets[kind].add(id);
  }
  remove(kind: EntityKind, id: string) {
    this.deleted[kind].add(id);
    this.sets[kind].delete(id);
  }
  any() {
    return Object.values(this.sets).some((s) => s.size) || Object.values(this.deleted).some((s) => s.size);
  }
}

/** Lazily loaded lookup tables for resolving references inside one batch. */
class Resolver {
  private mediaById?: Map<string, { id: string; filename: string; external_url: string | null }>;
  private mediaByName?: Map<string, string>;
  private mediaByUrl?: Map<string, string>;
  private attrsById?: Map<string, { id: string; name: string }>;
  private attrsByName?: Map<string, string>;
  private categoryIds?: Set<string>;
  private cfs?: Map<string, CustomFieldDef>;

  constructor(private ctx: OpsContext, private aff: Affected) {}

  private async media() {
    if (!this.mediaById) {
      const r = await this.ctx.q.query(`SELECT id, filename, external_url, duplicate_of FROM media_assets WHERE project_id = $1 AND deleted_at IS NULL ORDER BY created_at`, [
        this.ctx.projectId,
      ]);
      this.mediaById = new Map();
      this.mediaByName = new Map();
      this.mediaByUrl = new Map();
      for (const m of r.rows) {
        this.mediaById.set(m.id, m);
        const lower = m.filename.toLowerCase();
        if (!this.mediaByName.has(lower)) this.mediaByName.set(lower, m.id);
        const base = lower.replace(/\.[a-z0-9]+$/, '');
        if (!this.mediaByName.has(base)) this.mediaByName.set(base, m.id);
        if (m.external_url) this.mediaByUrl.set(m.external_url, m.id);
      }
    }
    return { byId: this.mediaById, byName: this.mediaByName!, byUrl: this.mediaByUrl! };
  }

  invalidateMedia() {
    this.mediaById = undefined;
  }

  async mediaExists(mid: string) {
    return (await this.media()).byId.has(mid);
  }

  /** Resolve a media id, filename or URL. URLs create external media records. */
  async mediaRef(ref: string): Promise<string | null> {
    const s = ref.trim();
    if (!s) return null;
    const m = await this.media();
    if (isUuid(s) && m.byId.has(s)) return s;
    if (/^https?:\/\/\S+$/i.test(s)) {
      const existing = m.byUrl.get(s);
      if (existing) return existing;
      const mid = uuid();
      const filename = decodeURIComponent(s.split('?')[0].split('/').pop() || 'image').slice(0, 250) || 'image';
      await this.ctx.q.query(
        `INSERT INTO media_assets (id, project_id, filename, external_url, status, source, public_token, uploaded_by)
         VALUES ($1, $2, $3, $4, 'ready', 'url', $5, $6)`,
        [mid, this.ctx.projectId, filename, s, randomToken(18), this.ctx.userId],
      );
      m.byId.set(mid, { id: mid, filename, external_url: s });
      m.byUrl.set(s, mid);
      this.aff.touch('media', mid);
      return mid;
    }
    return m.byName.get(s.toLowerCase()) ?? null;
  }

  private async attrs() {
    if (!this.attrsById) {
      const r = await this.ctx.q.query(`SELECT id, name FROM attributes WHERE project_id = $1`, [this.ctx.projectId]);
      this.attrsById = new Map(r.rows.map((a) => [a.id, a]));
      this.attrsByName = new Map(r.rows.map((a) => [a.name.toLowerCase(), a.id]));
    }
    return { byId: this.attrsById, byName: this.attrsByName! };
  }

  invalidateAttributes() {
    this.attrsById = undefined;
  }

  async attributeExists(aid: string) {
    return (await this.attrs()).byId.has(aid);
  }

  async attributeName(aid: string) {
    return (await this.attrs()).byId.get(aid)?.name ?? '';
  }

  async attributeIdByName(name: string, create = true): Promise<string | null> {
    const a = await this.attrs();
    const existing = a.byName.get(name.trim().toLowerCase());
    if (existing) return existing;
    if (!create) return null;
    const aid = uuid();
    await this.ctx.q.query(
      `INSERT INTO attributes (id, project_id, name, slug, position) VALUES ($1, $2, $3, $4, (SELECT coalesce(max(position), 0) + 1 FROM attributes WHERE project_id = $2))`,
      [aid, this.ctx.projectId, name.trim(), slugify(name)],
    );
    a.byId.set(aid, { id: aid, name: name.trim() });
    a.byName.set(name.trim().toLowerCase(), aid);
    this.aff.touch('attribute', aid);
    return aid;
  }

  private catRows?: { id: string; parent_id: string | null; name: string }[];

  /** Find or create a category path like ["Tops", "T-Shirts"]; returns the leaf id. */
  async categoryPath(parts: string[]): Promise<string | null> {
    if (!this.catRows) this.catRows = (await this.ctx.q.query(`SELECT id, parent_id, name FROM categories WHERE project_id = $1`, [this.ctx.projectId])).rows;
    let parent: string | null = null;
    for (const raw of parts) {
      const name = raw.trim().slice(0, 200);
      if (!name) continue;
      let found = this.catRows.find((c) => c.parent_id === parent && c.name.toLowerCase() === name.toLowerCase());
      if (!found) {
        const id = uuid();
        await this.ctx.q.query(
          `INSERT INTO categories (id, project_id, parent_id, name, slug, position) VALUES ($1, $2, $3, $4, $5, (SELECT coalesce(max(position), 0) + 1 FROM categories WHERE project_id = $2))`,
          [id, this.ctx.projectId, parent, name, slugify(name)],
        );
        found = { id, parent_id: parent, name };
        this.catRows.push(found);
        this.aff.touch('category', id);
        this.categoryIds?.add(id);
      }
      parent = found.id;
    }
    return parent;
  }

  async categoryName(id: string | null): Promise<string[]> {
    if (!this.catRows) this.catRows = (await this.ctx.q.query(`SELECT id, parent_id, name FROM categories WHERE project_id = $1`, [this.ctx.projectId])).rows;
    const out: string[] = [];
    let cur = id ? this.catRows.find((c) => c.id === id) : undefined;
    let guard = 0;
    while (cur && guard++ < 20) {
      out.unshift(cur.name);
      cur = cur.parent_id ? this.catRows.find((c) => c.id === cur!.parent_id) : undefined;
    }
    return out;
  }

  async categoryExists(cid: string) {
    if (!this.categoryIds) {
      const r = await this.ctx.q.query(`SELECT id FROM categories WHERE project_id = $1`, [this.ctx.projectId]);
      this.categoryIds = new Set(r.rows.map((c) => c.id));
    }
    return this.categoryIds.has(cid);
  }

  invalidateCategories() {
    this.categoryIds = undefined;
  }

  async customField(cid: string) {
    if (!this.cfs) this.cfs = new Map((await loadCustomFields(this.ctx.q, this.ctx.projectId)).map((c) => [c.id, c]));
    return this.cfs.get(cid);
  }

  invalidateCustomFields() {
    this.cfs = undefined;
  }
}

// ---------------------------------------------------------------------------
// Field parsing (server side — never trusts the client's parsing)
// ---------------------------------------------------------------------------

async function parseProductField(res: Resolver, row: ProductRow, field: string, value: unknown): Promise<ParseResult> {
  if (field === 'category_id') {
    if (value === null || value === '' || value === undefined) return { value: null };
    if (typeof value === 'string' && (await res.categoryExists(value))) return { value };
    throw new Error('Unknown category');
  }
  if (field.startsWith('cf:')) {
    const cf = await res.customField(field.slice(3));
    if (!cf) throw new Error(`Unknown custom field ${field}`);
    return parseFieldInput(customFieldDef(cf), value);
  }
  const def = PRODUCT_FIELD_MAP.get(field);
  if (!def || def.type === 'category' || def.type === 'subcategory') throw new Error(`Unknown or read-only field "${field}"`);
  switch (def.type) {
    case 'image': {
      if (value === null || value === undefined || value === '') return { value: null };
      const text = String(value);
      const mid = await res.mediaRef(text);
      return mid ? { value: mid } : { value: null, invalid: text.trim() };
    }
    case 'images': {
      const list = parseFieldInput(def, value).value as string[];
      const out: string[] = [];
      const bad: string[] = [];
      for (const ref of list) {
        const mid = await res.mediaRef(ref);
        if (mid) {
          if (!out.includes(mid)) out.push(mid);
        } else bad.push(ref);
      }
      return bad.length ? { value: out, invalid: bad.join(', ') } : { value: out };
    }
    case 'attributes':
      return parseAttributesValue(res, row, value);
    default:
      return parseFieldInput(def, value);
  }
}

async function parseAttributesValue(res: Resolver, row: ProductRow, value: unknown): Promise<ParseResult> {
  let list: { attributeId?: string; name?: string; values?: unknown; variation?: boolean; visible?: boolean }[];
  if (value === null || value === undefined || value === '') return { value: [] };
  if (typeof value === 'string') {
    const parsed = parseAttributesText(value);
    if (parsed.error) return { value: row.attributes, invalid: value };
    list = parsed.attrs;
  } else if (Array.isArray(value)) list = value as any[];
  else throw new Error('attributes must be a list or text');
  const out: ProductAttr[] = [];
  const seen = new Set<string>();
  for (const item of list) {
    let aid = item.attributeId && (await res.attributeExists(item.attributeId)) ? item.attributeId : null;
    if (!aid) {
      if (!item.name || !String(item.name).trim()) continue;
      aid = await res.attributeIdByName(String(item.name));
    }
    if (!aid || seen.has(aid)) continue;
    seen.add(aid);
    const vals: string[] = [];
    const vseen = new Set<string>();
    for (const v of Array.isArray(item.values) ? item.values : []) {
      const t = String(v).trim();
      if (!t || vseen.has(t.toLowerCase())) continue;
      vseen.add(t.toLowerCase());
      vals.push(t.slice(0, 300));
    }
    const existing = row.attributes.find((a) => a.attributeId === aid);
    out.push({
      attributeId: aid,
      name: await res.attributeName(aid),
      values: vals,
      variation: item.variation ?? existing?.variation ?? row.product_type === 'variable',
      visible: item.visible ?? existing?.visible ?? true,
    });
  }
  return { value: out };
}

async function parseVariationField(res: Resolver, field: string, value: unknown): Promise<ParseResult> {
  if (field.startsWith('attr:')) {
    const aid = field.slice(5);
    if (!(await res.attributeExists(aid))) throw new Error('Unknown attribute');
    return { value: value === null || value === undefined ? '' : String(value).trim().slice(0, 300) };
  }
  const def = VARIATION_FIELD_MAP.get(field);
  if (!def || def.readOnly) throw new Error(`Unknown or read-only field "${field}"`);
  if (def.type === 'image') {
    if (value === null || value === undefined || value === '') return { value: null };
    const text = String(value);
    const mid = await res.mediaRef(text);
    return mid ? { value: mid } : { value: null, invalid: text.trim() };
  }
  if (field === 'enabled') {
    const r = parseFieldInput(def, value);
    return r.invalid ? r : { value: r.value !== false };
  }
  return parseFieldInput(def, value);
}

/**
 * Text category input ("Tops", "Tops > T-Shirts", separate Category/Subcategory
 * columns) is converted to a category_id change, creating categories as needed.
 */
async function normalizeCategoryInput(res: Resolver, row: ProductRow, entries: [string, unknown][]): Promise<[string, unknown][]> {
  const cat = entries.find(([k]) => k === 'category');
  const sub = entries.find(([k]) => k === 'subcategory');
  if (!cat && !sub) return entries;
  const rest = entries.filter(([k]) => k !== 'category' && k !== 'subcategory');
  const split = (v: unknown) => String(v ?? '').split(/\s*(?:>|\/|›)\s*/).map((s) => s.trim()).filter(Boolean);
  const current = await res.categoryName(row.category_id);
  let parts: string[];
  if (cat) {
    parts = split(cat[1]);
    if (parts.length === 1 && !sub && current[0]?.toLowerCase() === parts[0].toLowerCase()) return rest; // unchanged top level
  } else parts = current.slice(0, 1);
  if (sub) {
    const s = split(sub[1]);
    parts = s.length ? [...(parts.length ? parts.slice(0, 1) : ['Uncategorized']), ...s] : parts.slice(0, 1);
  }
  const id = parts.length ? await res.categoryPath(parts) : null;
  return [...rest, ['category_id', id]];
}

function setProductField(row: ProductRow, field: string, r: ParseResult) {
  if (field.startsWith('cf:')) {
    const k = field.slice(3);
    if (r.value === null || r.value === undefined || r.value === '') delete row.custom[k];
    else row.custom[k] = r.value;
  } else (row as any)[field] = r.value;
  if (r.invalid) row.invalid[field] = r.invalid;
  else delete row.invalid[field];
}

function setVariationField(row: VariationRow, field: string, r: ParseResult) {
  if (field.startsWith('attr:')) {
    const k = field.slice(5);
    if (!r.value) delete row.attrs[k];
    else row.attrs[k] = String(r.value);
  } else (row as any)[field] = r.value;
  if (r.invalid) row.invalid[field] = r.invalid;
  else delete row.invalid[field];
}

// ---------------------------------------------------------------------------
// Relation writers (bulk)
// ---------------------------------------------------------------------------

async function writeTags(ctx: OpsContext, entries: { productId: string; names: string[] }[]) {
  if (!entries.length) return;
  const allNames = [...new Set(entries.flatMap((e) => e.names.map((n) => n.trim()).filter(Boolean)))];
  if (allNames.length)
    await ctx.q.query(`INSERT INTO tags (project_id, name) SELECT $1, n FROM unnest($2::text[]) n ON CONFLICT (project_id, lower(name)) DO NOTHING`, [
      ctx.projectId,
      allNames,
    ]);
  const tagRows = allNames.length
    ? (await ctx.q.query(`SELECT id, lower(name) AS lname FROM tags WHERE project_id = $1 AND lower(name) = ANY($2::text[])`, [ctx.projectId, allNames.map((n) => n.toLowerCase())])).rows
    : [];
  const tagId = new Map(tagRows.map((t) => [t.lname, t.id]));
  await ctx.q.query(`DELETE FROM product_tags WHERE product_id = ANY($1::uuid[])`, [entries.map((e) => e.productId)]);
  const pids: string[] = [];
  const tids: string[] = [];
  const pos: number[] = [];
  for (const e of entries) {
    const seen = new Set<string>();
    e.names.forEach((n, i) => {
      const t = tagId.get(n.trim().toLowerCase());
      if (!t || seen.has(t)) return;
      seen.add(t);
      pids.push(e.productId);
      tids.push(t);
      pos.push(i);
    });
  }
  if (pids.length)
    await ctx.q.query(`INSERT INTO product_tags (product_id, tag_id, position) SELECT * FROM unnest($1::uuid[], $2::uuid[], $3::int[])`, [pids, tids, pos]);
}

async function writeImages(ctx: OpsContext, entries: { productId: string; featured: string | null; gallery: string[] }[]) {
  if (!entries.length) return;
  await ctx.q.query(`DELETE FROM product_images WHERE product_id = ANY($1::uuid[])`, [entries.map((e) => e.productId)]);
  const pids: string[] = [];
  const mids: string[] = [];
  const roles: string[] = [];
  const pos: number[] = [];
  for (const e of entries) {
    const used = new Set<string>();
    if (e.featured) {
      pids.push(e.productId);
      mids.push(e.featured);
      roles.push('featured');
      pos.push(0);
      used.add(e.featured);
    }
    e.gallery.forEach((m, i) => {
      if (used.has(m)) return;
      used.add(m);
      pids.push(e.productId);
      mids.push(m);
      roles.push('gallery');
      pos.push(i + 1);
    });
  }
  if (pids.length)
    await ctx.q.query(
      `INSERT INTO product_images (product_id, media_id, role, position) SELECT * FROM unnest($1::uuid[], $2::uuid[], $3::text[], $4::int[])`,
      [pids, mids, roles, pos],
    );
}

async function ensureTerms(ctx: OpsContext, pairs: { attributeId: string; value: string }[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  if (!pairs.length) return out;
  const uniq = new Map<string, { attributeId: string; value: string }>();
  for (const p of pairs) uniq.set(`${p.attributeId}|${p.value.toLowerCase()}`, p);
  const list = [...uniq.values()];
  await ctx.q.query(
    `INSERT INTO attribute_terms (attribute_id, value, position)
     SELECT x.a, x.v, (SELECT coalesce(max(position), 0) FROM attribute_terms t WHERE t.attribute_id = x.a) + x.ord
       FROM unnest($1::uuid[], $2::text[]) WITH ORDINALITY AS x(a, v, ord)
     ON CONFLICT (attribute_id, lower(value)) DO NOTHING`,
    [list.map((p) => p.attributeId), list.map((p) => p.value)],
  );
  const r = await ctx.q.query(
    `SELECT t.id, t.attribute_id, lower(t.value) AS lv FROM attribute_terms t
       JOIN unnest($1::uuid[], $2::text[]) AS x(a, v) ON t.attribute_id = x.a AND lower(t.value) = lower(x.v)`,
    [list.map((p) => p.attributeId), list.map((p) => p.value)],
  );
  for (const t of r.rows) out.set(`${t.attribute_id}|${t.lv}`, t.id);
  return out;
}

async function writeAttributes(ctx: OpsContext, entries: { productId: string; attrs: ProductAttr[] }[]) {
  if (!entries.length) return;
  const terms = await ensureTerms(
    ctx,
    entries.flatMap((e) => e.attrs.flatMap((a) => a.values.map((v) => ({ attributeId: a.attributeId, value: v })))),
  );
  await ctx.q.query(`DELETE FROM product_attributes WHERE product_id = ANY($1::uuid[])`, [entries.map((e) => e.productId)]);
  const paIds: string[] = [], pids: string[] = [], aids: string[] = [], vars: boolean[] = [], vis: boolean[] = [], pos: number[] = [];
  const tPa: string[] = [], tTerm: string[] = [], tPos: number[] = [];
  for (const e of entries) {
    e.attrs.forEach((a, i) => {
      const paId = uuid();
      paIds.push(paId);
      pids.push(e.productId);
      aids.push(a.attributeId);
      vars.push(!!a.variation);
      vis.push(a.visible !== false);
      pos.push(i);
      const seen = new Set<string>();
      a.values.forEach((v, j) => {
        const tid = terms.get(`${a.attributeId}|${v.toLowerCase()}`);
        if (!tid || seen.has(tid)) return;
        seen.add(tid);
        tPa.push(paId);
        tTerm.push(tid);
        tPos.push(j);
      });
    });
  }
  if (paIds.length)
    await ctx.q.query(
      `INSERT INTO product_attributes (id, product_id, attribute_id, used_for_variations, visible, position)
       SELECT * FROM unnest($1::uuid[], $2::uuid[], $3::uuid[], $4::boolean[], $5::boolean[], $6::int[])`,
      [paIds, pids, aids, vars, vis, pos],
    );
  if (tPa.length)
    await ctx.q.query(
      `INSERT INTO product_attribute_terms (product_attribute_id, term_id, position) SELECT * FROM unnest($1::uuid[], $2::uuid[], $3::int[])`,
      [tPa, tTerm, tPos],
    );
}

async function writeLinks(ctx: OpsContext, entries: { productId: string; skus: string[] }[]) {
  if (!entries.length) return;
  await ctx.q.query(`DELETE FROM product_links WHERE kind = 'grouped' AND product_id = ANY($1::uuid[])`, [entries.map((e) => e.productId)]);
  const pids: string[] = [], skus: string[] = [], pos: number[] = [];
  for (const e of entries) {
    const seen = new Set<string>();
    e.skus.forEach((s, i) => {
      const t = s.trim();
      if (!t || seen.has(t.toLowerCase())) return;
      seen.add(t.toLowerCase());
      pids.push(e.productId);
      skus.push(t);
      pos.push(i);
    });
  }
  if (pids.length)
    await ctx.q.query(
      `INSERT INTO product_links (product_id, linked_sku, kind, position) SELECT p, s, 'grouped', o FROM unnest($1::uuid[], $2::text[], $3::int[]) AS x(p, s, o)`,
      [pids, skus, pos],
    );
}

async function writeVariationAttrs(ctx: OpsContext, entries: { variationId: string; attrs: Record<string, string>; replace: boolean; touched?: string[] }[]) {
  if (!entries.length) return;
  const terms = await ensureTerms(
    ctx,
    entries.flatMap((e) => Object.entries(e.attrs).filter(([, v]) => v).map(([attributeId, value]) => ({ attributeId, value }))),
  );
  for (const e of entries) {
    const keys = e.replace ? null : e.touched ?? Object.keys(e.attrs);
    if (keys === null) await ctx.q.query(`DELETE FROM variation_attribute_values WHERE variation_id = $1`, [e.variationId]);
    else if (keys.length)
      await ctx.q.query(`DELETE FROM variation_attribute_values WHERE variation_id = $1 AND attribute_id = ANY($2::uuid[])`, [e.variationId, keys]);
  }
  const vids: string[] = [], aids: string[] = [], tids: string[] = [];
  for (const e of entries) {
    const keys = e.replace ? Object.keys(e.attrs) : e.touched ?? Object.keys(e.attrs);
    for (const k of keys) {
      const v = e.attrs[k];
      if (!v) continue;
      const tid = terms.get(`${k}|${v.toLowerCase()}`);
      if (!tid) continue;
      vids.push(e.variationId);
      aids.push(k);
      tids.push(tid);
    }
  }
  if (vids.length)
    await ctx.q.query(
      `INSERT INTO variation_attribute_values (variation_id, attribute_id, term_id) SELECT * FROM unnest($1::uuid[], $2::uuid[], $3::uuid[])
       ON CONFLICT (variation_id, attribute_id) DO UPDATE SET term_id = excluded.term_id`,
      [vids, aids, tids],
    );
}

// ---------------------------------------------------------------------------
// Product operations
// ---------------------------------------------------------------------------

type Indexed<T> = T & { __i: number };

async function productCreates(ctx: OpsContext, res: Resolver, aff: Affected, ops: Indexed<Extract<Op, { op: 'product.create' }>>[], results: OpResult[]) {
  if (!ops.length) return;
  const rows: ProductRow[] = [];
  const idx: number[] = [];
  const maxPos = (await ctx.q.query(`SELECT coalesce(max(sheet_position), 0) AS m, coalesce(max(manual_position), 0) AS mm FROM products WHERE project_id = $1`, [ctx.projectId]))
    .rows[0];
  let nextPos = Number(maxPos.m) + 1;
  let nextManual = Number(maxPos.mm) + 1;
  for (const op of ops) {
    const row = emptyProduct(op.id, {
      sheetPosition: op.sheetPosition ?? nextPos++,
      manualPosition: op.manualPosition ?? op.sheetPosition ?? nextManual++,
    });
    try {
      // product_type first so attribute parsing knows whether it is variable
      let entries = Object.entries(op.values).sort(([a], [b]) => (a === 'product_type' ? -1 : b === 'product_type' ? 1 : 0));
      entries = await normalizeCategoryInput(res, row, entries);
      for (const [field, value] of entries) {
        const r = await parseProductField(res, row, field, value);
        setProductField(row, field, r);
      }
      if (row.featured_image) row.gallery_images = row.gallery_images.filter((m) => m !== row.featured_image);
      rows.push(row);
      idx.push(op.__i);
    } catch (e: any) {
      results[op.__i] = { ok: false, error: e.message };
    }
  }
  if (!rows.length) return;
  const colDefs = recordsetDef(PRODUCT_COLS);
  const cols = Object.keys(PRODUCT_COLS);
  const payload = rows.map((r) => ({ ...productDbRow(r), sheet_position: r.sheetPosition, manual_position: r.manualPosition }));
  const inserted = await ctx.q.query<{ id: string }>(
    `INSERT INTO products (id, project_id, sheet_position, manual_position, created_by, updated_by, ${cols.join(', ')})
     SELECT d.id, $2, d.sheet_position, d.manual_position, $3, $3, ${cols.map((c) => `d.${c}`).join(', ')}
       FROM jsonb_to_recordset($1::jsonb) AS d(id uuid, sheet_position float8, manual_position float8, ${colDefs})
     ON CONFLICT (id) DO NOTHING RETURNING id`,
    [JSON.stringify(payload), ctx.projectId, ctx.userId],
  );
  const insertedIds = new Set(inserted.rows.map((r) => r.id));
  const notInserted = rows.filter((r) => !insertedIds.has(r.id)).map((r) => r.id);
  const replayOk = new Set<string>();
  if (notInserted.length) {
    const ex = await ctx.q.query(`SELECT id FROM products WHERE id = ANY($1::uuid[]) AND project_id = $2`, [notInserted, ctx.projectId]);
    for (const r of ex.rows) replayOk.add(r.id);
  }
  const created = rows.filter((r) => insertedIds.has(r.id));
  rows.forEach((r, i) => {
    if (insertedIds.has(r.id) || replayOk.has(r.id)) results[idx[i]] = { ok: true };
    else results[idx[i]] = { ok: false, error: 'ID already in use' };
  });
  await writeTags(ctx, created.filter((r) => r.tags.length).map((r) => ({ productId: r.id, names: r.tags })));
  await writeImages(ctx, created.filter((r) => r.featured_image || r.gallery_images.length).map((r) => ({ productId: r.id, featured: r.featured_image, gallery: r.gallery_images })));
  await writeAttributes(ctx, created.filter((r) => r.attributes.length).map((r) => ({ productId: r.id, attrs: r.attributes })));
  await writeLinks(ctx, created.filter((r) => r.grouped_children.length).map((r) => ({ productId: r.id, skus: r.grouped_children })));
  for (const r of created) {
    aff.touch('product', r.id);
    for (const a of r.attributes) aff.touch('attribute', a.attributeId);
    aff.revisions.push({ t: 'product', e: r.id, f: '_created', o: null, n: { v: r.name || r.sku || null } });
  }
}

export async function productUpdates(
  ctx: OpsContext,
  res: Resolver,
  aff: Affected,
  ops: Indexed<Extract<Op, { op: 'product.update' }>>[],
  results: OpResult[],
) {
  if (!ops.length) return;
  const ids = [...new Set(ops.map((o) => o.id))];
  const current = new Map((await loadProducts(ctx.q, ctx.projectId, { ids })).map((p) => [p.id, p]));
  const changed = new Set<string>();
  const rel = { tags: new Set<string>(), images: new Set<string>(), attributes: new Set<string>(), links: new Set<string>() };
  for (const op of ops) {
    const row = current.get(op.id);
    if (!row) {
      results[op.__i] = { ok: false, error: 'Product not found (it may have been deleted)' };
      continue;
    }
    const conflicts: { field: string; serverKey: string }[] = [];
    const errors: string[] = [];
    let entries = Object.entries(op.changes).sort(([a], [b]) => (a === 'product_type' ? -1 : b === 'product_type' ? 1 : 0));
    if (op.changes.category || op.changes.subcategory) {
      const norm = await normalizeCategoryInput(res, row, entries.map(([k, c]) => [k, c.value] as [string, unknown]));
      entries = norm.map(([k, v]) => [k, k === 'category_id' ? { value: v } : op.changes[k]] as [string, { value: unknown; prev?: string }]);
    }
    for (const [field, ch] of entries) {
      let parsed: ParseResult;
      try {
        parsed = await parseProductField(res, row, field, ch.value);
      } catch (e: any) {
        errors.push(e.message);
        continue;
      }
      const oldVal = getProductValue(row, field);
      const curKey = casKey(field, oldVal, row.invalid[field]);
      const nextKey = casKey(field, parsed.value, parsed.invalid);
      if (curKey === nextKey) continue;
      if (!op.force && ch.prev !== undefined && ch.prev !== curKey) {
        conflicts.push({ field, serverKey: curKey });
        continue;
      }
      aff.revisions.push({
        t: 'product',
        e: row.id,
        f: field,
        o: { v: structuredClone(oldVal ?? null), ...(row.invalid[field] ? { i: row.invalid[field] } : {}) },
        n: { v: parsed.value ?? null, ...(parsed.invalid ? { i: parsed.invalid } : {}) },
      });
      setProductField(row, field, parsed);
      changed.add(row.id);
      if (field === 'tags') rel.tags.add(row.id);
      else if (field === 'featured_image' || field === 'gallery_images') rel.images.add(row.id);
      else if (field === 'attributes') rel.attributes.add(row.id);
      else if (field === 'grouped_children') rel.links.add(row.id);
    }
    results[op.__i] = errors.length
      ? { ok: false, error: errors.join('; '), conflicts: conflicts.length ? conflicts : undefined }
      : conflicts.length
        ? { ok: false, conflicts }
        : { ok: true };
  }
  if (!changed.size) return;
  for (const pid of rel.images) {
    const r = current.get(pid)!;
    if (r.featured_image) r.gallery_images = r.gallery_images.filter((m) => m !== r.featured_image);
  }
  const rows = [...changed].map((pid) => current.get(pid)!);
  const cols = Object.keys(PRODUCT_COLS);
  await ctx.q.query(
    `UPDATE products p SET ${cols.map((c) => `${c} = d.${c}`).join(', ')}, version = p.version + 1, updated_at = now(), updated_by = $3
       FROM jsonb_to_recordset($1::jsonb) AS d(id uuid, ${recordsetDef(PRODUCT_COLS)})
      WHERE p.id = d.id AND p.project_id = $2`,
    [JSON.stringify(rows.map(productDbRow)), ctx.projectId, ctx.userId],
  );
  await writeTags(ctx, [...rel.tags].map((pid) => ({ productId: pid, names: current.get(pid)!.tags })));
  await writeImages(ctx, [...rel.images].map((pid) => ({ productId: pid, featured: current.get(pid)!.featured_image, gallery: current.get(pid)!.gallery_images })));
  await writeAttributes(ctx, [...rel.attributes].map((pid) => ({ productId: pid, attrs: current.get(pid)!.attributes })));
  await writeLinks(ctx, [...rel.links].map((pid) => ({ productId: pid, skus: current.get(pid)!.grouped_children })));
  for (const pid of changed) aff.touch('product', pid);
  // attribute value lists may have grown
  for (const pid of rel.attributes) for (const a of current.get(pid)!.attributes) aff.touch('attribute', a.attributeId);
}

async function setDeleted(ctx: OpsContext, aff: Affected, table: 'products' | 'product_variations', idsIn: string[], deleted: boolean) {
  if (!idsIn.length) return 0;
  const kind = table === 'products' ? 'product' : 'variation';
  const r = await ctx.q.query<{ id: string }>(
    `UPDATE ${table} SET deleted_at = ${deleted ? 'now()' : 'NULL'}, version = version + 1, updated_at = now()
      WHERE project_id = $1 AND id = ANY($2::uuid[]) AND deleted_at IS ${deleted ? 'NULL' : 'NOT NULL'} RETURNING id`,
    [ctx.projectId, idsIn],
  );
  for (const row of r.rows) {
    if (deleted) aff.remove(kind, row.id);
    else aff.touch(kind, row.id);
    aff.revisions.push({ t: kind, e: row.id, f: deleted ? '_deleted' : '_restored', o: null, n: null });
  }
  if (table === 'products') {
    // variations follow their parent in the change feed
    const v = await ctx.q.query(`SELECT id FROM product_variations WHERE product_id = ANY($1::uuid[]) AND deleted_at IS NULL`, [r.rows.map((x) => x.id)]);
    for (const row of v.rows) deleted ? aff.remove('variation', row.id) : aff.touch('variation', row.id);
  }
  return r.rows.length;
}

async function productMoves(ctx: OpsContext, aff: Affected, moves: { id: string; sheetPosition?: number; manualPosition?: number }[]) {
  if (!moves.length) return;
  const r = await ctx.q.query<{ id: string }>(
    `UPDATE products p SET sheet_position = coalesce(d.sp, p.sheet_position), manual_position = coalesce(d.mp, p.manual_position), updated_at = now()
       FROM jsonb_to_recordset($1::jsonb) AS d(id uuid, sp float8, mp float8)
      WHERE p.id = d.id AND p.project_id = $2 RETURNING p.id`,
    [JSON.stringify(moves.map((m) => ({ id: m.id, sp: m.sheetPosition ?? null, mp: m.manualPosition ?? null }))), ctx.projectId],
  );
  for (const row of r.rows) aff.touch('product', row.id);
}

// ---------------------------------------------------------------------------
// Variation operations
// ---------------------------------------------------------------------------

export async function variationCreates(
  ctx: OpsContext,
  res: Resolver,
  aff: Affected,
  ops: Indexed<Extract<Op, { op: 'variation.create' }>>[],
  results: OpResult[],
) {
  if (!ops.length) return;
  const parentIds = [...new Set(ops.map((o) => o.productId))];
  const parents = new Set(
    (await ctx.q.query(`SELECT id FROM products WHERE project_id = $1 AND id = ANY($2::uuid[]) AND deleted_at IS NULL`, [ctx.projectId, parentIds])).rows.map((r) => r.id),
  );
  const maxPos = new Map(
    (
      await ctx.q.query(`SELECT product_id, max(position) AS m FROM product_variations WHERE product_id = ANY($1::uuid[]) GROUP BY product_id`, [parentIds])
    ).rows.map((r) => [r.product_id, Number(r.m)]),
  );
  const rows: VariationRow[] = [];
  const idx: number[] = [];
  for (const op of ops) {
    if (!parents.has(op.productId)) {
      results[op.__i] = { ok: false, error: 'Parent product not found' };
      continue;
    }
    const next = (maxPos.get(op.productId) ?? 0) + 1;
    maxPos.set(op.productId, next);
    const row = emptyVariation(op.id, op.productId, { position: op.position ?? next });
    try {
      for (const [field, value] of Object.entries(op.values)) setVariationField(row, field, await parseVariationField(res, field, value));
      rows.push(row);
      idx.push(op.__i);
    } catch (e: any) {
      results[op.__i] = { ok: false, error: e.message };
    }
  }
  if (!rows.length) return;
  const cols = Object.keys(VARIATION_COLS);
  const inserted = await ctx.q.query<{ id: string }>(
    `INSERT INTO product_variations (id, project_id, product_id, position, ${cols.join(', ')})
     SELECT d.id, $2, d.product_id, d.position, ${cols.map((c) => `d.${c}`).join(', ')}
       FROM jsonb_to_recordset($1::jsonb) AS d(id uuid, product_id uuid, position float8, ${recordsetDef(VARIATION_COLS)})
     ON CONFLICT (id) DO NOTHING RETURNING id`,
    [JSON.stringify(rows.map((r) => ({ ...variationDbRow(r), product_id: r.productId, position: r.position }))), ctx.projectId],
  );
  const ins = new Set(inserted.rows.map((r) => r.id));
  const missing = rows.filter((r) => !ins.has(r.id)).map((r) => r.id);
  const replay = new Set(
    missing.length ? (await ctx.q.query(`SELECT id FROM product_variations WHERE id = ANY($1::uuid[]) AND project_id = $2`, [missing, ctx.projectId])).rows.map((r) => r.id) : [],
  );
  rows.forEach((r, i) => (results[idx[i]] = ins.has(r.id) || replay.has(r.id) ? { ok: true } : { ok: false, error: 'ID already in use' }));
  const created = rows.filter((r) => ins.has(r.id));
  await writeVariationAttrs(ctx, created.filter((r) => Object.keys(r.attrs).length).map((r) => ({ variationId: r.id, attrs: r.attrs, replace: true })));
  for (const r of created) {
    aff.touch('variation', r.id);
    aff.revisions.push({ t: 'variation', e: r.id, f: '_created', o: null, n: { v: r.sku || null } });
  }
}

async function variationUpdates(
  ctx: OpsContext,
  res: Resolver,
  aff: Affected,
  ops: Indexed<Extract<Op, { op: 'variation.update' }>>[],
  results: OpResult[],
) {
  if (!ops.length) return;
  const ids = [...new Set(ops.map((o) => o.id))];
  const current = new Map((await loadVariations(ctx.q, ctx.projectId, { ids })).map((v) => [v.id, v]));
  const changed = new Set<string>();
  const attrTouched = new Map<string, Set<string>>();
  for (const op of ops) {
    const row = current.get(op.id);
    if (!row) {
      results[op.__i] = { ok: false, error: 'Variation not found (it may have been deleted)' };
      continue;
    }
    const conflicts: { field: string; serverKey: string }[] = [];
    const errors: string[] = [];
    for (const [field, ch] of Object.entries(op.changes)) {
      let parsed: ParseResult;
      try {
        parsed = await parseVariationField(res, field, ch.value);
      } catch (e: any) {
        errors.push(e.message);
        continue;
      }
      const oldVal = getVariationValue(row, field);
      const curKey = casKey(field, oldVal, row.invalid[field]);
      const nextKey = casKey(field, parsed.value, parsed.invalid);
      if (curKey === nextKey) continue;
      if (!op.force && ch.prev !== undefined && ch.prev !== curKey) {
        conflicts.push({ field, serverKey: curKey });
        continue;
      }
      aff.revisions.push({
        t: 'variation',
        e: row.id,
        f: field,
        o: { v: oldVal ?? null, ...(row.invalid[field] ? { i: row.invalid[field] } : {}) },
        n: { v: parsed.value ?? null, ...(parsed.invalid ? { i: parsed.invalid } : {}) },
      });
      setVariationField(row, field, parsed);
      changed.add(row.id);
      if (field.startsWith('attr:')) {
        const s = attrTouched.get(row.id) ?? new Set<string>();
        s.add(field.slice(5));
        attrTouched.set(row.id, s);
      }
    }
    results[op.__i] = errors.length ? { ok: false, error: errors.join('; '), conflicts: conflicts.length ? conflicts : undefined } : conflicts.length ? { ok: false, conflicts } : { ok: true };
  }
  if (!changed.size) return;
  const rows = [...changed].map((vid) => current.get(vid)!);
  const cols = Object.keys(VARIATION_COLS);
  await ctx.q.query(
    `UPDATE product_variations v SET ${cols.map((c) => `${c} = d.${c}`).join(', ')}, version = v.version + 1, updated_at = now()
       FROM jsonb_to_recordset($1::jsonb) AS d(id uuid, ${recordsetDef(VARIATION_COLS)})
      WHERE v.id = d.id AND v.project_id = $2`,
    [JSON.stringify(rows.map(variationDbRow)), ctx.projectId],
  );
  await writeVariationAttrs(
    ctx,
    [...attrTouched.entries()].map(([vid, keys]) => ({ variationId: vid, attrs: current.get(vid)!.attrs, replace: false, touched: [...keys] })),
  );
  for (const vid of changed) aff.touch('variation', vid);
}

async function generateVariations(ctx: OpsContext, res: Resolver, aff: Affected, productId: string, removeObsolete: boolean): Promise<OpResult> {
  const [p] = await loadProducts(ctx.q, ctx.projectId, { ids: [productId] });
  if (!p) return { ok: false, error: 'Product not found' };
  if (p.product_type !== 'variable') return { ok: false, error: 'Set the product type to "Variable" before generating variations' };
  const varAttrs = p.attributes.filter((a) => a.variation && a.values.length);
  if (!varAttrs.length) return { ok: false, error: 'Add at least one attribute (with values) used for variations' };
  const combos = cartesian(varAttrs.map((a) => ({ attributeId: a.attributeId, values: a.values })));
  if (combos.length > MAX_COMBINATIONS) return { ok: false, error: `That would create ${combos.length} variations (limit ${MAX_COMBINATIONS})` };
  const attrIds = varAttrs.map((a) => a.attributeId);
  const existing = await loadVariations(ctx.q, ctx.projectId, { productIds: [productId] });
  const existingKeys = new Set(existing.map((v) => comboKey(v.attrs, attrIds)));
  const wanted = new Set(combos.map((c) => comboKey(c, attrIds)));
  const skuRows = await ctx.q.query(
    `SELECT lower(sku) AS s FROM products WHERE project_id = $1 AND deleted_at IS NULL AND sku <> ''
     UNION SELECT lower(sku) FROM product_variations WHERE project_id = $1 AND deleted_at IS NULL AND sku <> ''`,
    [ctx.projectId],
  );
  const skus = new Set(skuRows.rows.map((r) => r.s));
  const createOps: Indexed<Extract<Op, { op: 'variation.create' }>>[] = [];
  let pos = existing.reduce((m, v) => Math.max(m, v.position), 0);
  for (const c of combos) {
    if (existingKeys.has(comboKey(c, attrIds))) continue;
    let sku = variationSku(p.sku, attrIds.map((a) => c[a]));
    if (skus.has(sku.toLowerCase())) {
      let n = 2;
      while (skus.has(`${sku}-${n}`.toLowerCase())) n++;
      sku = `${sku}-${n}`;
    }
    skus.add(sku.toLowerCase());
    const vals: Record<string, unknown> = { sku };
    if (p.regular_price !== null) vals.regular_price = p.regular_price;
    if (p.sale_price !== null) vals.sale_price = p.sale_price;
    for (const a of attrIds) vals[`attr:${a}`] = c[a];
    createOps.push({ op: 'variation.create', id: uuid(), productId, values: vals, position: ++pos, __i: createOps.length });
  }
  const subResults: OpResult[] = [];
  await variationCreates(ctx, res, aff, createOps, subResults);
  let removed = 0;
  if (removeObsolete) {
    const obsolete = existing.filter((v) => !wanted.has(comboKey(v.attrs, attrIds))).map((v) => v.id);
    removed = await setDeleted(ctx, aff, 'product_variations', obsolete, true);
  }
  return { ok: true, data: { created: createOps.length, existing: existing.length, removed, total: combos.length } };
}

// ---------------------------------------------------------------------------
// Categories, attributes, media, collections, custom fields
// ---------------------------------------------------------------------------

async function categoryUpsert(ctx: OpsContext, res: Resolver, aff: Affected, op: Extract<Op, { op: 'category.upsert' }>): Promise<OpResult> {
  const ex = (await ctx.q.query(`SELECT id, parent_id, name FROM categories WHERE id = $1`, [op.id])).rows[0];
  if (op.parentId) {
    const parent = await ctx.q.query(`SELECT id FROM categories WHERE id = $1 AND project_id = $2`, [op.parentId, ctx.projectId]);
    if (!parent.rows.length) return { ok: false, error: 'Parent category not found' };
    if (ex) {
      const cyc = await ctx.q.query(
        `WITH RECURSIVE up AS (SELECT id, parent_id FROM categories WHERE id = $1 UNION ALL SELECT c.id, c.parent_id FROM categories c JOIN up ON c.id = up.parent_id)
         SELECT 1 FROM up WHERE id = $2`,
        [op.parentId, op.id],
      );
      if (cyc.rows.length) return { ok: false, error: 'A category cannot be moved inside itself' };
    }
  }
  try {
    if (ex) {
      const r = await ctx.q.query(
        `UPDATE categories SET name = coalesce($3, name), slug = CASE WHEN $3 IS NULL THEN slug ELSE $4 END,
                parent_id = CASE WHEN $5 THEN $6::uuid ELSE parent_id END, position = coalesce($7, position)
          WHERE id = $1 AND project_id = $2`,
        [op.id, ctx.projectId, op.name ?? null, op.name ? slugify(op.name) : null, op.parentId !== undefined, op.parentId ?? null, op.position ?? null],
      );
      if (!r.rowCount) return { ok: false, error: 'Category belongs to another project' };
    } else {
      if (!op.name) return { ok: false, error: 'Category name is required' };
      await ctx.q.query(
        `INSERT INTO categories (id, project_id, parent_id, name, slug, position)
         VALUES ($1, $2, $3, $4, $5, coalesce($6, (SELECT coalesce(max(position), 0) + 1 FROM categories WHERE project_id = $2)))`,
        [op.id, ctx.projectId, op.parentId ?? null, op.name, slugify(op.name), op.position ?? null],
      );
    }
  } catch (e: any) {
    if (String(e.message).includes('categories_unique_name') || e.code === '23505') return { ok: false, error: 'A category with this name already exists at this level' };
    throw e;
  }
  res.invalidateCategories();
  aff.touch('category', op.id);
  return { ok: true };
}

async function categoryDelete(ctx: OpsContext, res: Resolver, aff: Affected, cid: string): Promise<OpResult> {
  const cat = (await ctx.q.query(`SELECT id, parent_id FROM categories WHERE id = $1 AND project_id = $2`, [cid, ctx.projectId])).rows[0];
  if (!cat) return { ok: true };
  const sub = await ctx.q.query(
    `WITH RECURSIVE t AS (SELECT id FROM categories WHERE id = $1 UNION ALL SELECT c.id FROM categories c JOIN t ON c.parent_id = t.id) SELECT id FROM t`,
    [cid],
  );
  const subIds = sub.rows.map((r) => r.id);
  // Products keep a category: they move up to the deleted category's parent.
  const moved = await ctx.q.query<{ id: string; category_id: string }>(
    `UPDATE products p SET category_id = $3, version = version + 1, updated_at = now()
       FROM (SELECT id, category_id FROM products WHERE project_id = $1 AND category_id = ANY($2::uuid[])) old
      WHERE p.id = old.id RETURNING p.id, old.category_id`,
    [ctx.projectId, subIds, cat.parent_id],
  );
  for (const m of moved.rows) {
    aff.touch('product', m.id);
    aff.revisions.push({ t: 'product', e: m.id, f: 'category_id', o: { v: m.category_id }, n: { v: cat.parent_id } });
  }
  await ctx.q.query(`DELETE FROM categories WHERE id = $1`, [cid]);
  for (const s of subIds) aff.remove('category', s);
  res.invalidateCategories();
  return { ok: true, data: { movedProducts: moved.rows.length } };
}

async function affectedByTerm(ctx: OpsContext, aff: Affected, termIds: string[]) {
  if (!termIds.length) return;
  const p = await ctx.q.query(
    `SELECT DISTINCT pa.product_id FROM product_attribute_terms pat JOIN product_attributes pa ON pa.id = pat.product_attribute_id WHERE pat.term_id = ANY($1::uuid[])`,
    [termIds],
  );
  for (const r of p.rows) aff.touch('product', r.product_id);
  const v = await ctx.q.query(`SELECT DISTINCT variation_id FROM variation_attribute_values WHERE term_id = ANY($1::uuid[])`, [termIds]);
  for (const r of v.rows) aff.touch('variation', r.variation_id);
}

async function attributeUpsert(ctx: OpsContext, res: Resolver, aff: Affected, op: Extract<Op, { op: 'attribute.upsert' }>): Promise<OpResult> {
  const ex = (await ctx.q.query(`SELECT id, project_id FROM attributes WHERE id = $1`, [op.id])).rows[0];
  if (ex && ex.project_id !== ctx.projectId) return { ok: false, error: 'Attribute belongs to another project' };
  try {
    if (ex) {
      await ctx.q.query(
        `UPDATE attributes SET name = coalesce($2, name), slug = CASE WHEN $2 IS NULL THEN slug ELSE $3 END, is_global = coalesce($4, is_global), position = coalesce($5, position) WHERE id = $1`,
        [op.id, op.name ?? null, op.name ? slugify(op.name) : null, op.isGlobal ?? null, op.position ?? null],
      );
      if (op.name) {
        // Renamed attribute name is embedded in product rows; refresh them.
        const p = await ctx.q.query(`SELECT DISTINCT product_id FROM product_attributes WHERE attribute_id = $1`, [op.id]);
        for (const r of p.rows) aff.touch('product', r.product_id);
      }
    } else {
      if (!op.name) return { ok: false, error: 'Attribute name is required' };
      await ctx.q.query(
        `INSERT INTO attributes (id, project_id, name, slug, is_global, position) VALUES ($1, $2, $3, $4, $5, coalesce($6, (SELECT coalesce(max(position), 0) + 1 FROM attributes WHERE project_id = $2)))`,
        [op.id, ctx.projectId, op.name, slugify(op.name), op.isGlobal ?? true, op.position ?? null],
      );
    }
  } catch (e: any) {
    if (e.code === '23505' || String(e.message).includes('attributes_unique')) return { ok: false, error: 'An attribute with this name already exists' };
    throw e;
  }
  if (op.terms) {
    const clean = [...new Map(op.terms.map((t) => t.trim()).filter(Boolean).map((t) => [t.toLowerCase(), t])).values()];
    await ensureTerms(ctx, clean.map((value) => ({ attributeId: op.id, value })));
    // Apply ordering from the list (terms not in the list keep their relative order after)
    await ctx.q.query(
      `UPDATE attribute_terms t SET position = x.ord FROM unnest($2::text[]) WITH ORDINALITY AS x(v, ord) WHERE t.attribute_id = $1 AND lower(t.value) = lower(x.v)`,
      [op.id, clean],
    );
  }
  res.invalidateAttributes();
  aff.touch('attribute', op.id);
  return { ok: true };
}

async function attributeRenameTerm(ctx: OpsContext, aff: Affected, op: Extract<Op, { op: 'attribute.renameTerm' }>): Promise<OpResult> {
  const attr = (await ctx.q.query(`SELECT id FROM attributes WHERE id = $1 AND project_id = $2`, [op.id, ctx.projectId])).rows[0];
  if (!attr) return { ok: false, error: 'Attribute not found' };
  const from = (await ctx.q.query(`SELECT id FROM attribute_terms WHERE attribute_id = $1 AND lower(value) = lower($2)`, [op.id, op.from])).rows[0];
  if (!from) return { ok: false, error: `Value "${op.from}" not found` };
  const target = (await ctx.q.query(`SELECT id FROM attribute_terms WHERE attribute_id = $1 AND lower(value) = lower($2) AND id <> $3`, [op.id, op.to, from.id])).rows[0];
  await affectedByTerm(ctx, aff, [from.id]);
  if (target) {
    // Merge into the existing value
    await ctx.q.query(
      `INSERT INTO product_attribute_terms (product_attribute_id, term_id, position)
       SELECT product_attribute_id, $2, position FROM product_attribute_terms WHERE term_id = $1 ON CONFLICT DO NOTHING`,
      [from.id, target.id],
    );
    await ctx.q.query(`UPDATE variation_attribute_values SET term_id = $2 WHERE term_id = $1`, [from.id, target.id]);
    await ctx.q.query(`DELETE FROM attribute_terms WHERE id = $1`, [from.id]);
  } else {
    await ctx.q.query(`UPDATE attribute_terms SET value = $2 WHERE id = $1`, [from.id, op.to]);
  }
  aff.touch('attribute', op.id);
  return { ok: true, data: { merged: !!target } };
}

async function attributeRemoveTerm(ctx: OpsContext, aff: Affected, op: Extract<Op, { op: 'attribute.removeTerm' }>): Promise<OpResult> {
  const t = (
    await ctx.q.query(
      `SELECT t.id FROM attribute_terms t JOIN attributes a ON a.id = t.attribute_id WHERE a.id = $1 AND a.project_id = $2 AND lower(t.value) = lower($3)`,
      [op.id, ctx.projectId, op.value],
    )
  ).rows[0];
  if (!t) return { ok: true };
  await affectedByTerm(ctx, aff, [t.id]);
  await ctx.q.query(`DELETE FROM attribute_terms WHERE id = $1`, [t.id]);
  aff.touch('attribute', op.id);
  return { ok: true };
}

async function attributeDelete(ctx: OpsContext, res: Resolver, aff: Affected, aid: string): Promise<OpResult> {
  const a = (await ctx.q.query(`SELECT id FROM attributes WHERE id = $1 AND project_id = $2`, [aid, ctx.projectId])).rows[0];
  if (!a) return { ok: true };
  const p = await ctx.q.query(`SELECT DISTINCT product_id FROM product_attributes WHERE attribute_id = $1`, [aid]);
  for (const r of p.rows) aff.touch('product', r.product_id);
  const v = await ctx.q.query(`SELECT DISTINCT variation_id FROM variation_attribute_values WHERE attribute_id = $1`, [aid]);
  for (const r of v.rows) aff.touch('variation', r.variation_id);
  await ctx.q.query(`DELETE FROM attributes WHERE id = $1`, [aid]);
  aff.remove('attribute', aid);
  res.invalidateAttributes();
  return { ok: true };
}

async function mediaDelete(ctx: OpsContext, res: Resolver, aff: Affected, mediaIds: string[]): Promise<OpResult> {
  if (!mediaIds.length) return { ok: true };
  const del = await ctx.q.query<{ id: string }>(
    `UPDATE media_assets SET deleted_at = now() WHERE project_id = $1 AND id = ANY($2::uuid[]) AND deleted_at IS NULL RETURNING id`,
    [ctx.projectId, mediaIds],
  );
  const gone = new Set(del.rows.map((r) => r.id));
  if (!gone.size) return { ok: true };
  // Detach from products (recorded in history so it can be reverted)
  const linked = await ctx.q.query(`SELECT DISTINCT product_id FROM product_images WHERE media_id = ANY($1::uuid[])`, [[...gone]]);
  if (linked.rows.length) {
    const prods = await loadProducts(ctx.q, ctx.projectId, { ids: linked.rows.map((r) => r.product_id), includeDeleted: true });
    // loadProducts already hides deleted media; compute the remaining lists from raw links
    const raw = await ctx.q.query(`SELECT product_id, media_id, role FROM product_images WHERE product_id = ANY($1::uuid[]) ORDER BY position`, [
      linked.rows.map((r) => r.product_id),
    ]);
    const before = new Map<string, { featured: string | null; gallery: string[] }>();
    for (const r of raw.rows) {
      const b = before.get(r.product_id) ?? { featured: null, gallery: [] };
      if (r.role === 'featured') b.featured = r.media_id;
      else b.gallery.push(r.media_id);
      before.set(r.product_id, b);
    }
    const entries = prods.map((p) => ({ productId: p.id, featured: p.featured_image, gallery: p.gallery_images }));
    for (const p of prods) {
      const b = before.get(p.id)!;
      if (b.featured && gone.has(b.featured)) aff.revisions.push({ t: 'product', e: p.id, f: 'featured_image', o: { v: b.featured }, n: { v: null } });
      if (b.gallery.some((g) => gone.has(g))) aff.revisions.push({ t: 'product', e: p.id, f: 'gallery_images', o: { v: b.gallery }, n: { v: p.gallery_images } });
      aff.touch('product', p.id);
    }
    await writeImages(ctx, entries);
  }
  const vars = await ctx.q.query<{ id: string; image_id: string }>(
    `UPDATE product_variations v SET image_id = NULL, version = version + 1 FROM (SELECT id, image_id FROM product_variations WHERE image_id = ANY($1::uuid[])) o
      WHERE v.id = o.id RETURNING v.id, o.image_id`,
    [[...gone]],
  );
  for (const v of vars.rows) {
    aff.touch('variation', v.id);
    aff.revisions.push({ t: 'variation', e: v.id, f: 'image', o: { v: v.image_id }, n: { v: null } });
  }
  for (const m of gone) aff.remove('media', m);
  res.invalidateMedia();
  return { ok: true, data: { deleted: gone.size } };
}

// ---------------------------------------------------------------------------
// Batch executor
// ---------------------------------------------------------------------------

const BULKABLE = new Set(['product.create', 'product.update', 'variation.create', 'variation.update']);

export async function applyOps(ctx: OpsContext, ops: Op[]): Promise<{ results: OpResult[]; affected: Affected }> {
  const aff = new Affected();
  const res = new Resolver(ctx, aff);
  const results: OpResult[] = new Array(ops.length);
  let i = 0;
  while (i < ops.length) {
    const kind = ops[i].op;
    if (BULKABLE.has(kind)) {
      const group: Indexed<any>[] = [];
      while (i < ops.length && ops[i].op === kind) {
        group.push({ ...ops[i], __i: i });
        i++;
      }
      try {
        await savepoint(ctx.q, async () => {
          if (kind === 'product.create') await productCreates(ctx, res, aff, group, results);
          else if (kind === 'product.update') await productUpdates(ctx, res, aff, group, results);
          else if (kind === 'variation.create') await variationCreates(ctx, res, aff, group, results);
          else await variationUpdates(ctx, res, aff, group, results);
        });
      } catch (e: any) {
        for (const g of group) results[g.__i] = { ok: false, error: e.message || 'Failed to save' };
        res.invalidateMedia();
        res.invalidateAttributes();
      }
      continue;
    }
    const op = ops[i];
    try {
      results[i] = await savepoint(ctx.q, () => applySingle(ctx, res, aff, op));
    } catch (e: any) {
      results[i] = { ok: false, error: e.message || 'Failed to save' };
    }
    i++;
  }
  await finalize(ctx, aff);
  return { results, affected: aff };
}

async function applySingle(ctx: OpsContext, res: Resolver, aff: Affected, op: Op): Promise<OpResult> {
  switch (op.op) {
    case 'product.delete':
      return { ok: true, data: { count: await setDeleted(ctx, aff, 'products', op.ids, true) } };
    case 'product.restore':
      return { ok: true, data: { count: await setDeleted(ctx, aff, 'products', op.ids, false) } };
    case 'product.move':
      await productMoves(ctx, aff, op.moves);
      return { ok: true };
    case 'variation.delete':
      return { ok: true, data: { count: await setDeleted(ctx, aff, 'product_variations', op.ids, true) } };
    case 'variation.restore':
      return { ok: true, data: { count: await setDeleted(ctx, aff, 'product_variations', op.ids, false) } };
    case 'variation.generate':
      return generateVariations(ctx, res, aff, op.productId, !!op.removeObsolete);
    case 'category.upsert':
      return categoryUpsert(ctx, res, aff, op);
    case 'category.delete':
      return categoryDelete(ctx, res, aff, op.id);
    case 'attribute.upsert':
      return attributeUpsert(ctx, res, aff, op);
    case 'attribute.renameTerm':
      return attributeRenameTerm(ctx, aff, op);
    case 'attribute.removeTerm':
      return attributeRemoveTerm(ctx, aff, op);
    case 'attribute.delete':
      return attributeDelete(ctx, res, aff, op.id);
    case 'media.addExternal': {
      const ex = (await ctx.q.query(`SELECT project_id FROM media_assets WHERE id = $1`, [op.id])).rows[0];
      if (ex) return ex.project_id === ctx.projectId ? { ok: true } : { ok: false, error: 'ID already in use' };
      const dup = (await ctx.q.query(`SELECT id FROM media_assets WHERE project_id = $1 AND external_url = $2 AND deleted_at IS NULL LIMIT 1`, [ctx.projectId, op.url])).rows[0];
      const filename = (op.filename || decodeURIComponent(op.url.split('?')[0].split('/').pop() || 'image')).slice(0, 250);
      await ctx.q.query(
        `INSERT INTO media_assets (id, project_id, filename, external_url, status, source, public_token, uploaded_by, duplicate_of)
         VALUES ($1, $2, $3, $4, 'ready', 'url', $5, $6, $7)`,
        [op.id, ctx.projectId, filename, op.url, randomToken(18), ctx.userId, dup?.id ?? null],
      );
      res.invalidateMedia();
      aff.touch('media', op.id);
      return { ok: true };
    }
    case 'media.delete':
      return mediaDelete(ctx, res, aff, op.ids);
    case 'collection.upsert': {
      const ex = (await ctx.q.query(`SELECT project_id FROM collections WHERE id = $1`, [op.id])).rows[0];
      if (ex && ex.project_id !== ctx.projectId) return { ok: false, error: 'Collection belongs to another project' };
      if (ex)
        await ctx.q.query(`UPDATE collections SET name = coalesce($2, name), description = coalesce($3, description), position = coalesce($4, position) WHERE id = $1`, [
          op.id, op.name ?? null, op.description ?? null, op.position ?? null,
        ]);
      else {
        if (!op.name) return { ok: false, error: 'Collection name is required' };
        await ctx.q.query(
          `INSERT INTO collections (id, project_id, name, description, position) VALUES ($1, $2, $3, $4, coalesce($5, (SELECT coalesce(max(position), 0) + 1 FROM collections WHERE project_id = $2)))`,
          [op.id, ctx.projectId, op.name, op.description ?? '', op.position ?? null],
        );
      }
      aff.touch('collection', op.id);
      return { ok: true };
    }
    case 'collection.delete': {
      await ctx.q.query(`DELETE FROM collections WHERE id = $1 AND project_id = $2`, [op.id, ctx.projectId]);
      aff.remove('collection', op.id);
      return { ok: true };
    }
    case 'collection.setProducts': {
      const c = (await ctx.q.query(`SELECT id FROM collections WHERE id = $1 AND project_id = $2`, [op.id, ctx.projectId])).rows[0];
      if (!c) return { ok: false, error: 'Collection not found' };
      if (op.mode === 'replace') await ctx.q.query(`DELETE FROM collection_products WHERE collection_id = $1`, [op.id]);
      if (op.mode === 'remove') await ctx.q.query(`DELETE FROM collection_products WHERE collection_id = $1 AND product_id = ANY($2::uuid[])`, [op.id, op.productIds]);
      else
        await ctx.q.query(
          `INSERT INTO collection_products (collection_id, product_id, position)
           SELECT $1, p.id, (SELECT coalesce(max(position), 0) FROM collection_products WHERE collection_id = $1) + x.ord
             FROM unnest($2::uuid[]) WITH ORDINALITY AS x(pid, ord) JOIN products p ON p.id = x.pid AND p.project_id = $3
           ON CONFLICT DO NOTHING`,
          [op.id, op.productIds, ctx.projectId],
        );
      aff.touch('collection', op.id);
      return { ok: true };
    }
    case 'customField.upsert': {
      const ex = (await ctx.q.query(`SELECT project_id FROM custom_field_definitions WHERE id = $1`, [op.id])).rows[0];
      if (ex && ex.project_id !== ctx.projectId) return { ok: false, error: 'Field belongs to another project' };
      if (ex)
        await ctx.q.query(
          `UPDATE custom_field_definitions SET name = coalesce($2, name), field_type = coalesce($3, field_type), options = coalesce($4::jsonb, options), position = coalesce($5, position) WHERE id = $1`,
          [op.id, op.name ?? null, op.fieldType ?? null, op.options ? JSON.stringify(op.options) : null, op.position ?? null],
        );
      else {
        if (!op.name) return { ok: false, error: 'Field name is required' };
        await ctx.q.query(
          `INSERT INTO custom_field_definitions (id, project_id, name, field_type, options, position)
           VALUES ($1, $2, $3, $4, $5::jsonb, coalesce($6, (SELECT coalesce(max(position), 0) + 1 FROM custom_field_definitions WHERE project_id = $2)))`,
          [op.id, ctx.projectId, op.name, op.fieldType ?? 'text', JSON.stringify(op.options ?? []), op.position ?? null],
        );
      }
      res.invalidateCustomFields();
      aff.touch('customField', op.id);
      return { ok: true };
    }
    case 'customField.delete': {
      // Values stay in products.custom_values (never discarded); only the definition is removed.
      await ctx.q.query(`DELETE FROM custom_field_definitions WHERE id = $1 AND project_id = $2`, [op.id, ctx.projectId]);
      aff.remove('customField', op.id);
      res.invalidateCustomFields();
      return { ok: true };
    }
    default:
      return { ok: false, error: `Unsupported op ${(op as any).op}` };
  }
}

async function finalize(ctx: OpsContext, aff: Affected) {
  if (aff.revisions.length) {
    await ctx.q.query(
      `INSERT INTO revisions (project_id, entity_type, entity_id, field, old_value, new_value, batch_id, user_id, client_id)
       SELECT $1, x.t, x.e, x.f, x.o, x.n, $2, $3, $4 FROM jsonb_to_recordset($5::jsonb) AS x(t text, e uuid, f text, o jsonb, n jsonb)`,
      [ctx.projectId, ctx.batchId, ctx.userId, ctx.clientId, JSON.stringify(aff.revisions)],
    );
  }
  const changes: { t: string; e: string; o: string }[] = [];
  for (const [kind, set] of Object.entries(aff.sets)) for (const e of set) changes.push({ t: kind, e, o: 'upsert' });
  for (const [kind, set] of Object.entries(aff.deleted)) for (const e of set) changes.push({ t: kind, e, o: 'delete' });
  if (changes.length) {
    await ctx.q.query(
      `INSERT INTO change_log (project_id, entity_type, entity_id, op, client_id) SELECT $1, x.t, x.e, x.o, $2 FROM jsonb_to_recordset($3::jsonb) AS x(t text, e uuid, o text)`,
      [ctx.projectId, ctx.clientId, JSON.stringify(changes)],
    );
    await ctx.q.query(
      `UPDATE projects SET updated_at = now(), last_activity_at = now(), status = CASE WHEN status = 'draft' THEN 'in_progress' ELSE status END WHERE id = $1`,
      [ctx.projectId],
    );
    await enqueue('project.stats', { projectId: ctx.projectId }, { projectId: ctx.projectId, dedupeKey: `stats:${ctx.projectId}`, delayMs: 2500 }, ctx.q);
  }
}

/** Load the current state of affected entities for the client to merge. */
export async function entitiesFor(q: Q, projectId: string, sets: Record<EntityKind, Set<string>>, deleted: Record<EntityKind, Set<string>>) {
  const pick = (k: EntityKind) => [...sets[k]].filter((x) => !deleted[k].has(x));
  const [products, variations, media] = await Promise.all([
    loadProducts(q, projectId, { ids: pick('product'), includeDeleted: true }),
    loadVariations(q, projectId, { ids: pick('variation'), includeDeleted: true }),
    pick('media').length ? loadMedia(q, projectId, pick('media'), true) : Promise.resolve([]),
  ]);
  const del = {
    product: [...deleted.product],
    variation: [...deleted.variation],
    category: [...deleted.category],
    attribute: [...deleted.attribute],
    media: [...deleted.media],
    collection: [...deleted.collection],
    customField: [...deleted.customField],
  };
  for (const p of products) if (p.deleted) del.product.push(p.id);
  for (const v of variations) if (v.deleted) del.variation.push(v.id);
  for (const m of media) if (m.deleted) del.media.push(m.id);
  const categories = sets.category.size ? (await loadCategories(q, projectId)).filter((c) => sets.category.has(c.id)) : [];
  const attributes = sets.attribute.size ? await loadAttributes(q, projectId, pick('attribute')) : [];
  const collections = sets.collection.size ? (await loadCollections(q, projectId)).filter((c) => sets.collection.has(c.id)) : [];
  const customFields = sets.customField.size ? (await loadCustomFields(q, projectId)).filter((c) => sets.customField.has(c.id)) : [];
  return {
    products: products.filter((p) => !p.deleted),
    variations: variations.filter((v) => !v.deleted),
    media: media.filter((m) => !m.deleted),
    categories,
    attributes,
    collections,
    customFields,
    deleted: Object.fromEntries(Object.entries(del).map(([k, v]) => [k, [...new Set(v)]])),
  };
}
