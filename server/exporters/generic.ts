// Platform-neutral exports that preserve every piece of internal data:
// Generic CSV (one row per product + variation), Excel workbook, JSON.

import { PRODUCT_FIELDS, VARIATION_FIELDS, formatNumber, optionLabel } from '../../shared/fields';
import { formatAttributes } from '../../shared/attributes';
import type { ProductRow, VariationRow } from '../../shared/types';
import { cfValue } from './helpers';
import type { ColumnSpec, ExportCatalog, Exporter, ExportHelpers, ExportOptions, ExportRow } from './types';

function productColumns(cat: ExportCatalog): ColumnSpec[] {
  const cols: ColumnSpec[] = [
    { id: 'row_type', header: 'Row Type' },
    { id: 'parent_sku', header: 'Parent SKU' },
    { id: 'internal_id', header: 'Internal ID' },
  ];
  for (const f of PRODUCT_FIELDS) cols.push({ id: f.key, header: f.label });
  for (const cf of cat.customFields) cols.push({ id: `cf:${cf.id}`, header: cf.name });
  const varAttrs = new Map<string, string>();
  for (const p of cat.products) for (const a of p.attributes) if (a.variation) varAttrs.set(a.attributeId, a.name);
  for (const [id, name] of varAttrs) cols.push({ id: `attr:${id}`, header: `Variation ${name}` });
  cols.push({ id: 'variation_enabled', header: 'Variation Enabled' }, { id: 'collections', header: 'Collections' });
  return cols;
}

function scalar(v: unknown, type: string, h: ExportHelpers): string {
  if (v === null || v === undefined) return '';
  if (typeof v === 'number') return type === 'money' ? h.money(v) : h.number(v);
  if (typeof v === 'boolean') return v ? 'yes' : 'no';
  return String(v);
}

function genericProductRow(p: ProductRow, cat: ExportCatalog, h: ExportHelpers, opt: ExportOptions, collectionsByProduct: Map<string, string[]>): ExportRow {
  const path = h.categoryPath(p.category_id);
  const r: ExportRow = { __p: p.id, __v: null, __kind: 'product', row_type: 'product', parent_sku: '', internal_id: p.id };
  for (const f of PRODUCT_FIELDS) {
    const raw = p.invalid?.[f.key];
    if (raw && opt.includeInvalidRaw) {
      r[f.key] = raw;
      continue;
    }
    switch (f.type) {
      case 'category':
        r[f.key] = path[0] ?? '';
        break;
      case 'subcategory':
        r[f.key] = path.slice(1).join(' > ');
        break;
      case 'tags':
      case 'skulist':
        r[f.key] = ((p as any)[f.key] as string[]).join(', ');
        break;
      case 'image':
        r[f.key] = h.imageUrl(p.featured_image);
        break;
      case 'images':
        r[f.key] = p.gallery_images.map((m) => h.imageUrl(m)).filter(Boolean).join(' | ');
        break;
      case 'attributes':
        r[f.key] = formatAttributes(p.attributes);
        break;
      case 'enum':
        r[f.key] = optionLabel(f, (p as any)[f.key]);
        break;
      default:
        r[f.key] = scalar((p as any)[f.key], f.type, h);
    }
  }
  for (const cf of cat.customFields) r[`cf:${cf.id}`] = cfValue(p, cf.id, opt);
  r.collections = (collectionsByProduct.get(p.id) ?? []).join(', ');
  return r;
}

function genericVariationRow(p: ProductRow, v: VariationRow, h: ExportHelpers, opt: ExportOptions): ExportRow {
  const r: ExportRow = { __p: p.id, __v: v.id, __kind: 'variation', row_type: 'variation', parent_sku: p.sku, internal_id: v.id, name: p.name };
  for (const f of VARIATION_FIELDS) {
    if (f.readOnly) continue;
    const target = f.key === 'image' ? 'featured_image' : f.key === 'enabled' ? 'variation_enabled' : f.key;
    const raw = v.invalid?.[f.key];
    if (raw && opt.includeInvalidRaw) r[target] = raw;
    else if (f.key === 'image') r[target] = h.imageUrl(v.image);
    else if (f.key === 'enabled') r[target] = v.enabled ? 'yes' : 'no';
    else if (f.type === 'enum') r[target] = optionLabel(f, (v as any)[f.key]);
    else r[target] = scalar((v as any)[f.key], f.type, h);
  }
  r.product_type = 'variation';
  for (const [aid, val] of Object.entries(v.attrs)) r[`attr:${aid}`] = val;
  return r;
}

