import type { ReactNode } from 'react';
import { ImageIcon } from 'lucide-react';
import { PRODUCT_FIELDS, VARIATION_FIELDS, customFieldDef, formatNumber, optionLabel, type FieldDef } from '@shared/fields';
import type { ProjectStore } from '../store/projectStore';
import type { GridColumn } from './DataGrid';
import type { ProductRow, VariationRow } from '../store/types';

export function editorFor(def: FieldDef): GridColumn['editor'] {
  if (def.readOnly) return 'none';
  if (def.type === 'boolean') return 'boolean';
  if (def.type === 'enum') return 'select';
  if (def.type === 'longtext') return 'longtext';
  return 'text';
}

function Thumb({ url, size = 22 }: { url: string | null | undefined; size?: number }) {
  if (!url) return <span className="inline-flex items-center justify-center rounded bg-muted text-fg-subtle shrink-0" style={{ width: size, height: size }}><ImageIcon className="size-3" /></span>;
  return <img src={url} alt="" loading="lazy" className="rounded object-cover bg-muted shrink-0" style={{ width: size, height: size }} />;
}

export function MediaCell({ store, ids, invalid }: { store: ProjectStore; ids: string[]; invalid?: string }): ReactNode {
  if (!ids.length && invalid) return <span className="cf-text text-danger">{invalid}</span>;
  if (!ids.length) return <span className="cf-text text-fg-subtle"> </span>;
  const first = store.media.get(ids[0]);
  return (
    <span className="flex items-center gap-1.5 min-w-0 flex-1">
      {ids.slice(0, 3).map((id) => (
        <Thumb key={id} url={store.media.get(id)?.thumbUrl} />
      ))}
      <span className="cf-text text-fg-muted text-xs">{ids.length > 1 ? `${ids.length} images` : (first?.filename ?? '')}</span>
      {invalid && <span className="text-danger text-xs truncate">+ {invalid}</span>}
    </span>
  );
}

function textFor(store: ProjectStore, def: FieldDef, value: unknown, p?: ProductRow): string {
  // Derived from category_id, so there is no raw value to check
  if (def.type === 'category') return p ? (store.categoryPath(p.category_id)[0]?.name ?? '') : '';
  if (def.type === 'subcategory') return p ? store.categoryPath(p.category_id).slice(1).map((c) => c.name).join(' > ') : '';
  if (value === null || value === undefined) return '';
  switch (def.type) {
    case 'money':
    case 'number':
    case 'integer':
      return typeof value === 'number' ? formatNumber(value, def.type) : String(value);
    case 'boolean':
      return value === true ? 'yes' : value === false ? 'no' : '';
    case 'enum':
      return optionLabel(def, value);
    case 'tags':
    case 'skulist':
      return (value as string[]).join(', ');
    case 'image':
      return store.media.get(value as string)?.filename ?? '';
    case 'images':
      return (value as string[]).map((id) => store.media.get(id)?.filename ?? '').filter(Boolean).join(', ');
    case 'attributes':
      return (value as ProductRow['attributes']).map((a) => `${store.attrName(a.attributeId) || a.name}: ${a.values.join(', ')}`).join('; ');
    default:
      return String(value);
  }
}

export interface ColumnHooks {
  openImage?: (rowId: string, field: string) => void;
  openAttributes?: (rowId: string) => void;
}

/** All product fields (built-in + custom) in project layout order. */
export function productFieldDefs(store: ProjectStore): (FieldDef & { label: string; hidden?: boolean })[] {
  const custom = [...store.customFields.values()].sort((a, b) => a.position - b.position).map(customFieldDef);
  const all = [...PRODUCT_FIELDS, ...custom];
  const byKey = new Map(all.map((f) => [f.key, f]));
  const layout = store.project.settings.columns?.products ?? [];
  const out: (FieldDef & { label: string; hidden?: boolean })[] = [];
  const seen = new Set<string>();
  for (const l of layout) {
    const f = byKey.get(l.key);
    if (!f || seen.has(l.key)) continue;
    seen.add(l.key);
    out.push({ ...f, label: l.label || f.label, hidden: l.hidden });
  }
  // Fields not in the saved layout (new custom fields, or no layout yet) are appended
  for (const f of all) if (!seen.has(f.key)) out.push({ ...f, hidden: layout.length > 0 && !f.key.startsWith('cf:') ? true : false });
  return out;
}

