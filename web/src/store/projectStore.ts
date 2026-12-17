// Client-side project store: the single in-memory copy of a project's catalog
// that every spreadsheet view reads from (so views are always in sync).
//
//  • Optimistic edits applied locally, queued as ops and autosaved after a
//    short debounce. The queue is persisted to localStorage so nothing is lost
//    on network failure, crash or reload; it is replayed on next load.
//  • Each field change carries `prev` (the last server value) for per-field
//    conflict detection on the server.
//  • Undo/redo works across all views (one entry per user action).
//  • A change feed is polled to merge edits made by other users.

import { api, ApiError, get } from '../lib/api';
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
  splitList,
  type ParseResult,
} from '@shared/fields';
import { parseAttributesText } from '@shared/attributes';
import { computeCompletion, resolveCompletionConfig, validateCatalog, type CompletionResult, type ValidationResult } from '@shared/validation';
import type {
  Attribute,
  CatalogPayload,
  Category,
  Collection,
  CommentIndexEntry,
  CustomFieldDef,
  MediaAsset,
  ProductAttr,
  ProductInfo,
  ProductRow,
  VariationRow,
} from './types';

export type SaveState = 'saved' | 'pending' | 'saving' | 'offline' | 'error';

type Op = { op: string; [k: string]: any };

interface QueuedOp {
  seq: number;
  op: Op;
  resolve?: (r: any) => void;
  reject?: (e: any) => void;
}

type UndoChange =
  | { k: 'p'; id: string; field: string; before: unknown; after: unknown }
  | { k: 'v'; id: string; field: string; before: unknown; after: unknown }
  | { k: 'pcreate'; rows: ProductRow[] }
  | { k: 'pdelete'; rows: ProductRow[] }
  | { k: 'vcreate'; rows: VariationRow[] }
  | { k: 'vdelete'; rows: VariationRow[] }
  | { k: 'pmove'; moves: { id: string; from: [number, number]; to: [number, number] }[] };

interface UndoEntry {
  label: string;
  changes: UndoChange[];
}

export interface Conflict {
  entity: 'product' | 'variation';
  id: string;
  field: string;
  mine: unknown;
  label: string;
}

export interface Edit {
  id: string;
  field: string;
  value: unknown;
}

const uuid = () => crypto.randomUUID();
const clone = <T,>(x: T): T => structuredClone(x);
const MAX_BATCH = 400;
const STORAGE_PREFIX = 'cf:pending:';

export class ProjectStore {
  readonly clientId = uuid();
  project!: ProductInfo;
  products = new Map<string, ProductRow>();
  variations = new Map<string, VariationRow>();
  categories = new Map<string, Category>();
  attributes = new Map<string, Attribute>();
  customFields = new Map<string, CustomFieldDef>();
  collections = new Map<string, Collection>();
  media = new Map<string, MediaAsset>();
  commentIndex: CommentIndexEntry[] = [];
  cursor = 0;

  loaded = false;
  loadError: string | null = null;
  /** Incremented on any catalog data change (drives derived caches). */
  dataVersion = 0;
  /** Incremented on any change at all (drives React re-render). */
  version = 0;

  saveState: SaveState = 'saved';
  lastSavedAt: number | null = null;
  lastError: string | null = null;
  conflicts: Conflict[] = [];
  recovered = 0;

  private queue: QueuedOp[] = [];
  private inflight: QueuedOp[] | null = null;
  private seq = 0;
  private dirty = new Map<string, Map<string, number>>();
  private flushTimer: ReturnType<typeof setTimeout> | null = null;
  private retryDelay = 1000;
  private pollTimer: ReturnType<typeof setInterval> | null = null;
  private polling = false;
  private listeners = new Set<() => void>();
  private undoStack: UndoEntry[] = [];
  private redoStack: UndoEntry[] = [];
  private recording: UndoEntry | null = null;
  private cache: { v: number; validation?: ValidationResult; completion?: CompletionResult; sheet?: string[]; manual?: string[]; varOrder?: string[]; mediaUse?: Map<string, MediaUse[]> } = { v: -1 };
  viewState: Record<string, any> = {};
  private prefsTimer: ReturnType<typeof setTimeout> | null = null;
  private onlineHandler = () => this.scheduleFlush(0);
  private visibilityHandler = () => {
    if (document.visibilityState === 'hidden') this.flushNow(true);
  };

  constructor(public readonly projectId: string, private userId: string) {}

