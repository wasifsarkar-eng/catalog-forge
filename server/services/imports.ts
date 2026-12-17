// Excel / CSV import: parse, suggest a header → field mapping, then import in
// a background job through the same op engine the spreadsheet uses.

import Papa from 'papaparse';
import ExcelJS from 'exceljs';
import { db } from '../db';
import { PRODUCT_FIELDS, VARIATION_FIELDS, matchHeaderToField, splitList } from '../../shared/fields';
import { applyOps, type Op } from './ops';
import { loadCustomFields, loadProducts, loadVariations } from './catalog';
import { storage } from '../lib/storage';
import { registerJob } from '../lib/queue';
import { uuid } from '../lib/util';
import { logActivity } from '../lib/activity';

export interface ParsedSheet {
  headers: string[];
  rows: string[][];
}

function cellToString(v: ExcelJS.CellValue): string {
  if (v === null || v === undefined) return '';
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  if (typeof v === 'object') {
    const o = v as any;
    if ('richText' in o) return o.richText.map((t: any) => t.text).join('');
    if ('text' in o && typeof o.text === 'string') return o.text;
    if ('result' in o) return cellToString(o.result);
    if ('hyperlink' in o) return String(o.hyperlink);
    if ('error' in o) return '';
    return JSON.stringify(o);
  }
  return String(v);
}

export async function parseSpreadsheet(buf: Buffer, filename: string): Promise<ParsedSheet> {
  const lower = filename.toLowerCase();
  if (lower.endsWith('.xlsx') || lower.endsWith('.xlsm')) {
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(buf as any);
    const ws = wb.worksheets.find((w) => w.actualRowCount > 0) ?? wb.worksheets[0];
    if (!ws) return { headers: [], rows: [] };
    const all: string[][] = [];
    ws.eachRow({ includeEmpty: false }, (row) => {
      const vals: string[] = [];
      const count = Math.max(row.cellCount, ws.columnCount);
      for (let c = 1; c <= count; c++) vals.push(cellToString(row.getCell(c).value).trim());
      all.push(vals);
    });
    const headers = (all.shift() ?? []).map((h, i) => h || `Column ${i + 1}`);
    while (headers.length && /^Column \d+$/.test(headers[headers.length - 1]) && all.every((r) => !r[headers.length - 1])) headers.pop();
    return { headers, rows: all.map((r) => r.slice(0, headers.length)).filter((r) => r.some((c) => c !== '')) };
  }
  let text = buf.toString('utf8');
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  const parsed = Papa.parse<string[]>(text, { skipEmptyLines: 'greedy', delimiter: lower.endsWith('.tsv') ? '\t' : '' });
  const data = parsed.data as string[][];
  const headers = (data.shift() ?? []).map((h, i) => (h ?? '').trim() || `Column ${i + 1}`);
  return { headers, rows: data.map((r) => headers.map((_, i) => (r[i] ?? '').trim())) };
}

/** Targets: product field key, cf:<id>, parent_sku, vattr:<Name>, attrname:N, attrvalues:N, row_type, __new_cf, __ignore */
export function suggestMapping(headers: string[], customFields: { id: string; name: string }[]): Record<string, string> {
  const m: Record<string, string> = {};
  for (const h of headers) {
    const lh = h.trim().toLowerCase();
    let t: string | null = null;
    let mm: RegExpMatchArray | null;
    if ((mm = lh.match(/^attribute (\d+) name$/)) || (mm = lh.match(/^option(\d+) name$/))) t = `attrname:${mm[1]}`;
    else if ((mm = lh.match(/^attribute (\d+) value\(s\)$/)) || (mm = lh.match(/^attribute (\d+) values?$/)) || (mm = lh.match(/^option(\d+) value$/))) t = `attrvalues:${mm[1]}`;
    else if (['parent', 'parent sku', 'parent_sku', 'parent product sku'].includes(lh)) t = 'parent_sku';
    else if (['row type', 'row_type', 'item type'].includes(lh)) t = 'row_type';
    else if ((mm = lh.match(/^variation (.+)$/))) t = `vattr:${h.trim().slice(10)}`;
    else {
      const cf = customFields.find((c) => c.name.toLowerCase() === lh);
      if (cf) t = `cf:${cf.id}`;
      else t = matchHeaderToField(h, PRODUCT_FIELDS);
    }
    m[h] = t ?? '__ignore';
  }
  return m;
}

export const IMPORT_TARGETS = [
  ...PRODUCT_FIELDS.map((f) => ({ value: f.key, label: f.label, group: f.group })),
  { value: 'parent_sku', label: 'Parent SKU (row is a variation)', group: 'Variations' },
  { value: 'row_type', label: 'Row type (product / variation)', group: 'Variations' },
];

interface ImportOptions {
  mode: 'append' | 'upsert';
  skipEmpty: boolean;
}