function collectionsIndex(cat: ExportCatalog) {
  const m = new Map<string, string[]>();
  for (const c of cat.collections) for (const pid of c.productIds) m.set(pid, [...(m.get(pid) ?? []), c.name]);
  return m;
}

function buildGeneric(cat: ExportCatalog, opt: ExportOptions, h: ExportHelpers) {
  const rows: ExportRow[] = [];
  const coll = collectionsIndex(cat);
  for (const p of cat.products) {
    rows.push(genericProductRow(p, cat, h, opt, coll));
    for (const v of h.variationsOf(p)) rows.push(genericVariationRow(p, v, h, opt));
  }
  return rows;
}

export const genericCsvExporter: Exporter = {
  id: 'generic_csv',
  label: 'Generic CSV',
  format: 'csv',
  description: 'Every internal field, one row per product and one per variation. Lossless; ideal for custom integrations.',
  defaults: {},
  baseColumns: [],
  supportsMapping: true,
  build(cat, opt, h) {
    return { rows: buildGeneric(cat, opt, h), columns: productColumns(cat), issues: [], failed: [] };
  },
};

export const xlsxExporter: Exporter = {
  id: 'xlsx',
  label: 'Excel (XLSX)',
  format: 'xlsx',
  description: 'Excel workbook with Products, Variations, Images, Attributes, Categories and Collections sheets.',
  defaults: {},
  baseColumns: [],
  supportsMapping: true,
  build(cat, opt, h) {
    const rows = buildGeneric(cat, opt, h).filter((r) => r.__kind === 'product');
    const variationRows: Record<string, unknown>[] = [];
    const attrNames = new Map([...cat.attributes.values()].map((a) => [a.id, a.name]));
    const imageRows: Record<string, unknown>[] = [];
    for (const p of cat.products) {
      for (const v of h.variationsOf(p)) {
        variationRows.push({
          'Parent SKU': p.sku,
          'Parent Product': p.name,
          'Variation SKU': v.sku,
          Enabled: v.enabled ? 'yes' : 'no',
          Attributes: Object.entries(v.attrs).map(([aid, val]) => `${attrNames.get(aid) ?? aid}: ${val}`).join('; '),
          'Regular Price': v.invalid.regular_price ?? h.money(v.regular_price),
          'Sale Price': v.invalid.sale_price ?? h.money(v.sale_price),
          Stock: v.invalid.stock_quantity ?? v.stock_quantity ?? '',
          'Stock Status': v.stock_status,
          Image: h.imageUrl(v.image),
          Weight: h.number(v.weight),
          Length: h.number(v.length),
          Width: h.number(v.width),
          Height: h.number(v.height),
          Barcode: v.barcode,
        });
      }
      h.imagesOf(p).forEach((img, i) => imageRows.push({ 'Product SKU': p.sku, Product: p.name, Role: i === 0 && p.featured_image === img.id ? 'featured' : 'gallery', Position: i + 1, URL: img.url, 'Alt Text': img.alt, Filename: cat.media.get(img.id)?.filename ?? '' }));
    }
    const sheet = (name: string, data: Record<string, unknown>[]) => ({ name, headers: data[0] ? Object.keys(data[0]) : [], rows: data });
    return {
      rows,
      columns: productColumns(cat).filter((c) => !c.id.startsWith('attr:') && c.id !== 'variation_enabled'),
      issues: [],
      failed: [],
      extraSheets: [
        sheet('Variations', variationRows),
        sheet('Images', imageRows),
        sheet(
          'Attributes',
          [...cat.attributes.values()].map((a) => ({ Attribute: a.name, Type: a.isGlobal ? 'Global' : 'Custom', Values: a.terms.join(', ') })),
        ),
        sheet(
          'Categories',
          [...cat.categories.values()].map((c) => ({ Category: c.name, Path: h.categoryPath(c.id).join(' > '), Products: cat.products.filter((p) => p.category_id === c.id).length })),
        ),
        sheet('Collections', cat.collections.map((c) => ({ Collection: c.name, Description: c.description, Products: c.productIds.length }))),
      ],
    };
  },
};

