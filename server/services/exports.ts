// Export engine: loads + orders the catalog, runs the platform adapter, applies
// the profile's column mapping and produces CSV / XLSX / JSON plus a report.

import ExcelJS from 'exceljs';
import { db, type Q } from '../db';
import { PRODUCT_FIELD_MAP, VARIATION_FIELD_MAP, optionLabel, slugify } from '../../shared/fields';
import { formatAttributes } from '../../shared/attributes';
import type { ProjectSettings } from '../../shared/types';
import { loadCatalog } from './catalog';
import { evaluateCatalog } from './stats';
import { getExporter } from '../exporters/registry';
import { makeHelpers, cfValue } from '../exporters/helpers';
import { DEFAULT_EXPORT_OPTIONS, type ExportCatalog, type ExportHelpers, type ExportIssue, type ExportOptions, type ExportRow, type FailedRecord, type ProfileColumn } from '../exporters/types';
import { toCsv } from '../lib/csv';
import { storage } from '../lib/storage';
import { registerJob } from '../lib/queue';
import { notify } from '../lib/notify';
import { logActivity } from '../lib/activity';

export interface ProfileConfig {
  options?: Partial<ExportOptions>;
  columns?: ProfileColumn[];
}

export async function buildExportCatalog(q: Q, projectId: string, opt: ExportOptions) {
  const project = (await q.query(`SELECT name, settings FROM projects WHERE id = $1`, [projectId])).rows[0];
  const settings: ProjectSettings = project?.settings ?? {};
  const full = await loadCatalog(q, projectId);
  let products = full.products;
  if (opt.statusFilter.length) products = products.filter((p) => opt.statusFilter.includes(p.status || 'draft'));
  if (opt.collectionId) {
    const c = full.collections.find((x) => x.id === opt.collectionId);
    const ids = new Set(c?.productIds ?? []);
    products = products.filter((p) => ids.has(p.id));
  }
  if (opt.productIds?.length) {
    const ids = new Set(opt.productIds);
    products = products.filter((p) => ids.has(p.id));
  }
  const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
  const sorters: Record<ExportOptions['ordering'], (a: any, b: any) => number> = {
    sheet: (a, b) => a.sheetPosition - b.sheetPosition,
    manual: (a, b) => a.manualPosition - b.manualPosition,
    name: (a, b) => collator.compare(a.name, b.name),
    sku: (a, b) => collator.compare(a.sku, b.sku),
    price: (a, b) => (a.regular_price ?? Infinity) - (b.regular_price ?? Infinity),
    created: (a, b) => String(a.createdAt).localeCompare(String(b.createdAt)),
  };
  products = [...products].sort(sorters[opt.ordering] ?? sorters.sheet);
  const variationsByProduct = new Map<string, typeof full.variations>();
  for (const v of full.variations) variationsByProduct.set(v.productId, [...(variationsByProduct.get(v.productId) ?? []), v]);
  for (const list of variationsByProduct.values()) list.sort((a, b) => a.position - b.position);
  const cat: ExportCatalog = {
    projectName: project?.name ?? 'catalog',
    products,
    variationsByProduct,
    categories: new Map(full.categories.map((c) => [c.id, c])),
    attributes: new Map(full.attributes.map((a) => [a.id, a])),
    customFields: full.customFields,
    media: new Map(full.media.map((m) => [m.id, m])),
    collections: full.collections,
    productBySku: new Map(full.products.filter((p) => p.sku).map((p) => [p.sku.toLowerCase(), p])),
    weightUnit: settings.weightUnit ?? 'kg',
    dimensionUnit: settings.dimensionUnit ?? 'cm',
    defaultCurrency: settings.defaultCurrency ?? '',
  };
  return { cat, full, settings };
}

const indexCache = new WeakMap<ExportCatalog, { products: Map<string, any>; variations: Map<string, any> }>();
function indexOf(cat: ExportCatalog) {
  let idx = indexCache.get(cat);
  if (!idx) {
    idx = { products: new Map(cat.products.map((p) => [p.id, p])), variations: new Map([...cat.variationsByProduct.values()].flat().map((v) => [v.id, v])) };
    indexCache.set(cat, idx);
  }
  return idx;
}

