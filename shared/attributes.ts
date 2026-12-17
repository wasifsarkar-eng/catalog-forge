// Text representation of product attributes used by the spreadsheet's
// "Attributes" column:  "Size: S, M, L; Color: Black, White"
// and variation-combination helpers shared by client and server.

import type { ProductAttr } from './types';

export interface ParsedAttr {
  name: string;
  values: string[];
}

export function formatAttributes(attrs: ProductAttr[]): string {
  return attrs
    .filter((a) => a.name)
    .map((a) => `${a.name}: ${a.values.join(', ')}`)
    .join('; ');
}

export function parseAttributesText(text: string): { attrs: ParsedAttr[]; error?: string } {
  const s = (text ?? '').trim();
  if (!s) return { attrs: [] };
  const groups = s.split(/[;\n]/).map((g) => g.trim()).filter(Boolean);
  const out: ParsedAttr[] = [];
  const seen = new Set<string>();
  for (const g of groups) {
    const idx = g.indexOf(':') >= 0 ? g.indexOf(':') : g.indexOf('=');
    if (idx <= 0) return { attrs: out, error: `"${g}" is not in "Name: value1, value2" format` };
    const name = g.slice(0, idx).trim();
    const valuesRaw = g.slice(idx + 1);
    const values: string[] = [];
    const vseen = new Set<string>();
    for (const v of valuesRaw.split(/[,|]/)) {
      const t = v.trim();
      if (!t || vseen.has(t.toLowerCase())) continue;
      vseen.add(t.toLowerCase());
      values.push(t);
    }
    if (!name) return { attrs: out, error: 'Attribute name is missing' };
    if (seen.has(name.toLowerCase())) continue;
    seen.add(name.toLowerCase());
    out.push({ name, values });
  }
  return { attrs: out };
}

/** Cartesian product of variation attribute values. */
export function cartesian(attrs: { attributeId: string; values: string[] }[]): Record<string, string>[] {
  const usable = attrs.filter((a) => a.values.length > 0);
  if (usable.length === 0) return [];
  let combos: Record<string, string>[] = [{}];
  for (const a of usable) {
    const next: Record<string, string>[] = [];
    for (const c of combos) for (const v of a.values) next.push({ ...c, [a.attributeId]: v });
    combos = next;
  }
  return combos;
}

export function comboKey(attrs: Record<string, string>, attributeIds?: string[]): string {
  const ids = (attributeIds ?? Object.keys(attrs)).slice().sort();
  return ids.map((id) => `${id}=${(attrs[id] ?? '').trim().toLowerCase()}`).join('|');
}

export function variationSku(parentSku: string, values: string[]): string {
  const parts = values.map((v) =>
    v
      .normalize('NFKD')
      .replace(/[̀-ͯ]/g, '')
      .toUpperCase()
      .replace(/[^A-Z0-9]+/g, '')
      .slice(0, 12),
  );
  return [parentSku || 'VAR', ...parts.filter(Boolean)].join('-');
}

export const MAX_COMBINATIONS = 2000;