export function buildProductColumns(store: ProjectStore, hooks: ColumnHooks, opts: { hidden?: string[]; widths?: Record<string, number> } = {}): GridColumn[] {
  const required = new Set(store.completionConfig().requiredFields);
  const hiddenUser = new Set(opts.hidden ?? []);
  const get = (id: string) => store.products.get(id)!;
  return productFieldDefs(store)
    .filter((f) => !f.hidden && !hiddenUser.has(f.key))
    .map((def): GridColumn => {
      const key = def.key;
      const isCf = key.startsWith('cf:');
      const raw = (id: string) => (isCf ? get(id)?.custom[key.slice(3)] : (get(id) as any)?.[key]);
      const getText = (id: string) => {
        const p = get(id);
        if (!p) return '';
        const inv = p.invalid[key];
        if (inv && def.type !== 'images') return inv;
        return textFor(store, def, raw(id), p);
      };
      const col: GridColumn = {
        key,
        title: def.label,
        width: opts.widths?.[key] ?? def.width,
        required: required.has(key) || (key === 'category' && required.has('category_id')),
        align: ['money', 'number', 'integer'].includes(def.type) ? 'right' : undefined,
        options: def.options?.map((o) => ({ value: o.value, label: o.label })),
        editor: editorFor(def),
        getText,
        getBool: def.type === 'boolean' ? (id) => (raw(id) as boolean | null) ?? null : undefined,
        description: def.description,
      };
      if (def.type === 'image' || def.type === 'images') {
        col.render = (id) => {
          const p = get(id);
          if (!p) return null;
          const ids = def.type === 'image' ? (p.featured_image ? [p.featured_image] : []) : p.gallery_images;
          return <MediaCell store={store} ids={ids} invalid={p.invalid[key]} />;
        };
        if (hooks.openImage) col.onOpen = (id) => hooks.openImage!(id, key);
      }
      if (def.type === 'attributes' && hooks.openAttributes) col.onOpen = (id) => hooks.openAttributes!(id);
      if (def.type === 'tags')
        col.render = (id) => {
          const tags = get(id)?.tags ?? [];
          return (
            <span className="flex gap-1 min-w-0 overflow-hidden">
              {tags.map((t) => (
                <span key={t} className="rounded bg-muted px-1.5 text-xs leading-5 whitespace-nowrap">
                  {t}
                </span>
              ))}
            </span>
          );
        };
      return col;
    });
}

export function variationAttributeIds(store: ProjectStore): string[] {
  const ids = new Set<string>();
  for (const p of store.products.values()) if (p.product_type === 'variable') for (const a of p.attributes) if (a.variation) ids.add(a.attributeId);
  for (const v of store.variations.values()) for (const k of Object.keys(v.attrs)) ids.add(k);
  return [...ids].filter((id) => store.attributes.has(id)).sort((a, b) => (store.attributes.get(a)!.position ?? 0) - (store.attributes.get(b)!.position ?? 0));
}

export function buildVariationColumns(store: ProjectStore, hooks: { openImage?: (rowId: string) => void }, opts: { hidden?: string[]; widths?: Record<string, number> } = {}): GridColumn[] {
  const required = new Set(store.completionConfig().variationRequiredFields);
  const hidden = new Set(opts.hidden ?? []);
  const v = (id: string) => store.variations.get(id)!;
  const parent = (id: string) => store.products.get(v(id)?.productId);
  const cols: GridColumn[] = [];
  const base = VARIATION_FIELDS;
  const attrIds = variationAttributeIds(store);
  for (const def of base) {
    if (hidden.has(def.key)) continue;
    const key = def.key;
    if (key === 'sku') {
      // attribute columns go right after the parent / enabled columns
      for (const aid of attrIds) {
        const k = `attr:${aid}`;
        if (hidden.has(k)) continue;
        const a = store.attributes.get(aid)!;
        cols.push({
          key: k,
          title: a.name,
          width: opts.widths?.[k] ?? 110,
          required: true,
          editor: 'select',
          options: a.terms.map((t) => ({ value: t, label: t })),
          getText: (id) => v(id)?.attrs[aid] ?? '',
        });
      }
    }
    const col: GridColumn = {
      key,
      title: def.label,
      width: opts.widths?.[key] ?? def.width,
      required: required.has(key),
      readOnly: def.readOnly,
      align: ['money', 'number', 'integer'].includes(def.type) ? 'right' : undefined,
      options: def.options?.map((o) => ({ value: o.value, label: o.label })),
      editor: editorFor(def),
      getText: (id) => {
        const row = v(id);
        if (!row) return '';
        if (key === 'parent_sku') return parent(id)?.sku ?? '';
        if (key === 'parent_name') return parent(id)?.name ?? '';
        const inv = row.invalid[key];
        if (inv) return inv;
        return textFor(store, def, (row as any)[key]);
      },
      getBool: def.type === 'boolean' ? (id) => (v(id) as any)?.[key] ?? null : undefined,
    };
    if (def.type === 'image') {
      col.render = (id) => {
        const row = v(id);
        return row ? <MediaCell store={store} ids={row.image ? [row.image] : []} invalid={row.invalid.image} /> : null;
      };
      if (hooks.openImage) col.onOpen = hooks.openImage;
    }
    cols.push(col);
  }
  return cols;
}

/** Validation lookup for grid cells. Attribute errors on the product show on the Attributes column. */
export function issueLookup(store: ProjectStore) {
  const { validation } = store.validation();
  return (rowId: string, key: string) => {
    const k = key === 'category_id' ? 'category' : key;
    const list = validation.byCell.get(`${rowId}|${k}`);
    if (key === 'name' || key === 'sku' || key === 'parent_sku') {
      const row = validation.byCell.get(`${rowId}|_row`);
      if (row) return [...(list ?? []), ...row];
    }
    return list;
  };
}

export type { ProductRow, VariationRow };