function fieldValue(row: ExportRow, key: string, cat: ExportCatalog, h: ExportHelpers, opt: ExportOptions): string {
  if (row.__kind === 'image') return '';
  const idx = indexOf(cat);
  const p = idx.products.get(row.__p);
  if (!p) return '';
  const v = row.__v ? idx.variations.get(row.__v) : null;
  if (key.startsWith('cf:')) return cfValue(p, key.slice(3), opt);
  if (v && VARIATION_FIELD_MAP.has(key) && !VARIATION_FIELD_MAP.get(key)!.readOnly) {
    const vv = (v as any)[key === 'featured_image' ? 'image' : key];
    if (vv !== null && vv !== undefined && vv !== '') {
      const def = VARIATION_FIELD_MAP.get(key)!;
      if (def.type === 'image') return h.imageUrl(vv);
      if (typeof vv === 'number') return def.type === 'money' ? h.money(vv) : h.number(vv);
      if (typeof vv === 'boolean') return vv ? 'yes' : 'no';
      return def.type === 'enum' ? optionLabel(def, vv) : String(vv);
    }
  }
  const def = PRODUCT_FIELD_MAP.get(key);
  if (!def) return '';
  if (p.invalid?.[key] && opt.includeInvalidRaw) return p.invalid[key];
  const val = (p as any)[key];
  switch (def.type) {
    case 'category':
      return h.categoryPath(p.category_id)[0] ?? '';
    case 'subcategory':
      return h.categoryPath(p.category_id).slice(1).join(' > ');
    case 'image':
      return h.imageUrl(p.featured_image);
    case 'images':
      return p.gallery_images.map((m: string) => h.imageUrl(m)).join(', ');
    case 'tags':
    case 'skulist':
      return (val as string[]).join(', ');
    case 'attributes':
      return formatAttributes(p.attributes);
    case 'money':
      return h.money(val);
    case 'number':
    case 'integer':
      return h.number(val);
    case 'boolean':
      return val === null ? '' : val ? 'yes' : 'no';
    case 'enum':
      return optionLabel(def, val);
    default:
      return val ?? '';
  }
}

export interface ExportOutput {
  headers: string[];
  rows: Record<string, string>[];
  issues: ExportIssue[];
  failed: FailedRecord[];
  document?: unknown;
  extraSheets?: { name: string; headers: string[]; rows: Record<string, unknown>[] }[];
  stats: { products: number; variations: number; rows: number; images: number };
  format: 'csv' | 'xlsx' | 'json';
}

export async function performExport(q: Q, projectId: string, platform: string, config: ProfileConfig): Promise<ExportOutput> {
  const exporter = getExporter(platform);
  if (!exporter) throw new Error(`Unknown export platform "${platform}"`);
  const opt: ExportOptions = { ...DEFAULT_EXPORT_OPTIONS, ...exporter.defaults, ...(config.options ?? {}) };
  if (!config.options?.ordering) {
    const projectOrdering = await settings0(q, projectId);
    if (projectOrdering) opt.ordering = projectOrdering as ExportOptions['ordering'];
  }
  const { cat, settings } = await buildExportCatalog(q, projectId, opt);
  const h = makeHelpers(cat, opt);
  const built = exporter.build(cat, opt, h);

  // Readiness: include the shared validation results for exported products
  const { validation } = evaluateCatalog(
    { products: cat.products, variations: [...cat.variationsByProduct.values()].flat(), categories: [...cat.categories.values()], attributes: [...cat.attributes.values()], customFields: cat.customFields, media: [...cat.media.values()], collections: cat.collections },
    settings,
  );
  const skuOf = new Map(cat.products.map((p) => [p.id, p.sku]));
  const varSku = new Map([...cat.variationsByProduct.values()].flat().map((v) => [v.id, { sku: v.sku, productId: v.productId }]));
  const validationIssues: ExportIssue[] = validation.issues
    .filter((i) => i.severity === 'error')
    .slice(0, 5000)
    .map((i) =>
      i.entity === 'product'
        ? { severity: 'error' as const, productId: i.id, sku: skuOf.get(i.id), message: `[validation] ${i.message}` }
        : { severity: 'error' as const, productId: varSku.get(i.id)?.productId, variationId: i.id, sku: varSku.get(i.id)?.sku, message: `[validation] ${i.message}` },
    );

  const stats = {
    products: cat.products.length - new Set(built.failed.filter((f) => !f.variationId).map((f) => f.productId)).size,
    variations: built.rows.filter((r) => r.__kind === 'variation' || (r.__kind === 'product' && r.__v)).length,
    rows: built.rows.length,
    images: cat.products.reduce((n, p) => n + h.imagesOf(p).length, 0),
  };
  if (exporter.format === 'json') {
    return { headers: [], rows: [], issues: [...built.issues, ...validationIssues], failed: built.failed, document: built.document, stats, format: 'json' };
  }

  // Column mapping (profile) — unknown/new adapter columns are appended so nothing is silently dropped
  let mapping: ProfileColumn[] = built.columns.map((c) => ({ source: c.id, header: c.header, include: true }));
  if (exporter.supportsMapping && config.columns?.length) {
    const known = new Set(config.columns.map((c) => c.source));
    mapping = [...config.columns, ...built.columns.filter((c) => !known.has(c.id)).map((c) => ({ source: c.id, header: c.header, include: true }))];
  }
  const included = mapping.filter((m) => m.include);
  const headers: string[] = [];
  const usedHeaders = new Map<string, number>();
  for (const m of included) {
    let hdr = m.header || m.source;
    const n = usedHeaders.get(hdr) ?? 0;
    usedHeaders.set(hdr, n + 1);
    if (n) hdr = `${hdr} (${n + 1})`;
    headers.push(hdr);
  }
  const rows = built.rows.map((r) => {
    const out: Record<string, string> = {};
    included.forEach((m, i) => {
      let v: unknown;
      if (m.source.startsWith('field:')) v = fieldValue(r, m.source.slice(6), cat, h, opt);
      else if (m.source.startsWith('cf:') && !(m.source in r)) v = r.__kind === 'image' ? '' : fieldValue(r, m.source, cat, h, opt);
      else if (m.source.startsWith('const:')) v = r.__kind === 'image' ? '' : m.source.slice(6);
      else v = r[m.source];
      out[headers[i]] = v === null || v === undefined ? '' : String(v);
    });
    return out;
  });
  return { headers, rows, issues: [...built.issues, ...validationIssues], failed: built.failed, extraSheets: built.extraSheets, stats, format: exporter.format };
}