export const jsonExporter: Exporter = {
  id: 'json',
  label: 'JSON',
  format: 'json',
  description: 'Structured JSON with nested variations, images, attributes and categories. Lossless.',
  defaults: {},
  baseColumns: [],
  supportsMapping: false,
  build(cat, opt, h) {
    const attrById = cat.attributes;
    const doc = {
      format: 'catalog-forge/v1',
      project: cat.projectName,
      exportedAt: new Date().toISOString(),
      units: { weight: cat.weightUnit, dimensions: cat.dimensionUnit, currency: cat.defaultCurrency },
      categories: [...cat.categories.values()].map((c) => ({ id: c.id, parentId: c.parentId, name: c.name, slug: c.slug, path: h.categoryPath(c.id) })),
      attributes: [...attrById.values()].map((a) => ({ id: a.id, name: a.name, global: a.isGlobal, values: a.terms })),
      customFields: cat.customFields.map((c) => ({ id: c.id, name: c.name, type: c.fieldType, options: c.options })),
      collections: cat.collections.map((c) => ({ name: c.name, description: c.description, productIds: c.productIds })),
      products: cat.products.map((p) => ({
        id: p.id,
        type: p.product_type,
        name: p.name,
        sku: p.sku,
        shortDescription: p.short_description,
        description: p.description,
        brand: p.brand,
        category: h.categoryPath(p.category_id),
        tags: p.tags,
        barcode: p.barcode,
        pricing: { regular: p.regular_price, sale: p.sale_price, cost: p.cost_price, currency: p.currency || cat.defaultCurrency, taxStatus: p.tax_status },
        inventory: { quantity: p.stock_quantity, status: p.stock_status, manageStock: p.manage_stock, backorders: p.allow_backorders },
        shipping: { weight: p.weight, length: p.length, width: p.width, height: p.height, class: p.shipping_class },
        images: h.imagesOf(p).map((i, idx) => ({ url: i.url, alt: i.alt, role: idx === 0 && p.featured_image === i.id ? 'featured' : 'gallery', position: idx + 1 })),
        attributes: p.attributes.map((a) => ({ name: a.name, values: a.values, variation: a.variation, visible: a.visible, global: attrById.get(a.attributeId)?.isGlobal ?? true })),
        seo: { title: p.seo_title, description: p.seo_description, slug: p.slug },
        status: p.status,
        visibility: p.visibility,
        publishedAt: p.published_at,
        downloadUrl: p.download_url,
        groupedChildren: p.grouped_children,
        customFields: Object.fromEntries(cat.customFields.map((cf) => [cf.name, p.custom?.[cf.id] ?? null])),
        invalidValues: opt.includeInvalidRaw ? p.invalid : undefined,
        variations: h.variationsOf(p).map((v) => ({
          id: v.id,
          sku: v.sku,
          enabled: v.enabled,
          attributes: Object.fromEntries(Object.entries(v.attrs).map(([aid, val]) => [attrById.get(aid)?.name ?? aid, val])),
          pricing: { regular: v.regular_price, sale: v.sale_price },
          inventory: { quantity: v.stock_quantity, status: v.stock_status },
          image: v.image ? h.imageUrl(v.image) : null,
          shipping: { weight: v.weight, length: v.length, width: v.width, height: v.height },
          barcode: v.barcode,
          description: v.description,
          invalidValues: opt.includeInvalidRaw ? v.invalid : undefined,
        })),
      })),
    };
    return { rows: [], columns: [], issues: [], failed: [], document: doc };
  },
};

export { formatNumber };
