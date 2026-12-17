import type { ProjectStore } from '../../store/projectStore';
import type { GridColumn } from '../../grid/DataGrid';
import { PRODUCT_FIELD_MAP } from '@shared/fields';
import { productFieldFilled } from '@shared/validation';

export interface ProductViewState {
  search: string;
  quick: string; // all | errors | warnings | incomplete | complete | comments | missing:<field> | issue:<code>
  type: string;
  category: string;
  status: string;
  collection: string;
  sort: { key: string; dir: 'asc' | 'desc' } | null;
  hidden: string[];
  widths: Record<string, number>;
  frozen: number;
  colFilters: Record<string, string>;
}

export const DEFAULT_PRODUCT_VIEW: ProductViewState = {
  search: '',
  quick: 'all',
  type: '',
  category: '',
  status: '',
  collection: '',
  sort: null,
  hidden: [],
  widths: {},
  frozen: 2,
  colFilters: {},
};

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

export function isFiltered(vs: ProductViewState) {
  return !!(vs.search || vs.quick !== 'all' || vs.type || vs.category || vs.status || vs.collection || Object.values(vs.colFilters).some(Boolean));
}

export function filterProducts(store: ProjectStore, vs: ProductViewState, columns: GridColumn[], order: 'sheet' | 'manual' = 'sheet'): string[] {
  let ids = order === 'sheet' ? store.sheetOrder() : store.manualOrder();
  const { validation, completion } = store.validation();
  const cats = new Map([...store.categories.values()].map((c) => [c.id, c]));
  if (vs.quick && vs.quick !== 'all') {
    const q = vs.quick;
    if (q === 'errors') ids = ids.filter((id) => completion.perProduct.get(id)?.errors);
    else if (q === 'warnings') ids = ids.filter((id) => (validation.byEntity.get(id) ?? []).some((i) => i.severity === 'warning'));
    else if (q === 'incomplete') ids = ids.filter((id) => !completion.perProduct.get(id)?.complete);
    else if (q === 'complete') ids = ids.filter((id) => completion.perProduct.get(id)?.complete);
    else if (q === 'comments') ids = ids.filter((id) => store.commentIndex.some((c) => c.productId === id && c.open > 0));
    else if (q.startsWith('missing:')) {
      const f = q.slice(8);
      if (f === 'variations' || f === 'variation_fields' || f.startsWith('attribute:')) ids = ids.filter((id) => completion.perProduct.get(id)?.missing.includes(f));
      else ids = ids.filter((id) => !productFieldFilled(store.products.get(id)!, f, cats));
    } else if (q.startsWith('issue:')) {
      const code = q.slice(6);
      const varParent = new Map([...store.variations.values()].map((v) => [v.id, v.productId]));
      const set = new Set<string>();
      for (const i of validation.issues) if (i.code === code) set.add(i.entity === 'product' ? i.id : (varParent.get(i.id) ?? ''));
      ids = ids.filter((id) => set.has(id));
    }
  }
  if (vs.type) ids = ids.filter((id) => store.products.get(id)!.product_type === vs.type);
  if (vs.status) ids = ids.filter((id) => (store.products.get(id)!.status || 'draft') === vs.status);
  if (vs.category) {
    if (vs.category === '__none') ids = ids.filter((id) => !store.products.get(id)!.category_id);
    else {
      const sub = new Set([vs.category]);
      let grew = true;
      while (grew) {
        grew = false;
        for (const c of store.categories.values()) if (c.parentId && sub.has(c.parentId) && !sub.has(c.id)) (sub.add(c.id), (grew = true));
      }
      ids = ids.filter((id) => {
        const c = store.products.get(id)!.category_id;
        return !!c && sub.has(c);
      });
    }
  }
  if (vs.collection) {
    const c = store.collections.get(vs.collection);
    const set = new Set(c?.productIds ?? []);
    ids = ids.filter((id) => set.has(id));
  }
  const colMap = new Map(columns.map((c) => [c.key, c]));
  for (const [key, val] of Object.entries(vs.colFilters)) {
    if (!val) continue;
    const col = colMap.get(key);
    if (!col) continue;
    const v = val.toLowerCase();
    if (v === '(empty)') ids = ids.filter((id) => !col.getText(id).trim());
    else if (v === '(not empty)') ids = ids.filter((id) => !!col.getText(id).trim());
    else ids = ids.filter((id) => col.getText(id).toLowerCase().includes(v));
  }
  if (vs.search.trim()) {
    const terms = vs.search.toLowerCase().split(/\s+/).filter(Boolean);
    ids = ids.filter((id) => {
      const p = store.products.get(id)!;
      const hay = `${p.name} ${p.sku} ${p.brand} ${p.barcode} ${p.tags.join(' ')} ${p.description.slice(0, 400)} ${store.categoryPath(p.category_id).map((c) => c.name).join(' ')}`.toLowerCase();
      return terms.every((t) => hay.includes(t));
    });
  }
  if (vs.sort) {
    const col = colMap.get(vs.sort.key);
    if (col) {
      const def = PRODUCT_FIELD_MAP.get(vs.sort.key);
      const numeric = def && ['money', 'number', 'integer'].includes(def.type);
      const dir = vs.sort.dir === 'asc' ? 1 : -1;
      const keyed = ids.map((id) => ({ id, v: numeric ? ((store.products.get(id) as any)[vs.sort!.key] as number | null) : col.getText(id) }));
      keyed.sort((a, b) => {
        if (numeric) {
          const av = a.v as number | null, bv = b.v as number | null;
          if (av === null && bv === null) return 0;
          if (av === null) return 1;
          if (bv === null) return -1;
          return (av - bv) * dir;
        }
        const as = a.v as string, bs = b.v as string;
        if (!as && !bs) return 0;
        if (!as) return 1;
        if (!bs) return -1;
        return collator.compare(as, bs) * dir;
      });
      ids = keyed.map((k) => k.id);
    }
  }
  return ids;
}