// project-level default ordering
async function settings0(q: Q, projectId: string) {
  const r = await q.query(`SELECT settings->>'exportOrdering' AS o FROM projects WHERE id = $1`, [projectId]);
  return r.rows[0]?.o || null;
}

export async function renderExportFile(out: ExportOutput, projectName: string, platform: string, delimiter: string) {
  const stamp = new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-');
  const base = `${slugify(projectName) || 'catalog'}-${platform}-${stamp}`;
  if (out.format === 'json') {
    return { buffer: Buffer.from(JSON.stringify(out.document, null, 2)), fileName: `${base}.json`, contentType: 'application/json' };
  }
  if (out.format === 'xlsx') {
    const wb = new ExcelJS.Workbook();
    wb.creator = 'Catalog Forge';
    const addSheet = (name: string, headers: string[], rows: Record<string, unknown>[]) => {
      const ws = wb.addWorksheet(name.slice(0, 31), { views: [{ state: 'frozen', ySplit: 1 }] });
      ws.columns = headers.map((h) => ({ header: h, key: h, width: Math.min(50, Math.max(10, h.length + 2)) }));
      ws.getRow(1).font = { bold: true };
      for (const r of rows) ws.addRow(headers.map((h) => r[h] ?? ''));
    };
    addSheet('Products', out.headers, out.rows);
    for (const s of out.extraSheets ?? []) if (s.headers.length) addSheet(s.name, s.headers, s.rows);
    return { buffer: Buffer.from(await wb.xlsx.writeBuffer()), fileName: `${base}.xlsx`, contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' };
  }
  return { buffer: Buffer.from(toCsv(out.headers, out.rows, { delimiter })), fileName: `${base}.csv`, contentType: 'text/csv; charset=utf-8' };
}

export function buildReport(out: ExportOutput, extra: Record<string, unknown>) {
  const errors = out.issues.filter((i) => i.severity === 'error').length;
  return {
    ...extra,
    generatedAt: new Date().toISOString(),
    stats: out.stats,
    errorCount: errors,
    warningCount: out.issues.length - errors,
    failedCount: out.failed.length,
    failedRecords: out.failed.slice(0, 5000),
    issues: out.issues.slice(0, 5000),
  };
}

registerJob('export.run', async ({ exportJobId }) => {
  const job = (await db().query(`SELECT e.*, p.name AS project_name, p.status AS project_status, p.org_id FROM export_jobs e JOIN projects p ON p.id = e.project_id WHERE e.id = $1`, [exportJobId]))
    .rows[0];
  if (!job) return { skipped: true };
  await db().query(`UPDATE export_jobs SET status = 'running', started_at = now() WHERE id = $1`, [exportJobId]);
  const started = Date.now();
  try {
    const out = await performExport(db(), job.project_id, job.platform, job.config ?? {});
    const delimiter = job.config?.options?.delimiter ?? ',';
    const file = await renderExportFile(out, job.project_name, job.platform, delimiter);
    const key = `projects/${job.project_id}/exports/${exportJobId}/${file.fileName}`;
    await storage().put(key, file.buffer, file.contentType);
    const report = buildReport(out, { platform: job.platform, profileName: job.profile_name, fileName: file.fileName, bytes: file.buffer.length, durationMs: Date.now() - started });
    await db().query(
      `UPDATE export_jobs SET status = 'completed', file_key = $2, file_name = $3, row_count = $4, report = $5::jsonb, finished_at = now() WHERE id = $1`,
      [exportJobId, key, file.fileName, out.stats.rows, report],
    );
    await db().query(
      `UPDATE projects SET export_status = 'exported', status = CASE WHEN status = 'approved' THEN 'exported' ELSE status END, updated_at = now() WHERE id = $1`,
      [job.project_id],
    );
    await logActivity({ orgId: job.org_id, projectId: job.project_id, userId: job.created_by, action: 'export.completed', entityType: 'export', entityId: exportJobId, details: { platform: job.platform, rows: out.stats.rows, failed: out.failed.length } });
    if (job.created_by)
      await notify({ userIds: [job.created_by], projectId: job.project_id, type: 'export.completed', title: `Export ready: ${job.project_name} (${job.platform})`, body: `${out.stats.rows} rows, ${out.failed.length} failed records.`, link: `/projects/${job.project_id}/export`, email: false });
    return { rows: out.stats.rows };
  } catch (e: any) {
    await db().query(`UPDATE export_jobs SET status = 'failed', error = $2, finished_at = now() WHERE id = $1`, [exportJobId, String(e?.message || e)]);
    throw e;
  }
});