export async function runImport(importId: string, progress: (p: unknown) => Promise<void>) {
  const job = (await db().query(`SELECT * FROM import_jobs WHERE id = $1`, [importId])).rows[0];
  if (!job) return { skipped: true };
  const projectId: string = job.project_id;
  await db().query(`UPDATE import_jobs SET status = 'running' WHERE id = $1`, [importId]);
  const opts: ImportOptions = { mode: job.options?.mode ?? 'upsert', skipEmpty: job.options?.skipEmpty !== false };
  const mapping: Record<string, string> = job.mapping ?? {};
  const report = { productsCreated: 0, productsUpdated: 0, variationsCreated: 0, variationsUpdated: 0, rowsSkipped: 0, errors: [] as { row: number; message: string }[] };
  try {
    const sheet = await parseSpreadsheet(await storage().get(job.file_key), job.file_name);
    const ctxBase = { projectId, userId: job.created_by, clientId: `import:${importId}` };

    // 1. Create requested custom fields
    const setupOps: Op[] = [];
    for (const [header, target] of Object.entries(mapping)) {
      if (target === '__new_cf') {
        const id = uuid();
        setupOps.push({ op: 'customField.upsert', id, name: header.slice(0, 120), fieldType: 'text' });
        mapping[header] = `cf:${id}`;
      }
    }
    if (setupOps.length) await db().tx((q) => applyOps({ ...ctxBase, q, batchId: uuid() }, setupOps));

    const existing = await loadProducts(db(), projectId);
    const bySku = new Map(existing.filter((p) => p.sku).map((p) => [p.sku.toLowerCase(), p]));
    const existingVars = await loadVariations(db(), projectId);
    const varBySku = new Map(existingVars.filter((v) => v.sku).map((v) => [v.sku.toLowerCase(), v]));
    const idx = Object.fromEntries(sheet.headers.map((h, i) => [h, i]));
    const productFieldKeys = new Set(PRODUCT_FIELDS.map((f) => f.key));
    const variationFieldKeys = new Set(VARIATION_FIELDS.filter((f) => !f.readOnly).map((f) => f.key));
    const cfs = new Set((await loadCustomFields(db(), projectId)).map((c) => `cf:${c.id}`));

    type PendingVar = { row: number; parentSku: string; values: Record<string, unknown>; attrs: Record<string, string> };
    const productOps: Op[] = [];
    const varRows: PendingVar[] = [];
    const newSkus = new Map<string, string>(); // sku -> product id created in this import

    sheet.rows.forEach((cells, r) => {
      const rowNo = r + 2;
      const values: Record<string, unknown> = {};
      const attrNames: Record<string, string> = {};
      const attrValues: Record<string, string> = {};
      const vattrs: Record<string, string> = {};
      let parentSku = '';
      let rowType = '';
      for (const [header, target] of Object.entries(mapping)) {
        if (!target || target === '__ignore' || idx[header] === undefined) continue;
        const cell = cells[idx[header]] ?? '';
        if (target === 'parent_sku') parentSku = cell;
        else if (target === 'row_type') rowType = cell.toLowerCase();
        else if (target.startsWith('attrname:')) attrNames[target.slice(9)] = cell;
        else if (target.startsWith('attrvalues:')) attrValues[target.slice(11)] = cell;
        else if (target.startsWith('vattr:')) {
          if (cell) vattrs[target.slice(6)] = cell;
        } else if (productFieldKeys.has(target) || cfs.has(target)) {
          if (cell === '' && opts.skipEmpty) continue;
          values[target] = cell;
        }
      }
      const isVariation = !!parentSku || rowType === 'variation';
      if (isVariation) {
        for (const k of Object.keys(attrNames)) if (attrNames[k] && attrValues[k]) vattrs[attrNames[k]] = attrValues[k];
        if (!parentSku) {
          report.errors.push({ row: rowNo, message: 'Variation row has no parent SKU' });
          return;
        }
        varRows.push({ row: rowNo, parentSku, values, attrs: vattrs });
        return;
      }
      const attrPairs = Object.keys(attrNames).filter((k) => attrNames[k]).map((k) => `${attrNames[k]}: ${splitList(attrValues[k] ?? '').join(', ')}`);
      if (attrPairs.length && values.attributes === undefined) values.attributes = attrPairs.join('; ');
      if (Object.keys(values).length === 0) {
        report.rowsSkipped++;
        return;
      }
      const sku = String(values.sku ?? '').trim();
      const match = sku && opts.mode === 'upsert' ? bySku.get(sku.toLowerCase()) : undefined;
      if (match) {
        const changes: Record<string, { value: unknown }> = {};
        for (const [k, v] of Object.entries(values)) changes[k] = { value: v };
        productOps.push({ op: 'product.update', id: match.id, changes, force: true });
        report.productsUpdated++;
      } else {
        const id = uuid();
        productOps.push({ op: 'product.create', id, values });
        if (sku) newSkus.set(sku.toLowerCase(), id);
        report.productsCreated++;
      }
    });

    const total = productOps.length + varRows.length;
    let done = 0;
    for (let i = 0; i < productOps.length; i += 500) {
      const chunk = productOps.slice(i, i + 500);
      const { results } = await db().tx((q) => applyOps({ ...ctxBase, q, batchId: uuid() }, chunk));
      results.forEach((res, j) => {
        if (!res.ok) report.errors.push({ row: -1, message: `${(chunk[j] as any).values?.sku ?? (chunk[j] as any).id}: ${res.error ?? 'conflict'}` });
      });
      done += chunk.length;
      await progress({ done, total });
    }

    // Variations: resolve parents, ensure parent attributes include the values
    if (varRows.length) {
      const all = await loadProducts(db(), projectId);
      const parentBySku = new Map(all.filter((p) => p.sku).map((p) => [p.sku.toLowerCase(), p]));
      const parentAttrs = new Map<string, Map<string, Set<string>>>();
      const varOps: Op[] = [];
      for (const vr of varRows) {
        const parent = parentBySku.get(vr.parentSku.toLowerCase());
        if (!parent) {
          report.errors.push({ row: vr.row, message: `Parent SKU "${vr.parentSku}" not found` });
          continue;
        }
        const pa = parentAttrs.get(parent.id) ?? new Map<string, Set<string>>();
        for (const [n, v] of Object.entries(vr.attrs)) pa.set(n, (pa.get(n) ?? new Set()).add(v));
        parentAttrs.set(parent.id, pa);
      }
      // Update parent products: variable type + variation attributes
      const parentOps: Op[] = [];
      for (const [pid, attrs] of parentAttrs) {
        const p = all.find((x) => x.id === pid)!;
        const merged = p.attributes.map((a) => ({ ...a }));
        for (const [name, vals] of attrs) {
          const ex = merged.find((a) => a.name.toLowerCase() === name.toLowerCase());
          if (ex) {
            ex.variation = true;
            for (const v of vals) if (!ex.values.some((x) => x.toLowerCase() === v.toLowerCase())) ex.values.push(v);
          } else merged.push({ attributeId: '', name, values: [...vals], variation: true, visible: true });
        }
        parentOps.push({ op: 'product.update', id: pid, changes: { product_type: { value: 'variable' }, attributes: { value: merged } }, force: true });
      }
      if (parentOps.length) await db().tx((q) => applyOps({ ...ctxBase, q, batchId: uuid() }, parentOps));
      const refreshed = await loadProducts(db(), projectId, { ids: [...parentAttrs.keys()] });
      const attrIdByParent = new Map(refreshed.map((p) => [p.id, new Map(p.attributes.map((a) => [a.name.toLowerCase(), a.attributeId]))]));
      for (const vr of varRows) {
        const parent = parentBySku.get(vr.parentSku.toLowerCase());
        if (!parent) continue;
        const values: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(vr.values)) {
          const key = k === 'featured_image' ? 'image' : k;
          if (variationFieldKeys.has(key)) values[key] = v;
        }
        const ids = attrIdByParent.get(parent.id)!;
        for (const [n, v] of Object.entries(vr.attrs)) {
          const aid = ids.get(n.toLowerCase());
          if (aid) values[`attr:${aid}`] = v;
        }
        const sku = String(values.sku ?? '').toLowerCase();
        const existingVar = sku && opts.mode === 'upsert' ? varBySku.get(sku) : undefined;
        if (existingVar) {
          const changes: Record<string, { value: unknown }> = {};
          for (const [k, v] of Object.entries(values)) changes[k] = { value: v };
          varOps.push({ op: 'variation.update', id: existingVar.id, changes, force: true });
          report.variationsUpdated++;
        } else {
          varOps.push({ op: 'variation.create', id: uuid(), productId: parent.id, values });
          report.variationsCreated++;
        }
      }
      for (let i = 0; i < varOps.length; i += 1000) {
        const chunk = varOps.slice(i, i + 1000);
        const { results } = await db().tx((q) => applyOps({ ...ctxBase, q, batchId: uuid() }, chunk));
        results.forEach((res) => {
          if (!res.ok) report.errors.push({ row: -1, message: res.error ?? 'conflict' });
        });
        done += chunk.length;
        await progress({ done, total });
      }
    }
    report.errors = report.errors.slice(0, 1000);
    await db().query(`UPDATE import_jobs SET status = 'completed', row_count = $2, report = $3::jsonb, finished_at = now() WHERE id = $1`, [importId, sheet.rows.length, report]);
    await logActivity({ projectId, userId: job.created_by, action: 'import.completed', entityType: 'import', entityId: importId, details: { ...report, errors: report.errors.length } });
    return report;
  } catch (e: any) {
    await db().query(`UPDATE import_jobs SET status = 'failed', error = $2, report = $3::jsonb, finished_at = now() WHERE id = $1`, [importId, String(e?.message || e), report]);
    throw e;
  }
}

registerJob('import.run', async ({ importId }, ctx) => runImport(importId, ctx.progress));