  // ------------------------------------------------------------------ react glue
  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };
  getVersion = () => this.version;
  private emit(data = true) {
    if (data) this.dataVersion++;
    this.version++;
    for (const l of this.listeners) l();
  }

  // ------------------------------------------------------------------ lifecycle
  private loadToken = 0;
  async load() {
    const token = ++this.loadToken;
    try {
      const [cat, prefs] = await Promise.all([get<CatalogPayload>(`/projects/${this.projectId}/catalog`), get<{ prefs: any }>(`/projects/${this.projectId}/prefs`).catch(() => ({ prefs: {} }))]);
      if (token !== this.loadToken) return;
      this.applyPayload(cat);
      this.viewState = prefs.prefs?.views ?? {};
      this.loaded = true;
      this.loadError = null;
      this.recoverPending();
      window.addEventListener('online', this.onlineHandler);
      document.addEventListener('visibilitychange', this.visibilityHandler);
      if (this.pollTimer) clearInterval(this.pollTimer);
      if (this.pollTimer) clearInterval(this.pollTimer);
      this.pollTimer = setInterval(() => this.poll(), 4000);
    } catch (e: any) {
      this.loadError = e?.message ?? 'Failed to load project';
    }
    this.emit();
  }

  dispose() {
    this.loadToken++;
    if (this.pollTimer) clearInterval(this.pollTimer);
    this.pollTimer = null;
    window.removeEventListener('online', this.onlineHandler);
    document.removeEventListener('visibilitychange', this.visibilityHandler);
    this.flushNow(true);
  }

  private applyPayload(cat: CatalogPayload) {
    this.project = cat.project;
    this.products = new Map(cat.products.map((p) => [p.id, p]));
    this.variations = new Map(cat.variations.map((v) => [v.id, v]));
    this.categories = new Map(cat.categories.map((c) => [c.id, c]));
    this.attributes = new Map(cat.attributes.map((a) => [a.id, a]));
    this.customFields = new Map(cat.customFields.map((c) => [c.id, c]));
    this.collections = new Map(cat.collections.map((c) => [c.id, c]));
    this.media = new Map(cat.media.map((m) => [m.id, m]));
    this.commentIndex = cat.commentIndex;
    this.cursor = cat.cursor;
  }

  async reload() {
    const cat = await get<CatalogPayload>(`/projects/${this.projectId}/catalog`);
    this.applyPayload(cat);
    // Re-apply anything not yet saved on top of the fresh data
    for (const q of [...(this.inflight ?? []), ...this.queue]) this.applyOpLocally(q.op);
    this.emit();
  }

  get canEdit() {
    return !!this.project?.permissions.edit;
  }
  get pendingCount() {
    return this.queue.length + (this.inflight?.length ?? 0);
  }

  // ------------------------------------------------------------------ derived data
  private ensureCache() {
    if (this.cache.v !== this.dataVersion) this.cache = { v: this.dataVersion };
    return this.cache;
  }

  sheetOrder(): string[] {
    const c = this.ensureCache();
    if (!c.sheet) c.sheet = [...this.products.values()].sort((a, b) => a.sheetPosition - b.sheetPosition || (a.createdAt ?? '').localeCompare(b.createdAt ?? '')).map((p) => p.id);
    return c.sheet;
  }
  manualOrder(): string[] {
    const c = this.ensureCache();
    if (!c.manual) c.manual = [...this.products.values()].sort((a, b) => a.manualPosition - b.manualPosition || a.sheetPosition - b.sheetPosition).map((p) => p.id);
    return c.manual;
  }
  variationOrder(): string[] {
    const c = this.ensureCache();
    if (!c.varOrder) {
      const pos = new Map(this.sheetOrder().map((id, i) => [id, i]));
      c.varOrder = [...this.variations.values()]
        .filter((v) => this.products.has(v.productId))
        .sort((a, b) => (pos.get(a.productId)! - pos.get(b.productId)!) || a.position - b.position)
        .map((v) => v.id);
    }
    return c.varOrder;
  }
  variationsOf(productId: string): VariationRow[] {
    return this.variationOrder().map((id) => this.variations.get(id)!).filter((v) => v.productId === productId);
  }

  completionConfig() {
    return resolveCompletionConfig(this.project?.settings?.completion);
  }

  validation(): { validation: ValidationResult; completion: CompletionResult } {
    const c = this.ensureCache();
    if (!c.validation) {
      const data = {
        products: [...this.products.values()],
        variations: [...this.variations.values()].filter((v) => this.products.has(v.productId)),
        categories: [...this.categories.values()],
        attributes: [...this.attributes.values()],
        customFields: [...this.customFields.values()],
        mediaIds: new Set([...this.media.values()].filter((m) => m.status !== 'failed').map((m) => m.id)),
      };
      const cfg = this.completionConfig();
      c.validation = validateCatalog(data, { completion: cfg, rules: this.project?.settings?.rules ?? [] });
      c.completion = computeCompletion(data, cfg, c.validation);
    }
    return { validation: c.validation, completion: c.completion! };
  }

  /** Which products / variations use each media asset. */
  mediaUsage(): Map<string, MediaUse[]> {
    const c = this.ensureCache();
    if (!c.mediaUse) {
      const m = new Map<string, MediaUse[]>();
      const add = (mid: string, u: MediaUse) => m.set(mid, [...(m.get(mid) ?? []), u]);
      for (const p of this.products.values()) {
        if (p.featured_image) add(p.featured_image, { productId: p.id, role: 'featured' });
        p.gallery_images.forEach((g, i) => add(g, { productId: p.id, role: 'gallery', position: i }));
      }
      for (const v of this.variations.values()) if (v.image && this.products.has(v.productId)) add(v.image, { productId: v.productId, variationId: v.id, role: 'variation' });
      c.mediaUse = m;
    }
    return c.mediaUse;
  }

  categoryPath(id: string | null): Category[] {
    const out: Category[] = [];
    let cur = id ? this.categories.get(id) : undefined;
    let guard = 0;
    while (cur && guard++ < 20) {
      out.unshift(cur);
      cur = cur.parentId ? this.categories.get(cur.parentId) : undefined;
    }
    return out;
  }

  attrName(id: string) {
    return this.attributes.get(id)?.name ?? '';
  }

  commentCount(productId: string | null, variationId: string | null, field: string | null): number {
    let n = 0;
    for (const e of this.commentIndex) if (e.productId === productId && e.variationId === variationId && (field === null || e.field === field)) n += e.open;
    return n;
  }

  // ------------------------------------------------------------------ input resolution
  /**
   * Convert a user input for a product field into canonical field changes.
   * Relational inputs (category text, image filenames, attribute text) are
   * resolved locally; new categories/attributes/external media are queued.
   */
  private resolveProductInput(p: ProductRow, field: string, input: unknown): { field: string; r: ParseResult }[] {
    if (field === 'category' || field === 'subcategory') return this.resolveCategoryInput(p, field, input);
    if (field === 'category_id') return [{ field, r: { value: input || null } }];
    if (field.startsWith('cf:')) {
      const cf = this.customFields.get(field.slice(3));
      if (!cf) return [];
      return [{ field, r: parseFieldInput(customFieldDef(cf), input) }];
    }
    const def = PRODUCT_FIELD_MAP.get(field);
    if (!def) return [];
    if (def.type === 'image') {
      if (input === null || input === '' || input === undefined) return [{ field, r: { value: null } }];
      const id = this.resolveMediaRef(String(input));
      return [{ field, r: id ? { value: id } : { value: null, invalid: String(input).trim() } }];
    }
    if (def.type === 'images') {
      const list = Array.isArray(input) ? input.map(String) : splitList(String(input ?? ''));
      const ids: string[] = [];
      const bad: string[] = [];
      for (const ref of list) {
        const id = this.resolveMediaRef(ref);
        if (id) !ids.includes(id) && ids.push(id);
        else bad.push(ref);
      }
      return [{ field, r: bad.length ? { value: ids, invalid: bad.join(', ') } : { value: ids } }];
    }
    if (def.type === 'attributes') return [{ field, r: this.resolveAttributesInput(p, input) }];
    return [{ field, r: parseFieldInput(def, input) }];
  }

  private resolveCategoryInput(p: ProductRow, field: 'category' | 'subcategory', input: unknown): { field: string; r: ParseResult }[] {
    const text = String(input ?? '').trim();
    const path = this.categoryPath(p.category_id);
    if (field === 'category') {
      if (!text) return [{ field: 'category_id', r: { value: null } }];
      const parts = text.split(/\s*(?:>|\/)\s*/).filter(Boolean);
      // Keep the current subcategory if the top-level category is unchanged
      if (parts.length === 1 && path[0] && path[0].name.toLowerCase() === parts[0].toLowerCase()) return [];
      const id = this.ensureCategoryPath(parts);
      return [{ field: 'category_id', r: { value: id } }];
    }
    const top = path[0];
    if (!text) return [{ field: 'category_id', r: { value: top?.id ?? null } }];
    if (!top) return [{ field: 'category_id', r: { value: this.ensureCategoryPath(['Uncategorized', ...text.split(/\s*>\s*/)]) } }];
    return [{ field: 'category_id', r: { value: this.ensureCategoryPath([top.name, ...text.split(/\s*>\s*/).filter(Boolean)]) } }];
  }

  ensureCategoryPath(parts: string[]): string {
    let parent: string | null = null;
    for (const name of parts) {
      let found = [...this.categories.values()].find((c) => c.parentId === parent && c.name.toLowerCase() === name.toLowerCase());
      if (!found) {
        found = { id: uuid(), parentId: parent, name, slug: '', position: this.categories.size + 1 };
        this.categories.set(found.id, found);
        this.enqueue({ op: 'category.upsert', id: found.id, name, parentId: parent, position: found.position });
      }
      parent = found.id;
    }
    return parent!;
  }

  resolveMediaRef(ref: string): string | null {
    const s = ref.trim();
    if (!s) return null;
    if (this.media.has(s)) return s;
    const lower = s.toLowerCase();
    if (/^https?:\/\/\S+$/i.test(s)) {
      for (const m of this.media.values()) if (m.externalUrl === s) return m.id;
      const id = uuid();
      const filename = decodeURIComponent(s.split('?')[0].split('/').pop() || 'image');
      this.media.set(id, {
        id, filename, originalPath: '', mime: '', size: 0, width: null, height: null, sha256: null, status: 'ready', error: null, duplicateOf: null,
        externalUrl: s, thumbUrl: s, previewUrl: s, publicUrl: s, createdAt: new Date().toISOString(),
      });
      this.enqueue({ op: 'media.addExternal', id, url: s, filename });
      return id;
    }
    let byBase: string | null = null;
    for (const m of this.media.values()) {
      if (m.status === 'failed') continue;
      const f = m.filename.toLowerCase();
      if (f === lower) return m.id;
      if (!byBase && f.replace(/\.[a-z0-9]+$/, '') === lower) byBase = m.id;
    }
    return byBase;
  }

  private resolveAttributesInput(p: ProductRow, input: unknown): ParseResult {
    let list: { attributeId?: string; name?: string; values?: string[]; variation?: boolean; visible?: boolean }[];
    if (Array.isArray(input)) list = input as any;
    else {
      const parsed = parseAttributesText(String(input ?? ''));
      if (parsed.error) return { value: p.attributes, invalid: String(input) };
      list = parsed.attrs;
    }
    const out: ProductAttr[] = [];
    for (const item of list) {
      let attr = item.attributeId ? this.attributes.get(item.attributeId) : undefined;
      if (!attr && item.name) attr = [...this.attributes.values()].find((a) => a.name.toLowerCase() === item.name!.trim().toLowerCase());
      if (!attr) {
        if (!item.name?.trim()) continue;
        attr = { id: uuid(), name: item.name.trim(), slug: '', isGlobal: true, position: this.attributes.size + 1, terms: [] };
        this.attributes.set(attr.id, attr);
        this.enqueue({ op: 'attribute.upsert', id: attr.id, name: attr.name, isGlobal: true });
      }
      if (out.some((o) => o.attributeId === attr!.id)) continue;
      const values = [...new Map((item.values ?? []).map((v) => String(v).trim()).filter(Boolean).map((v) => [v.toLowerCase(), v])).values()];
      // keep the attribute's known values list up to date locally
      for (const v of values) if (!attr.terms.some((t) => t.toLowerCase() === v.toLowerCase())) attr.terms = [...attr.terms, v];
      const existing = p.attributes.find((a) => a.attributeId === attr!.id);
      out.push({ attributeId: attr.id, name: attr.name, values, variation: item.variation ?? existing?.variation ?? p.product_type === 'variable', visible: item.visible ?? existing?.visible ?? true });
    }
    return { value: out };
  }

  private resolveVariationInput(field: string, input: unknown): ParseResult | null {
    if (field.startsWith('attr:')) return { value: input == null ? '' : String(input).trim() };
    const def = VARIATION_FIELD_MAP.get(field);
    if (!def || def.readOnly) return null;
    if (def.type === 'image') {
      if (input === null || input === '' || input === undefined) return { value: null };
      const id = this.resolveMediaRef(String(input));
      return id ? { value: id } : { value: null, invalid: String(input).trim() };
    }
    if (field === 'enabled') {
      const r = parseFieldInput(def, input);
      return r.invalid ? r : { value: r.value !== false };
    }
    return parseFieldInput(def, input);
  }

  // ------------------------------------------------------------------ mutations: products
  private beginAction(label: string) {
    const top = !this.recording;
    if (top) this.recording = { label, changes: [] };
    return top;
  }
  private tick = 0;
  private tickPending = false;
  private lastPushTick = -1;
  /** Actions that happen in the same event-loop turn (e.g. paste = add rows + fill them) undo together. */
  private currentTick() {
    if (!this.tickPending) {
      this.tickPending = true;
      setTimeout(() => {
        this.tick++;
        this.tickPending = false;
      }, 0);
    }
    return this.tick;
  }
  private endAction(top: boolean) {
    if (!top || !this.recording) return;
    if (this.recording.changes.length) {
      const t = this.currentTick();
      const last = this.undoStack[this.undoStack.length - 1];
      if (last && this.lastPushTick === t) {
        last.changes.push(...this.recording.changes);
        last.label = this.recording.label;
        this.recording = null;
        this.redoStack = [];
        return;
      }
      this.lastPushTick = t;
      this.undoStack.push(this.recording);
      if (this.undoStack.length > 150) this.undoStack.shift();
      this.redoStack = [];
    }
    this.recording = null;
  }
  private record(c: UndoChange) {
    this.recording?.changes.push(c);
  }

  editProducts(edits: Edit[], label = 'Edit') {
    if (!edits.length) return;
    const top = this.beginAction(label);
    const order = (f: string) => (f === 'product_type' ? 0 : f === 'category' ? 1 : f === 'subcategory' ? 2 : 3);
    const sorted = [...edits].sort((a, b) => order(a.field) - order(b.field));
    for (const e of sorted) {
      const p = this.products.get(e.id);
      if (!p) continue;
      for (const { field, r } of this.resolveProductInput(p, e.field, e.value)) this.setProductField(p, field, r);
    }
    this.endAction(top);
    this.emit();
  }

  private setProductField(p: ProductRow, field: string, r: ParseResult, queue = true) {
    const oldVal = getProductValue(p, field);
    const oldInv = p.invalid[field];
    const prevKey = casKey(field, oldVal, oldInv);
    if (prevKey === casKey(field, r.value, r.invalid)) return;
    this.record({ k: 'p', id: p.id, field, before: oldInv ?? clone(oldVal ?? null), after: r.invalid ?? clone(r.value ?? null) });
    const next = { ...p, invalid: { ...p.invalid }, custom: { ...p.custom } };
    if (field.startsWith('cf:')) {
      if (r.value === null || r.value === undefined || r.value === '') delete next.custom[field.slice(3)];
      else next.custom[field.slice(3)] = r.value;
    } else (next as any)[field] = r.value;
    if (r.invalid) next.invalid[field] = r.invalid;
    else delete next.invalid[field];
    if (field === 'featured_image' && next.featured_image) next.gallery_images = next.gallery_images.filter((g) => g !== next.featured_image);
    this.products.set(p.id, next);
    if (queue) this.queueFieldChange('product', p.id, field, r.invalid ?? r.value ?? null, prevKey);
  }

  createProducts(rows: Record<string, unknown>[], opts: { afterId?: string | null; beforeId?: string | null } = {}, label = 'Add rows'): string[] {
    const top = this.beginAction(label);
    const order = this.sheetOrder();
    let lo: number, hi: number;
    if (opts.afterId !== undefined || opts.beforeId !== undefined) {
      const anchor = opts.afterId ?? opts.beforeId!;
      const idx = order.indexOf(anchor);
      const iLo = opts.afterId ? idx : idx - 1;
      lo = iLo >= 0 ? this.products.get(order[iLo])!.sheetPosition : (this.products.get(order[0])?.sheetPosition ?? 1) - 1;
      hi = iLo + 1 < order.length ? this.products.get(order[iLo + 1])!.sheetPosition : lo + rows.length + 1;
    } else {
      lo = order.length ? this.products.get(order[order.length - 1])!.sheetPosition : 0;
      hi = lo + rows.length + 1;
    }
    const maxManual = Math.max(0, ...[...this.products.values()].map((p) => p.manualPosition));
    const step = (hi - lo) / (rows.length + 1);
    const ids: string[] = [];
    const created: ProductRow[] = [];
    const defaultType = this.project.settings.defaultProductType || 'simple';
    rows.forEach((values, i) => {
      const id = uuid();
      let p = emptyProduct(id, { sheetPosition: lo + step * (i + 1), manualPosition: maxManual + i + 1, product_type: defaultType, createdAt: new Date().toISOString() });
      this.products.set(id, p);
      const order2 = (f: string) => (f === 'product_type' ? 0 : f === 'category' ? 1 : f === 'subcategory' ? 2 : 3);
      for (const [field, input] of Object.entries(values).sort(([a], [b]) => order2(a) - order2(b))) {
        p = this.products.get(id)!;
        for (const ch of this.resolveProductInput(p, field, input)) this.setProductField(p, ch.field, ch.r, false), (p = this.products.get(id)!);
      }
      p = this.products.get(id)!;
      created.push(p);
      ids.push(id);
      this.enqueue({ op: 'product.create', id, values: productCreateValues(p), sheetPosition: p.sheetPosition, manualPosition: p.manualPosition });
    });
    // field-level records from creation are folded into the create entry
    if (this.recording) this.recording.changes = this.recording.changes.filter((c) => !(c.k === 'p' && ids.includes(c.id)));
    this.record({ k: 'pcreate', rows: created.map(clone) });
    this.endAction(top);
    this.emit();
    return ids;
  }

  duplicateProducts(ids: string[]): string[] {
    const top = this.beginAction('Duplicate');
    const out: string[] = [];
    for (const id of ids) {
      const p = this.products.get(id);
      if (!p) continue;
      const values: Record<string, unknown> = productCreateValues(p);
      if (p.sku) values.sku = `${p.sku}-COPY`;
      values.name = p.name ? `${p.name} (copy)` : '';
      out.push(...this.createProducts([values], { afterId: id }));
      // duplicate variations as well
      const newId = out[out.length - 1];
      for (const v of this.variationsOf(id)) {
        const attrs = Object.fromEntries(Object.entries(v.attrs).map(([a, val]) => [`attr:${a}`, val]));
        this.createVariations(newId, [{ ...variationCreateValues(v), ...attrs, sku: v.sku ? `${v.sku}-COPY` : '' }]);
      }
    }
    this.endAction(top);
    return out;
  }

  deleteProducts(ids: string[]) {
    const rows = ids.map((id) => this.products.get(id)).filter((p): p is ProductRow => !!p);
    if (!rows.length) return;
    const top = this.beginAction('Delete rows');
    for (const p of rows) this.products.delete(p.id);
    this.record({ k: 'pdelete', rows: rows.map(clone) });
    this.enqueue({ op: 'product.delete', ids: rows.map((r) => r.id) });
    this.endAction(top);
    this.emit();
  }

  private restoreProductsLocal(rows: ProductRow[]) {
    for (const r of rows) this.products.set(r.id, clone(r));
    this.enqueue({ op: 'product.restore', ids: rows.map((r) => r.id) });
  }

  /** Move products before `beforeId` (null = end) in sheet or manual order. */
  moveProducts(ids: string[], beforeId: string | null, mode: 'sheet' | 'manual') {
    const key = mode === 'sheet' ? 'sheetPosition' : 'manualPosition';
    const order = (mode === 'sheet' ? this.sheetOrder() : this.manualOrder()).filter((id) => !ids.includes(id));
    const idx = beforeId ? order.indexOf(beforeId) : order.length;
    const prev = idx > 0 ? this.products.get(order[idx - 1])![key] : idx < order.length ? this.products.get(order[idx])![key] - ids.length - 1 : 0;
    const next = idx < order.length ? this.products.get(order[idx])![key] : prev + ids.length + 1;
    this.setPositions(ids.map((id, i) => ({ id, pos: prev + ((next - prev) * (i + 1)) / (ids.length + 1) })), mode, 'Move rows');
  }

  /** Rewrite positions for many products (e.g. "apply sort as manual order"). */
  setPositions(list: { id: string; pos: number }[], mode: 'sheet' | 'manual', label = 'Reorder') {
    const top = this.beginAction(label);
    const moves: { id: string; from: [number, number]; to: [number, number] }[] = [];
    for (const { id, pos } of list) {
      const p = this.products.get(id);
      if (!p) continue;
      const from: [number, number] = [p.sheetPosition, p.manualPosition];
      const to: [number, number] = mode === 'sheet' ? [pos, p.manualPosition] : [p.sheetPosition, pos];
      this.products.set(id, { ...p, sheetPosition: to[0], manualPosition: to[1] });
      moves.push({ id, from, to });
    }
    this.record({ k: 'pmove', moves });
    this.enqueue({ op: 'product.move', moves: moves.map((m) => ({ id: m.id, sheetPosition: m.to[0], manualPosition: m.to[1] })) });
    this.endAction(top);
    this.emit();
  }

  // ------------------------------------------------------------------ mutations: variations
  editVariations(edits: Edit[], label = 'Edit variations') {
    if (!edits.length) return;
    const top = this.beginAction(label);
    for (const e of edits) {
      const v = this.variations.get(e.id);
      if (!v) continue;
      const r = this.resolveVariationInput(e.field, e.value);
      if (r) this.setVariationField(v, e.field, r);
    }
    this.endAction(top);
    this.emit();
  }

  private setVariationField(v: VariationRow, field: string, r: ParseResult, queue = true) {
    const oldVal = getVariationValue(v, field);
    const oldInv = v.invalid[field];
    const prevKey = casKey(field, oldVal, oldInv);
    if (prevKey === casKey(field, r.value, r.invalid)) return;
    this.record({ k: 'v', id: v.id, field, before: oldInv ?? oldVal ?? null, after: r.invalid ?? r.value ?? null });
    const next = { ...v, attrs: { ...v.attrs }, invalid: { ...v.invalid } };
    if (field.startsWith('attr:')) {
      if (r.value) next.attrs[field.slice(5)] = String(r.value);
      else delete next.attrs[field.slice(5)];
    } else (next as any)[field] = r.value;
    if (r.invalid) next.invalid[field] = r.invalid;
    else delete next.invalid[field];
    this.variations.set(v.id, next);
    if (queue) this.queueFieldChange('variation', v.id, field, r.invalid ?? r.value ?? null, prevKey);
  }

  createVariations(productId: string, rows: Record<string, unknown>[]): string[] {
    const top = this.beginAction('Add variations');
    const existing = this.variationsOf(productId);
    let pos = existing.reduce((m, v) => Math.max(m, v.position), 0);
    const ids: string[] = [];
    const created: VariationRow[] = [];
    for (const values of rows) {
      const id = uuid();
      let v = emptyVariation(id, productId, { position: ++pos });
      for (const [field, input] of Object.entries(values)) {
        const r = this.resolveVariationInput(field, input);
        if (!r) continue;
        if (field.startsWith('attr:')) {
          if (r.value) v.attrs[field.slice(5)] = String(r.value);
        } else (v as any)[field] = r.value;
        if (r.invalid) v.invalid[field] = r.invalid;
      }
      this.variations.set(id, v);
      created.push(clone(v));
      ids.push(id);
      this.enqueue({ op: 'variation.create', id, productId, values: { ...variationCreateValues(v), ...Object.fromEntries(Object.entries(v.attrs).map(([a, val]) => [`attr:${a}`, val])) }, position: v.position });
    }
    this.record({ k: 'vcreate', rows: created });
    this.endAction(top);
    this.emit();
    return ids;
  }

  deleteVariations(ids: string[]) {
    const rows = ids.map((id) => this.variations.get(id)).filter((v): v is VariationRow => !!v);
    if (!rows.length) return;
    const top = this.beginAction('Delete variations');
    for (const v of rows) this.variations.delete(v.id);
    this.record({ k: 'vdelete', rows: rows.map(clone) });
    this.enqueue({ op: 'variation.delete', ids: rows.map((r) => r.id) });
    this.endAction(top);
    this.emit();
  }

  /** Server-side generation of every attribute combination. */
  generateVariations(productId: string, removeObsolete = false): Promise<any> {
    return this.enqueueAwait({ op: 'variation.generate', productId, removeObsolete });
  }

  // ------------------------------------------------------------------ structure (categories / attributes / collections / fields)
  upsertCategory(c: { id?: string; name?: string; parentId?: string | null; position?: number }) {
    const id = c.id ?? uuid();
    const cur = this.categories.get(id);
    this.categories.set(id, { id, slug: cur?.slug ?? '', name: c.name ?? cur?.name ?? 'New category', parentId: c.parentId !== undefined ? c.parentId : (cur?.parentId ?? null), position: c.position ?? cur?.position ?? this.categories.size + 1 });
    this.enqueue({ op: 'category.upsert', id, ...(c.name !== undefined || !cur ? { name: c.name ?? 'New category' } : {}), ...(c.parentId !== undefined ? { parentId: c.parentId } : {}), ...(c.position !== undefined ? { position: c.position } : {}) });
    this.emit();
    return id;
  }

  deleteCategory(id: string) {
    const cat = this.categories.get(id);
    if (!cat) return Promise.resolve();
    const sub = new Set<string>([id]);
    let grew = true;
    while (grew) {
      grew = false;
      for (const c of this.categories.values()) if (c.parentId && sub.has(c.parentId) && !sub.has(c.id)) (sub.add(c.id), (grew = true));
    }
    for (const p of this.products.values()) if (p.category_id && sub.has(p.category_id)) this.products.set(p.id, { ...p, category_id: cat.parentId });
    for (const s of sub) this.categories.delete(s);
    const pr = this.enqueueAwait({ op: 'category.delete', id });
    this.emit();
    return pr;
  }

  upsertAttribute(a: { id?: string; name?: string; isGlobal?: boolean; terms?: string[]; position?: number }) {
    const id = a.id ?? uuid();
    const cur = this.attributes.get(id);
    const next: Attribute = { id, slug: cur?.slug ?? '', name: a.name ?? cur?.name ?? 'Attribute', isGlobal: a.isGlobal ?? cur?.isGlobal ?? true, position: a.position ?? cur?.position ?? this.attributes.size + 1, terms: a.terms ?? cur?.terms ?? [] };
    this.attributes.set(id, next);
    if (a.name && cur) for (const p of this.products.values()) if (p.attributes.some((x) => x.attributeId === id)) this.products.set(p.id, { ...p, attributes: p.attributes.map((x) => (x.attributeId === id ? { ...x, name: a.name! } : x)) });
    this.enqueue({ op: 'attribute.upsert', id, ...(a.name !== undefined || !cur ? { name: next.name } : {}), ...(a.isGlobal !== undefined ? { isGlobal: a.isGlobal } : {}), ...(a.terms ? { terms: a.terms } : {}), ...(a.position !== undefined ? { position: a.position } : {}) });
    this.emit();
    return id;
  }

  renameTerm(attributeId: string, from: string, to: string) {
    const a = this.attributes.get(attributeId);
    if (!a) return;
    const lf = from.toLowerCase();
    const merged = a.terms.some((t) => t.toLowerCase() === to.toLowerCase() && t.toLowerCase() !== lf);
    this.attributes.set(attributeId, { ...a, terms: merged ? a.terms.filter((t) => t.toLowerCase() !== lf) : a.terms.map((t) => (t.toLowerCase() === lf ? to : t)) });
    for (const p of this.products.values()) {
      const pa = p.attributes.find((x) => x.attributeId === attributeId);
      if (pa && pa.values.some((v) => v.toLowerCase() === lf))
        this.products.set(p.id, { ...p, attributes: p.attributes.map((x) => (x.attributeId === attributeId ? { ...x, values: [...new Set(x.values.map((v) => (v.toLowerCase() === lf ? to : v)))] } : x)) });
    }
    for (const v of this.variations.values()) if (v.attrs[attributeId]?.toLowerCase() === lf) this.variations.set(v.id, { ...v, attrs: { ...v.attrs, [attributeId]: to } });
    this.enqueue({ op: 'attribute.renameTerm', id: attributeId, from, to });
    this.emit();
  }

  removeTerm(attributeId: string, value: string) {
    const a = this.attributes.get(attributeId);
    if (!a) return;
    const lv = value.toLowerCase();
    this.attributes.set(attributeId, { ...a, terms: a.terms.filter((t) => t.toLowerCase() !== lv) });
    for (const p of this.products.values()) {
      if (p.attributes.some((x) => x.attributeId === attributeId && x.values.some((v) => v.toLowerCase() === lv)))
        this.products.set(p.id, { ...p, attributes: p.attributes.map((x) => (x.attributeId === attributeId ? { ...x, values: x.values.filter((v) => v.toLowerCase() !== lv) } : x)) });
    }
    for (const v of this.variations.values()) if (v.attrs[attributeId]?.toLowerCase() === lv) {
      const attrs = { ...v.attrs };
      delete attrs[attributeId];
      this.variations.set(v.id, { ...v, attrs });
    }
    this.enqueue({ op: 'attribute.removeTerm', id: attributeId, value });
    this.emit();
  }

  deleteAttribute(id: string) {
    this.attributes.delete(id);
    for (const p of this.products.values()) if (p.attributes.some((a) => a.attributeId === id)) this.products.set(p.id, { ...p, attributes: p.attributes.filter((a) => a.attributeId !== id) });
    for (const v of this.variations.values()) if (id in v.attrs) {
      const attrs = { ...v.attrs };
      delete attrs[id];
      this.variations.set(v.id, { ...v, attrs });
    }
    this.enqueue({ op: 'attribute.delete', id });
    this.emit();
  }

  upsertCollection(c: { id?: string; name?: string; description?: string }) {
    const id = c.id ?? uuid();
    const cur = this.collections.get(id);
    this.collections.set(id, { id, name: c.name ?? cur?.name ?? 'Collection', description: c.description ?? cur?.description ?? '', position: cur?.position ?? this.collections.size + 1, productIds: cur?.productIds ?? [] });
    this.enqueue({ op: 'collection.upsert', id, name: c.name ?? cur?.name ?? 'Collection', ...(c.description !== undefined ? { description: c.description } : {}) });
    this.emit();
    return id;
  }

  deleteCollection(id: string) {
    this.collections.delete(id);
    this.enqueue({ op: 'collection.delete', id });
    this.emit();
  }

  setCollectionProducts(id: string, productIds: string[], mode: 'add' | 'remove' | 'replace') {
    const c = this.collections.get(id);
    if (!c) return;
    const set = new Set(mode === 'replace' ? [] : c.productIds);
    if (mode === 'remove') productIds.forEach((p) => set.delete(p));
    else productIds.forEach((p) => set.add(p));
    this.collections.set(id, { ...c, productIds: [...set] });
    this.enqueue({ op: 'collection.setProducts', id, productIds, mode });
    this.emit();
  }

  upsertCustomField(cf: { id?: string; name?: string; fieldType?: CustomFieldDef['fieldType']; options?: string[] }) {
    const id = cf.id ?? uuid();
    const cur = this.customFields.get(id);
    this.customFields.set(id, { id, name: cf.name ?? cur?.name ?? 'Field', fieldType: cf.fieldType ?? cur?.fieldType ?? 'text', options: cf.options ?? cur?.options ?? [], position: cur?.position ?? this.customFields.size + 1 });
    this.enqueue({ op: 'customField.upsert', id, name: cf.name ?? cur?.name ?? 'Field', ...(cf.fieldType ? { fieldType: cf.fieldType } : {}), ...(cf.options ? { options: cf.options } : {}) });
    this.emit();
    return id;
  }

  deleteCustomField(id: string) {
    this.customFields.delete(id);
    this.enqueue({ op: 'customField.delete', id });
    this.emit();
  }

  deleteMedia(ids: string[]) {
    const set = new Set(ids);
    for (const id of ids) this.media.delete(id);
    for (const p of this.products.values()) {
      if ((p.featured_image && set.has(p.featured_image)) || p.gallery_images.some((g) => set.has(g)))
        this.products.set(p.id, { ...p, featured_image: p.featured_image && set.has(p.featured_image) ? null : p.featured_image, gallery_images: p.gallery_images.filter((g) => !set.has(g)) });
    }
    for (const v of this.variations.values()) if (v.image && set.has(v.image)) this.variations.set(v.id, { ...v, image: null });
    const pr = this.enqueueAwait({ op: 'media.delete', ids });
    this.emit();
    return pr;
  }

  addMedia(list: MediaAsset[]) {
    for (const m of list) this.media.set(m.id, m);
    this.emit();
  }

  // ------------------------------------------------------------------ undo / redo
  get canUndo() {
    return this.undoStack.length > 0;
  }
  get canRedo() {
    return this.redoStack.length > 0;
  }
  undoLabel() {
    return this.undoStack[this.undoStack.length - 1]?.label;
  }

  undo() {
    const e = this.undoStack.pop();
    if (!e) return;
    const inverse = this.applyChanges([...e.changes].reverse(), 'undo', e.label);
    this.redoStack.push(inverse);
    this.emit();
  }

  redo() {
    const e = this.redoStack.pop();
    if (!e) return;
    const inverse = this.applyChanges([...e.changes].reverse(), 'undo', e.label);
    this.undoStack.push(inverse);
    this.emit();
  }

  /** Apply the inverse of each change; returns the entry that would undo this application. */
  private applyChanges(changes: UndoChange[], _dir: 'undo', label: string): UndoEntry {
    this.recording = { label, changes: [] };
    for (const c of changes) {
      switch (c.k) {
        case 'p': {
          const p = this.products.get(c.id);
          if (!p) break;
          // `before` is a canonical value or preserved raw text; both re-parse correctly
          for (const ch of this.resolveProductInput(p, c.field, c.before)) this.setProductField(this.products.get(c.id)!, ch.field, ch.r);
          break;
        }
        case 'v': {
          const v = this.variations.get(c.id);
          const r = v && this.resolveVariationInput(c.field, c.before);
          if (v && r) this.setVariationField(v, c.field, r);
          break;
        }
        case 'pcreate':
          for (const r of c.rows) this.products.delete(r.id);
          this.enqueue({ op: 'product.delete', ids: c.rows.map((r) => r.id) });
          this.record({ k: 'pdelete', rows: c.rows });
          break;
        case 'pdelete':
          this.restoreProductsLocal(c.rows);
          this.record({ k: 'pcreate', rows: c.rows });
          break;
        case 'vcreate':
          for (const r of c.rows) this.variations.delete(r.id);
          this.enqueue({ op: 'variation.delete', ids: c.rows.map((r) => r.id) });
          this.record({ k: 'vdelete', rows: c.rows });
          break;
        case 'vdelete':
          for (const r of c.rows) this.variations.set(r.id, clone(r));
          this.enqueue({ op: 'variation.restore', ids: c.rows.map((r) => r.id) });
          this.record({ k: 'vcreate', rows: c.rows });
          break;
        case 'pmove': {
          const moves = c.moves.map((m) => ({ id: m.id, from: m.to, to: m.from }));
          for (const m of moves) {
            const p = this.products.get(m.id);
            if (p) this.products.set(m.id, { ...p, sheetPosition: m.to[0], manualPosition: m.to[1] });
          }
          this.enqueue({ op: 'product.move', moves: moves.map((m) => ({ id: m.id, sheetPosition: m.to[0], manualPosition: m.to[1] })) });
          this.record({ k: 'pmove', moves });
          break;
        }
      }
    }
    const entry = this.recording;
    this.recording = null;
    return entry;
  }

  // ------------------------------------------------------------------ queue & autosave
  private queueFieldChange(entity: 'product' | 'variation', id: string, field: string, value: unknown, prev: string) {
    const opName = entity === 'product' ? 'product.update' : 'variation.update';
    // Merge into a pending (not yet sent) update for the same row
    const existing = this.queue.find((q) => q.op.op === opName && q.op.id === id && !q.resolve);
    const seq = ++this.seq;
    if (existing) {
      const cur = existing.op.changes[field];
      existing.op.changes[field] = { value, prev: cur ? cur.prev : prev };
      existing.seq = seq;
    } else {
      // A create still waiting in the queue can absorb the change directly
      const create = this.queue.find((q) => q.op.op === (entity === 'product' ? 'product.create' : 'variation.create') && q.op.id === id);
      if (create) {
        create.op.values[field] = value;
        create.seq = seq;
      } else this.queue.push({ seq, op: { op: opName, id, changes: { [field]: { value, prev } } } });
    }
    const key = `${entity === 'product' ? 'p' : 'v'}:${id}`;
    const d = this.dirty.get(key) ?? new Map<string, number>();
    d.set(field, seq);
    this.dirty.set(key, d);
    this.afterEnqueue();
  }

  private enqueue(op: Op) {
    this.queue.push({ seq: ++this.seq, op });
    this.afterEnqueue();
  }

  private enqueueAwait(op: Op): Promise<any> {
    return new Promise((resolve, reject) => {
      this.queue.push({ seq: ++this.seq, op, resolve, reject });
      this.afterEnqueue(0);
    });
  }

  private afterEnqueue(delay = 700) {
    if (this.saveState !== 'offline' && this.saveState !== 'error') this.saveState = 'pending';
    this.persistQueue();
    this.scheduleFlush(delay);
  }

  private persistTimer: ReturnType<typeof setTimeout> | null = null;
  private persistQueue() {
    if (this.persistTimer) return;
    this.persistTimer = setTimeout(() => {
      this.persistTimer = null;
      this.writePersisted();
    }, 250);
  }
  private writePersisted() {
    const key = STORAGE_PREFIX + this.projectId + ':' + this.userId;
    const ops = [...(this.inflight ?? []), ...this.queue].map((q) => q.op);
    try {
      if (ops.length) localStorage.setItem(key, JSON.stringify({ savedAt: Date.now(), ops }));
      else localStorage.removeItem(key);
    } catch {
      /* storage full — the in-memory queue still holds the changes */
    }
  }

  private recoverPending() {
    const key = STORAGE_PREFIX + this.projectId + ':' + this.userId;
    let raw: string | null = null;
    try {
      raw = localStorage.getItem(key);
    } catch {
      raw = null;
    }
    if (!raw) return;
    try {
      const { ops } = JSON.parse(raw) as { ops: Op[] };
      if (!ops?.length) return;
      for (const op of ops) {
        this.applyOpLocally(op);
        this.queue.push({ seq: ++this.seq, op });
        if (op.op === 'product.update' || op.op === 'variation.update') {
          const k = `${op.op === 'product.update' ? 'p' : 'v'}:${op.id}`;
          const d = this.dirty.get(k) ?? new Map();
          for (const f of Object.keys(op.changes)) d.set(f, this.seq);
          this.dirty.set(k, d);
        }
      }
      this.recovered = ops.length;
      this.saveState = 'pending';
      this.scheduleFlush(300);
    } catch {
      localStorage.removeItem(key);
    }
  }

  /** Best-effort local application of a queued op (used for crash recovery & reloads). */
  private applyOpLocally(op: Op) {
    switch (op.op) {
      case 'product.create':
        if (!this.products.has(op.id)) {
          const p = emptyProduct(op.id, { sheetPosition: op.sheetPosition ?? 0, manualPosition: op.manualPosition ?? 0 });
          this.products.set(op.id, p);
          for (const [f, v] of Object.entries(op.values ?? {})) for (const ch of this.resolveProductInput(this.products.get(op.id)!, f, v)) this.setProductField(this.products.get(op.id)!, ch.field, ch.r, false);
        }
        break;
      case 'product.update': {
        const p = this.products.get(op.id);
        if (p) for (const [f, ch] of Object.entries<any>(op.changes)) for (const c of this.resolveProductInput(this.products.get(op.id)!, f, ch.value)) this.setProductField(this.products.get(op.id)!, c.field, c.r, false);
        break;
      }
      case 'product.delete':
        for (const id of op.ids) this.products.delete(id);
        break;
      case 'product.move':
        for (const m of op.moves) {
          const p = this.products.get(m.id);
          if (p) this.products.set(m.id, { ...p, sheetPosition: m.sheetPosition ?? p.sheetPosition, manualPosition: m.manualPosition ?? p.manualPosition });
        }
        break;
      case 'variation.update': {
        const v = this.variations.get(op.id);
        if (v) for (const [f, ch] of Object.entries<any>(op.changes)) {
          const r = this.resolveVariationInput(f, ch.value);
          if (r) this.setVariationField(this.variations.get(op.id)!, f, r, false);
        }
        break;
      }
      case 'variation.delete':
        for (const id of op.ids) this.variations.delete(id);
        break;
    }
  }

  private scheduleFlush(delay: number) {
    if (this.flushTimer) clearTimeout(this.flushTimer);
    this.flushTimer = setTimeout(() => this.flush(), delay);
    this.emit(false);
  }

  /** Flush immediately; with `beacon`, use keepalive so it survives page unload. */
  flushNow(beacon = false) {
    if (beacon && this.queue.length && !this.inflight) {
      const ops = this.queue.map((q) => q.op);
      const body = JSON.stringify({ clientId: this.clientId, ops });
      if (body.length < 60_000) {
        fetch(`/api/projects/${this.projectId}/ops`, { method: 'POST', keepalive: true, credentials: 'same-origin', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'CatalogForge' }, body }).catch(() => {});
      }
      this.writePersisted(); // still persisted: replay is idempotent if the beacon already succeeded
      return;
    }
    this.scheduleFlush(0);
  }

  retryNow() {
    this.retryDelay = 1000;
    this.saveState = 'pending';
    this.scheduleFlush(0);
  }

  private async flush() {
    this.flushTimer = null;
    if (this.inflight || !this.queue.length) return;
    // Take a batch; awaited ops go in their own small batch so results return promptly
    let count = 0;
    let n = 0;
    for (const q of this.queue) {
      const weight = q.op.changes ? Object.keys(q.op.changes).length : q.op.ids?.length ? Math.ceil(q.op.ids.length / 50) : 1;
      if (n > 0 && count + weight > MAX_BATCH) break;
      count += weight;
      n++;
    }
    const batch = this.queue.splice(0, Math.max(1, n));
    this.inflight = batch;
    this.saveState = 'saving';
    this.emit(false);
    const maxSeq = Math.max(...batch.map((b) => b.seq));
    try {
      const res = await api<{ results: { ok: boolean; error?: string; conflicts?: { field: string; serverKey: string }[]; data?: any }[]; entities: any }>(`/projects/${this.projectId}/ops`, {
        method: 'POST',
        body: { clientId: this.clientId, ops: batch.map((b) => b.op) },
      });
      const errors: string[] = [];
      res.results.forEach((r, i) => {
        const q = batch[i];
        if (r.conflicts?.length && (q.op.op === 'product.update' || q.op.op === 'variation.update')) {
          for (const c of r.conflicts) {
            this.conflicts.push({ entity: q.op.op === 'product.update' ? 'product' : 'variation', id: q.op.id, field: c.field, mine: q.op.changes[c.field]?.value, label: this.rowLabel(q.op.op === 'product.update' ? 'product' : 'variation', q.op.id) });
            // server value wins locally; user may re-apply theirs
            this.dirty.get(`${q.op.op === 'product.update' ? 'p' : 'v'}:${q.op.id}`)?.delete(c.field);
          }
        }
        if (!r.ok && r.error) errors.push(r.error);
        if (r.ok) q.resolve?.(r);
        else q.reject?.(new Error(r.error ?? 'Conflict'));
      });
      this.mergeEntities(res.entities, maxSeq);
      this.inflight = null;
      this.retryDelay = 1000;
      this.lastSavedAt = Date.now();
      this.lastError = errors.length ? errors.slice(0, 3).join(' · ') : null;
      this.saveState = this.queue.length ? 'pending' : errors.length ? 'error' : 'saved';
      this.writePersisted();
      this.emit();
      if (this.queue.length) this.scheduleFlush(50);
    } catch (e: any) {
      this.inflight = null;
      const status = e instanceof ApiError ? e.status : 0;
      if (status >= 400 && status < 500 && status !== 408 && status !== 429) {
        // Permission / validation problem: keep changes locally, stop retrying until the user acts
        this.queue.unshift(...batch.filter((b) => !b.reject));
        for (const b of batch) b.reject?.(e);
        this.saveState = 'error';
        this.lastError = e.message;
      } else {
        this.queue.unshift(...batch);
        this.saveState = 'offline';
        this.lastError = status === 0 ? 'Connection lost — changes are kept on this device and will be saved automatically.' : `Server error (${status}). Retrying…`;
        this.retryDelay = Math.min(30_000, this.retryDelay * 2);
        this.scheduleFlush(this.retryDelay);
      }
      this.writePersisted();
      this.emit(false);
    }
  }

  /** Throw away unsaved local changes (after a permanent error) and reload from the server. */
  async discardPending() {
    this.queue = [];
    this.dirty.clear();
    this.writePersisted();
    this.saveState = 'saved';
    this.lastError = null;
    await this.reload();
  }

  private rowLabel(entity: 'product' | 'variation', id: string) {
    if (entity === 'product') {
      const p = this.products.get(id);
      return p ? p.sku || p.name || 'product' : 'product';
    }
    const v = this.variations.get(id);
    return v?.sku || 'variation';
  }

  resolveConflict(i: number, keepMine: boolean) {
    const c = this.conflicts[i];
    this.conflicts.splice(i, 1);
    if (keepMine) {
      const op = c.entity === 'product' ? 'product.update' : 'variation.update';
      this.enqueue({ op, id: c.id, changes: { [c.field]: { value: c.mine } }, force: true });
      if (c.entity === 'product') {
        const p = this.products.get(c.id);
        if (p) for (const ch of this.resolveProductInput(p, c.field, c.mine)) this.setProductField(p, ch.field, ch.r, false);
      } else {
        const v = this.variations.get(c.id);
        const r = this.resolveVariationInput(c.field, c.mine);
        if (v && r) this.setVariationField(v, c.field, r, false);
      }
    }
    this.emit();
  }

  // ------------------------------------------------------------------ merging server state
  private mergeEntities(ent: any, upToSeq: number | null) {
    if (!ent) return;
    for (const p of ent.products ?? []) this.mergeRow('p', p, upToSeq);
    for (const v of ent.variations ?? []) this.mergeRow('v', v, upToSeq);
    for (const c of ent.categories ?? []) this.categories.set(c.id, c);
    for (const a of ent.attributes ?? []) this.attributes.set(a.id, a);
    for (const c of ent.collections ?? []) this.collections.set(c.id, c);
    for (const c of ent.customFields ?? []) this.customFields.set(c.id, c);
    for (const m of ent.media ?? []) this.media.set(m.id, m);
    const d = ent.deleted ?? {};
    const pendingCreate = (id: string) => this.queue.some((q) => (q.op.op === 'product.restore' || q.op.op === 'variation.restore') && q.op.ids.includes(id));
    for (const id of d.product ?? []) if (!pendingCreate(id)) this.products.delete(id);
    for (const id of d.variation ?? []) if (!pendingCreate(id)) this.variations.delete(id);
    for (const id of d.category ?? []) this.categories.delete(id);
    for (const id of d.attribute ?? []) this.attributes.delete(id);
    for (const id of d.media ?? []) this.media.delete(id);
    for (const id of d.collection ?? []) this.collections.delete(id);
    for (const id of d.customField ?? []) this.customFields.delete(id);
  }

  private mergeRow(kind: 'p' | 'v', server: any, upToSeq: number | null) {
    const key = `${kind}:${server.id}`;
    const map: Map<string, any> = kind === 'p' ? this.products : this.variations;
    const local = map.get(server.id);
    const dirty = this.dirty.get(key);
    if (!local || !dirty || dirty.size === 0) {
      map.set(server.id, server);
      return;
    }
    const merged = { ...server, invalid: { ...server.invalid }, ...(kind === 'p' ? { custom: { ...server.custom } } : { attrs: { ...server.attrs } }) };
    for (const [field, seq] of dirty) {
      if (upToSeq !== null && seq <= upToSeq) {
        dirty.delete(field);
        continue;
      }
      // local edit newer than this server state: keep it
      if (field.startsWith('cf:')) {
        const k = field.slice(3);
        if (k in local.custom) merged.custom[k] = local.custom[k];
        else delete merged.custom[k];
      } else if (field.startsWith('attr:')) {
        const k = field.slice(5);
        if (local.attrs[k]) merged.attrs[k] = local.attrs[k];
        else delete merged.attrs[k];
      } else merged[field] = local[field];
      if (local.invalid[field]) merged.invalid[field] = local.invalid[field];
      else delete merged.invalid[field];
    }
    if (!dirty.size) this.dirty.delete(key);
    map.set(server.id, merged);
  }

  private async poll() {
    if (this.polling || document.visibilityState === 'hidden' || !this.loaded) return;
    this.polling = true;
    try {
      const r = await get<any>(`/projects/${this.projectId}/changes?since=${this.cursor}&clientId=${this.clientId}`);
      if (r.reload) {
        this.cursor = r.cursor;
        await this.reload();
        return;
      }
      let changed = false;
      if (r.entities) {
        this.mergeEntities(r.entities, null);
        changed = true;
      }
      if (r.project) {
        const prevStatus = this.project.status;
        this.project = { ...r.project };
        changed = true;
        if (prevStatus !== r.project.status) this.statusChanged?.(prevStatus, r.project.status);
      }
      if (r.commentIndex && JSON.stringify(r.commentIndex) !== JSON.stringify(this.commentIndex)) {
        this.commentIndex = r.commentIndex;
        changed = true;
      }
      this.cursor = r.cursor;
      if (changed) this.emit(!!r.entities);
    } catch {
      /* transient */
    } finally {
      this.polling = false;
    }
  }

  statusChanged?: (from: string, to: string) => void;

  setProject(p: ProductInfo) {
    this.project = p;
    this.emit();
  }

  refreshComments(index: CommentIndexEntry[]) {
    this.commentIndex = index;
    this.emit(false);
  }

  pollNow() {
    return this.poll();
  }

  // ------------------------------------------------------------------ view state (per user)
  private viewCache = new Map<string, { src: unknown; value: unknown }>();
  /** Stable (memoized) view state so React memos don't recompute on every render. */
  getView<T = any>(key: string, fallback: T): T {
    const src = this.viewState[key];
    const hit = this.viewCache.get(key);
    if (hit && hit.src === src) return hit.value as T;
    const value = { ...fallback, ...(src ?? {}) };
    this.viewCache.set(key, { src, value });
    return value;
  }
  setView(key: string, patch: Record<string, unknown>) {
    this.viewState = { ...this.viewState, [key]: { ...(this.viewState[key] ?? {}), ...patch } };
    this.emit(false);
    if (this.prefsTimer) clearTimeout(this.prefsTimer);
    this.prefsTimer = setTimeout(() => {
      api(`/projects/${this.projectId}/prefs`, { method: 'PUT', body: { views: this.viewState } }).catch(() => {});
    }, 1500);
  }
}

export interface MediaUse {
  productId: string;
  variationId?: string;
  role: 'featured' | 'gallery' | 'variation';
  position?: number;
}

function productCreateValues(p: ProductRow): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(p)) {
    if (['id', 'version', 'sheetPosition', 'manualPosition', 'custom', 'invalid', 'createdAt', 'updatedAt'].includes(k)) continue;
    const inv = p.invalid[k];
    if (inv) out[k] = inv;
    else if (v !== null && v !== '' && !(Array.isArray(v) && v.length === 0)) out[k] = v;
  }
  for (const [k, v] of Object.entries(p.custom)) out[`cf:${k}`] = p.invalid[`cf:${k}`] ?? v;
  for (const [k, v] of Object.entries(p.invalid)) if (k.startsWith('cf:')) out[k] = v;
  return out;
}

function variationCreateValues(v: VariationRow): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const k of ['sku', 'enabled', 'regular_price', 'sale_price', 'stock_quantity', 'stock_status', 'image', 'weight', 'length', 'width', 'height', 'barcode', 'description']) {
    const val = v.invalid[k] ?? (v as any)[k];
    if (val !== null && val !== '' && val !== undefined) out[k] = val;
  }
  return out;
}
