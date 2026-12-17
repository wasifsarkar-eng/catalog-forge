import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ArrowDownAZ, FolderPlus, GripVertical, ImageIcon, Layers, Pencil, Plus, Search, Trash2, X } from 'lucide-react';
import { useStore } from '../../store/useStore';
import { Badge, Button, Dropdown, Field, Input, Modal, Select, cx, useUi } from '../../components/ui';
import { PRODUCT_TYPES, optionLabel, PRODUCT_FIELD_MAP } from '@shared/fields';
import { applyNumeric, type NumericMode } from './BulkEdit';
import { useSaveSettings } from './useProjectSettings';

const ROW_H = 44;
const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

export default function OrganizeView() {
  const store = useStore();
  const ui = useUi();
  const saveSettings = useSaveSettings();
  const canEdit = store.canEdit;
  const vs = store.getView('organize', { search: '', type: '', category: '', status: '', collection: '' });
  const set = (p: Record<string, string>) => store.setView('organize', p);
  const [checked, setChecked] = useState<Set<string>>(new Set());
  const [dropAt, setDropAt] = useState<number | null>(null);
  const [bulk, setBulk] = useState<null | 'price' | 'stock' | 'tags' | 'category'>(null);
  const dragIds = useRef<string[] | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const [height, setHeight] = useState(600);
  useLayoutEffect(() => {
    const el = listRef.current!;
    const ro = new ResizeObserver(() => setHeight(el.clientHeight));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const filtered = !!(vs.search || vs.type || vs.category || vs.status || vs.collection);
  const ids = useMemo(() => {
    let list = store.manualOrder();
    const P = (id: string) => store.products.get(id)!;
    if (vs.type) list = list.filter((id) => P(id).product_type === vs.type);
    if (vs.status) list = list.filter((id) => (P(id).status || 'draft') === vs.status);
    if (vs.category) list = list.filter((id) => (vs.category === '__none' ? !P(id).category_id : store.categoryPath(P(id).category_id).some((c) => c.id === vs.category)));
    if (vs.collection) {
      const c = store.collections.get(vs.collection);
      const s = new Set(c?.productIds ?? []);
      list = list.filter((id) => s.has(id));
    }
    if (vs.search) {
      const t = vs.search.toLowerCase();
      list = list.filter((id) => `${P(id).name} ${P(id).sku} ${P(id).brand} ${P(id).tags.join(' ')}`.toLowerCase().includes(t));
    }
    return list;
  }, [store.dataVersion, vs]); // eslint-disable-line react-hooks/exhaustive-deps

  const applySort = async (by: 'name' | 'sku' | 'price' | 'created' | 'category' | 'sheet') => {
    if (!(await ui.confirm({ title: 'Replace the manual order?', message: `Products will be re-ordered by ${by === 'sheet' ? 'spreadsheet order' : by}. You can undo this.`, confirmLabel: 'Re-order' }))) return;
    const list = [...store.products.values()];
    const cat = (p: (typeof list)[0]) => store.categoryPath(p.category_id).map((c) => c.name).join('/');
    const cmp: Record<string, (a: (typeof list)[0], b: (typeof list)[0]) => number> = {
      name: (a, b) => collator.compare(a.name, b.name),
      sku: (a, b) => collator.compare(a.sku, b.sku),
      price: (a, b) => (a.regular_price ?? Infinity) - (b.regular_price ?? Infinity),
      created: (a, b) => (a.createdAt ?? '').localeCompare(b.createdAt ?? ''),
      category: (a, b) => collator.compare(cat(a), cat(b)) || collator.compare(a.name, b.name),
      sheet: (a, b) => a.sheetPosition - b.sheetPosition,
    };
    list.sort(cmp[by]);
    store.setPositions(list.map((p, i) => ({ id: p.id, pos: i + 1 })), 'manual', `Sort by ${by}`);
  };

  const onDrop = () => {
    if (!dragIds.current || dropAt === null) return;
    const moving = dragIds.current;
    let before: string | null = null;
    for (let i = dropAt; i < ids.length; i++)
      if (!moving.includes(ids[i])) {
        before = ids[i];
        break;
      }
    store.moveProducts(moving, before, 'manual');
    dragIds.current = null;
    setDropAt(null);
  };

  const first = Math.max(0, Math.floor(scrollTop / ROW_H) - 5);
  const last = Math.min(ids.length - 1, Math.ceil((scrollTop + height) / ROW_H) + 5);
  const checkedIds = ids.filter((id) => checked.has(id));
  const collections = [...store.collections.values()].sort((a, b) => a.position - b.position);

  return (
    <div className="h-full flex">
      <aside className="w-60 shrink-0 border-r border-line flex flex-col">
        <div className="flex items-center justify-between px-3 h-10 border-b border-line">
          <span className="text-xs font-medium text-fg-muted">Collections</span>
          {canEdit && (
            <Button
              size="xs"
              icon={<Plus className="size-3" />}
              onClick={async () => {
                const name = await ui.prompt({ title: 'New collection', label: 'Name', confirmLabel: 'Create' });
                if (name?.trim()) {
                  const id = store.upsertCollection({ name: name.trim() });
                  if (checkedIds.length) store.setCollectionProducts(id, checkedIds, 'add');
                }
              }}
            >
              New
            </Button>
          )}
        </div>
        <div className="flex-1 overflow-y-auto p-1.5">
          <button onClick={() => set({ collection: '' })} className={cx('w-full text-left px-2.5 h-8 rounded-md text-[13px]', !vs.collection ? 'bg-accent-soft' : 'hover:bg-hover')}>
            All products <span className="text-xs text-fg-subtle">{store.products.size}</span>
          </button>
          {collections.map((c) => (
            <div
              key={c.id}
              className={cx('group flex items-center gap-1 px-2.5 h-8 rounded-md text-[13px] cursor-pointer', vs.collection === c.id ? 'bg-accent-soft' : 'hover:bg-hover')}
              onClick={() => set({ collection: c.id })}
              onDragOver={(e) => e.preventDefault()}
              onDrop={(e) => {
                e.preventDefault();
                if (dragIds.current) {
                  store.setCollectionProducts(c.id, dragIds.current, 'add');
                  ui.toast('success', `Added ${dragIds.current.length} to ${c.name}`);
                  dragIds.current = null;
                  setDropAt(null);
                }
              }}
            >
              <Layers className="size-3.5 text-fg-subtle" />
              <span className="flex-1 truncate">{c.name}</span>
              <span className="text-xs text-fg-subtle">{c.productIds.length}</span>
              {canEdit && (
                <span className="hidden group-hover:flex">
                  <button
                    className="p-0.5 text-fg-subtle hover:text-fg"
                    aria-label="Rename"
                    onClick={async (e) => {
                      e.stopPropagation();
                      const n = await ui.prompt({ title: 'Rename collection', initial: c.name, label: 'Name', confirmLabel: 'Rename' });
                      if (n?.trim()) store.upsertCollection({ id: c.id, name: n.trim() });
                    }}
                  >
                    <Pencil className="size-3" />
                  </button>
                  <button
                    className="p-0.5 text-fg-subtle hover:text-danger"
                    aria-label="Delete"
                    onClick={async (e) => {
                      e.stopPropagation();
                      if (await ui.confirm({ title: `Delete collection "${c.name}"?`, message: 'Products are not deleted.', danger: true, confirmLabel: 'Delete' })) store.deleteCollection(c.id);
                    }}
                  >
                    <Trash2 className="size-3" />
                  </button>
                </span>
              )}
            </div>
          ))}
          {!collections.length && <p className="text-xs text-fg-subtle px-2.5 py-2">Group products into collections (e.g. “Summer sale”). Drag products onto a collection to add them.</p>}
        </div>
        <div className="p-3 border-t border-line space-y-1">
          <div className="text-xs font-medium text-fg-muted">Order used for exports</div>
          <Select className="w-full h-7" value={store.project.settings.exportOrdering ?? 'sheet'} disabled={!canEdit} onChange={(e) => saveSettings({ exportOrdering: e.target.value as any })}>
            <option value="sheet">Spreadsheet order</option>
            <option value="manual">Manual order (this page)</option>
            <option value="name">Name A–Z</option>
            <option value="sku">SKU</option>
            <option value="price">Price</option>
            <option value="created">Date added</option>
          </Select>
        </div>
      </aside>
      <div className="flex-1 min-w-0 flex flex-col">
        <div className="flex flex-wrap items-center gap-2 px-3 py-2 border-b border-line">
          <div className="relative">
            <Search className="size-3.5 absolute left-2 top-2 text-fg-subtle" />
            <Input value={vs.search} onChange={(e) => set({ search: e.target.value })} placeholder="Search the catalog" className="h-7 pl-7 w-52" />
          </div>
          <Select value={vs.type} onChange={(e) => set({ type: e.target.value })} className="h-7">
            <option value="">All types</option>
            {PRODUCT_TYPES.map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}
          </Select>
          <Select value={vs.category} onChange={(e) => set({ category: e.target.value })} className="h-7 max-w-44">
            <option value="">All categories</option>
            <option value="__none">Uncategorized</option>
            {[...store.categories.values()].map((c) => <option key={c.id} value={c.id}>{store.categoryPath(c.id).map((x) => x.name).join(' › ')}</option>)}
          </Select>
          <Select value={vs.status} onChange={(e) => set({ status: e.target.value })} className="h-7">
            <option value="">Any status</option>
            {PRODUCT_FIELD_MAP.get('status')!.options!.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
          </Select>
          {filtered && <Button size="sm" variant="ghost" icon={<X className="size-3.5" />} onClick={() => set({ search: '', type: '', category: '', status: '', collection: '' })}>Clear</Button>}
          <div className="flex-1" />
          {canEdit && (
            <Dropdown
              align="right"
              trigger={(open) => <Button size="sm" icon={<ArrowDownAZ className="size-3.5" />} onClick={open}>Sort manual order by…</Button>}
              items={[
                { label: 'Name', onClick: () => applySort('name') },
                { label: 'SKU', onClick: () => applySort('sku') },
                { label: 'Price (low → high)', onClick: () => applySort('price') },
                { label: 'Date added', onClick: () => applySort('created') },
                { label: 'Category', onClick: () => applySort('category') },
                { divider: true },
                { label: 'Reset to spreadsheet order', onClick: () => applySort('sheet') },
              ]}
            />
          )}
        </div>
        {checkedIds.length > 0 && canEdit && (
          <div className="flex flex-wrap items-center gap-2 px-3 py-1.5 border-b border-line bg-accent-soft text-[13px]">
            <span className="font-medium">{checkedIds.length} selected</span>
            <Button size="xs" onClick={() => setBulk('category')}>Assign category</Button>
            <Button size="xs" onClick={() => setBulk('tags')}>Tags</Button>
            <Button size="xs" onClick={() => setBulk('price')}>Adjust prices</Button>
            <Button size="xs" onClick={() => setBulk('stock')}>Update inventory</Button>
            {collections.length > 0 && (
              <Dropdown
                trigger={(open) => <Button size="xs" icon={<FolderPlus className="size-3" />} onClick={open}>Add to collection</Button>}
                items={collections.map((c) => ({ label: c.name, onClick: () => store.setCollectionProducts(c.id, checkedIds, 'add') }))}
              />
            )}
            {vs.collection && <Button size="xs" onClick={() => store.setCollectionProducts(vs.collection, checkedIds, 'remove')}>Remove from collection</Button>}
            <Button size="xs" variant="ghost" onClick={() => setChecked(new Set())}>Clear selection</Button>
          </div>
        )}
        <div className="flex items-center gap-3 px-3 h-8 border-b border-line text-xs text-fg-muted bg-subtle">
          <input type="checkbox" className="accent-[var(--accent)] ml-6" checked={checkedIds.length > 0 && checkedIds.length === ids.length} onChange={(e) => setChecked(new Set(e.target.checked ? ids : []))} aria-label="Select all" />
          <span className="w-8">#</span>
          <span className="flex-1">Product</span>
          <span className="w-28 hidden md:block">Category</span>
          <span className="w-20 text-right">Price</span>
          <span className="w-16 text-right">Stock</span>
          <span className="w-24 hidden lg:block">Status</span>
        </div>
        <div
          ref={listRef}
          className="flex-1 overflow-y-auto scrollbar-thin relative"
          onScroll={(e) => setScrollTop(e.currentTarget.scrollTop)}
          onDragOver={(e) => {
            if (!dragIds.current) return;
            e.preventDefault();
            const r = e.currentTarget.getBoundingClientRect();
            setDropAt(Math.max(0, Math.min(ids.length, Math.round((e.clientY - r.top + e.currentTarget.scrollTop) / ROW_H))));
          }}
          onDrop={(e) => (e.preventDefault(), onDrop())}
        >
          <div style={{ height: ids.length * ROW_H }} className="relative">
            {ids.slice(first, last + 1).map((id, k) => {
              const i = first + k;
              const p = store.products.get(id)!;
              const thumb = p.featured_image ? store.media.get(p.featured_image)?.thumbUrl : null;
              return (
                <div
                  key={id}
                  className={cx('absolute inset-x-0 flex items-center gap-3 px-3 border-b border-line text-[13px]', checked.has(id) ? 'bg-sel' : 'hover:bg-subtle')}
                  style={{ top: i * ROW_H, height: ROW_H }}
                  draggable={canEdit && !filtered}
                  onDragStart={(e) => {
                    dragIds.current = checked.has(id) ? checkedIds : [id];
                    e.dataTransfer.effectAllowed = 'move';
                    e.dataTransfer.setData('text/plain', p.sku || p.name);
                  }}
                  onDragEnd={() => setDropAt(null)}
                >
                  <GripVertical className={cx('size-3.5 shrink-0', canEdit && !filtered ? 'text-fg-subtle cursor-grab' : 'text-transparent')} />
                  <input type="checkbox" className="accent-[var(--accent)]" checked={checked.has(id)} onChange={() => { const s = new Set(checked); s.has(id) ? s.delete(id) : s.add(id); setChecked(s); }} aria-label={`Select ${p.name}`} />
                  <span className="w-8 text-xs text-fg-subtle tabular-nums">{i + 1}</span>
                  {thumb ? <img src={thumb} alt="" className="size-8 rounded object-cover" loading="lazy" /> : <span className="size-8 rounded bg-muted flex items-center justify-center text-fg-subtle"><ImageIcon className="size-3.5" /></span>}
                  <span className="flex-1 min-w-0">
                    <span className="block truncate font-medium">{p.name || <span className="text-fg-subtle">Untitled</span>}</span>
                    <span className="block text-xs text-fg-subtle truncate">
                      {p.sku} · {optionLabel(PRODUCT_FIELD_MAP.get('product_type')!, p.product_type)}
                      {p.tags.length > 0 && ` · ${p.tags.join(', ')}`}
                    </span>
                  </span>
                  <span className="w-28 hidden md:block text-xs text-fg-muted truncate">{store.categoryPath(p.category_id).map((c) => c.name).join(' › ')}</span>
                  <span className="w-20 text-right tabular-nums">{p.regular_price !== null ? p.regular_price.toFixed(2) : '—'}</span>
                  <span className="w-16 text-right tabular-nums text-fg-muted">{p.stock_quantity ?? '—'}</span>
                  <span className="w-24 hidden lg:block">{p.status ? <Badge>{optionLabel(PRODUCT_FIELD_MAP.get('status')!, p.status)}</Badge> : <span className="text-xs text-fg-subtle">—</span>}</span>
                </div>
              );
            })}
            {dropAt !== null && <div className="absolute inset-x-0 h-0.5 bg-accent z-10" style={{ top: dropAt * ROW_H - 1 }} />}
          </div>
          {filtered && canEdit && <div className="sticky bottom-0 bg-bg/90 px-3 py-1.5 text-xs text-fg-subtle border-t border-line">Clear filters to drag products into a new order. Drag onto a collection on the left to add them.</div>}
        </div>
      </div>
      {bulk && <OrganizeBulk mode={bulk} ids={checkedIds} onClose={() => setBulk(null)} />}
    </div>
  );
}

function OrganizeBulk({ mode, ids, onClose }: { mode: 'price' | 'stock' | 'tags' | 'category'; ids: string[]; onClose: () => void }) {
  const store = useStore();
  const [field, setField] = useState<'regular_price' | 'sale_price'>('regular_price');
  const [op, setOp] = useState<string>(mode === 'tags' ? 'add' : 'set');
  const [amount, setAmount] = useState('');
  const [withVars, setWithVars] = useState(true);
  const [category, setCategory] = useState('');
  const apply = () => {
    if (mode === 'category') store.editProducts(ids.map((id) => ({ id, field: 'category_id', value: category || null })), 'Assign category');
    else if (mode === 'tags') {
      const tags = amount.split(',').map((s) => s.trim()).filter(Boolean);
      store.editProducts(
        ids.map((id) => {
          const cur = store.products.get(id)!.tags;
          const next = op === 'add' ? [...cur, ...tags.filter((t) => !cur.some((c) => c.toLowerCase() === t.toLowerCase()))] : op === 'remove' ? cur.filter((c) => !tags.some((t) => t.toLowerCase() === c.toLowerCase())) : tags;
          return { id, field: 'tags', value: next };
        }),
        'Bulk tags',
      );
    } else {
      const n = Number(amount.replace(',', '.'));
      if (!Number.isFinite(n)) return;
      const key = mode === 'price' ? field : 'stock_quantity';
      const m = (mode === 'stock' && op === 'add' ? 'add' : op) as NumericMode;
      store.editProducts(ids.map((id) => ({ id, field: key, value: applyNumeric((store.products.get(id) as any)[key], m, n, true, key === 'stock_quantity') })), mode === 'price' ? 'Bulk price update' : 'Bulk inventory update');
      if (withVars) {
        const vids = ids.flatMap((id) => store.variationsOf(id).map((v) => v.id));
        store.editVariations(vids.map((vid) => ({ id: vid, field: key, value: applyNumeric((store.variations.get(vid) as any)[key], m, n, true, key === 'stock_quantity') })), 'Bulk variation update');
      }
    }
    onClose();
  };
  const title = { price: 'Adjust prices', stock: 'Update inventory', tags: 'Edit tags', category: 'Assign category' }[mode];
  return (
    <Modal open onClose={onClose} title={`${title} · ${ids.length} products`} footer={<><Button variant="ghost" onClick={onClose}>Cancel</Button><Button variant="primary" onClick={apply}>Apply</Button></>}>
      <div className="space-y-3">
        {mode === 'category' && (
          <Field label="Category">
            <Select className="w-full" value={category} onChange={(e) => setCategory(e.target.value)}>
              <option value="">— No category —</option>
              {[...store.categories.values()].map((c) => <option key={c.id} value={c.id}>{store.categoryPath(c.id).map((x) => x.name).join(' › ')}</option>)}
            </Select>
          </Field>
        )}
        {mode === 'tags' && (
          <>
            <Select className="w-full" value={op} onChange={(e) => setOp(e.target.value)}>
              <option value="add">Add tags</option>
              <option value="remove">Remove tags</option>
              <option value="replace">Replace all tags</option>
            </Select>
            <Input autoFocus placeholder="tag one, tag two" value={amount} onChange={(e) => setAmount(e.target.value)} />
          </>
        )}
        {(mode === 'price' || mode === 'stock') && (
          <>
            {mode === 'price' && (
              <Select className="w-full" value={field} onChange={(e) => setField(e.target.value as any)}>
                <option value="regular_price">Regular price</option>
                <option value="sale_price">Sale price</option>
              </Select>
            )}
            <Select className="w-full" value={op} onChange={(e) => setOp(e.target.value)}>
              <option value="set">Set to</option>
              {mode === 'price' ? (
                <>
                  <option value="inc_pct">Increase by %</option>
                  <option value="dec_pct">Decrease by %</option>
                  <option value="add">Add amount</option>
                  <option value="sub">Subtract amount</option>
                </>
              ) : (
                <>
                  <option value="add">Add quantity</option>
                  <option value="sub">Subtract quantity</option>
                </>
              )}
            </Select>
            <Input autoFocus inputMode="decimal" placeholder="Amount" value={amount} onChange={(e) => setAmount(e.target.value)} />
            <label className="flex items-center gap-2 text-[13px]">
              <input type="checkbox" className="accent-[var(--accent)]" checked={withVars} onChange={(e) => setWithVars(e.target.checked)} /> Also apply to their variations
            </label>
          </>
        )}
      </div>
    </Modal>
  );
}
