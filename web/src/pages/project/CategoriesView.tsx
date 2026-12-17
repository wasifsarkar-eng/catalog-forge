import { useMemo, useState } from 'react';
import { ChevronDown, ChevronRight, FolderTree, Pencil, Plus, Search, Trash2 } from 'lucide-react';
import { useStore } from '../../store/useStore';
import { Button, Checkbox, Empty, IconButton, Input, cx, useUi } from '../../components/ui';
import type { Category } from '../../store/types';

export default function CategoriesView() {
  const store = useStore();
  const ui = useUi();
  const canEdit = store.canEdit;
  const [selId, setSelId] = useState<string | '__none' | null>(null);
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [dragCat, setDragCat] = useState<string | null>(null);
  const [dropOn, setDropOn] = useState<string | null>(null);
  const [checked, setChecked] = useState<Set<string>>(new Set());
  const [q, setQ] = useState('');
  const [showAll, setShowAll] = useState(false);

  const children = useMemo(() => {
    const m = new Map<string | null, Category[]>();
    for (const c of store.categories.values()) m.set(c.parentId, [...(m.get(c.parentId) ?? []), c]);
    for (const l of m.values()) l.sort((a, b) => a.position - b.position || a.name.localeCompare(b.name));
    return m;
  }, [store.dataVersion]); // eslint-disable-line react-hooks/exhaustive-deps
  const counts = useMemo(() => {
    const direct = new Map<string, number>();
    let none = 0;
    for (const p of store.products.values()) {
      if (p.category_id) direct.set(p.category_id, (direct.get(p.category_id) ?? 0) + 1);
      else none++;
    }
    const total = new Map<string, number>();
    const sum = (id: string): number => {
      const n = (direct.get(id) ?? 0) + (children.get(id) ?? []).reduce((s, c) => s + sum(c.id), 0);
      total.set(id, n);
      return n;
    };
    for (const c of children.get(null) ?? []) sum(c.id);
    return { direct, total, none };
  }, [store.dataVersion, children]); // eslint-disable-line react-hooks/exhaustive-deps

  const isDescendant = (id: string, of: string): boolean => {
    let cur = store.categories.get(id);
    let guard = 0;
    while (cur && guard++ < 30) {
      if (cur.parentId === of) return true;
      cur = cur.parentId ? store.categories.get(cur.parentId) : undefined;
    }
    return false;
  };

  const addCategory = async (parentId: string | null) => {
    const name = await ui.prompt({ title: parentId ? `New subcategory of "${store.categories.get(parentId)?.name}"` : 'New category', label: 'Name', confirmLabel: 'Create' });
    if (!name?.trim()) return;
    const siblings = children.get(parentId) ?? [];
    if (siblings.some((s) => s.name.toLowerCase() === name.trim().toLowerCase())) return ui.toast('warning', 'A category with this name already exists here');
    setSelId(store.upsertCategory({ name: name.trim(), parentId, position: (siblings[siblings.length - 1]?.position ?? 0) + 1 }));
  };

  const renderNode = (c: Category, depth: number): React.ReactNode => {
    const kids = children.get(c.id) ?? [];
    const open = !collapsed.has(c.id);
    return (
      <div key={c.id}>
        <div
          draggable={canEdit}
          onDragStart={(e) => {
            setDragCat(c.id);
            e.dataTransfer.setData('text/x-cat', c.id);
          }}
          onDragOver={(e) => {
            if (dragCat && dragCat !== c.id && !isDescendant(c.id, dragCat)) {
              e.preventDefault();
              setDropOn(c.id);
            } else if (e.dataTransfer.types.includes('text/x-products')) {
              e.preventDefault();
              setDropOn(c.id);
            }
          }}
          onDragLeave={() => setDropOn(null)}
          onDrop={(e) => {
            e.preventDefault();
            setDropOn(null);
            const prods = e.dataTransfer.getData('text/x-products');
            if (prods) {
              const ids = JSON.parse(prods) as string[];
              store.editProducts(ids.map((id) => ({ id, field: 'category_id', value: c.id })), 'Assign category');
              ui.toast('success', `Moved ${ids.length} product${ids.length === 1 ? '' : 's'} to ${c.name}`);
            } else if (dragCat && dragCat !== c.id) store.upsertCategory({ id: dragCat, parentId: c.id });
            setDragCat(null);
          }}
          onClick={() => setSelId(c.id)}
          className={cx('group flex items-center gap-1 h-8 pr-2 rounded-md cursor-pointer text-[13px]', selId === c.id ? 'bg-accent-soft' : 'hover:bg-hover', dropOn === c.id && 'ring-2 ring-accent')}
          style={{ paddingLeft: 6 + depth * 16 }}
        >
          <button
            className="size-4 flex items-center justify-center text-fg-subtle"
            onClick={(e) => {
              e.stopPropagation();
              const s = new Set(collapsed);
              s.has(c.id) ? s.delete(c.id) : s.add(c.id);
              setCollapsed(s);
            }}
            aria-label={open ? 'Collapse' : 'Expand'}
          >
            {kids.length ? open ? <ChevronDown className="size-3.5" /> : <ChevronRight className="size-3.5" /> : null}
          </button>
          <span className="flex-1 truncate">{c.name}</span>
          <span className="text-xs text-fg-subtle tabular-nums">{counts.total.get(c.id) ?? 0}</span>
          {canEdit && (
            <span className="hidden group-hover:flex items-center">
              <IconButton label="Add subcategory" className="size-6" onClick={(e) => (e.stopPropagation(), addCategory(c.id))}>
                <Plus className="size-3" />
              </IconButton>
              <IconButton
                label="Rename"
                className="size-6"
                onClick={async (e) => {
                  e.stopPropagation();
                  const name = await ui.prompt({ title: 'Rename category', label: 'Name', initial: c.name, confirmLabel: 'Rename' });
                  if (name?.trim()) store.upsertCategory({ id: c.id, name: name.trim() });
                }}
              >
                <Pencil className="size-3" />
              </IconButton>
              <IconButton
                label="Delete"
                className="size-6"
                onClick={async (e) => {
                  e.stopPropagation();
                  const n = counts.total.get(c.id) ?? 0;
                  const parent = c.parentId ? store.categories.get(c.parentId)?.name : null;
                  if (await ui.confirm({ title: `Delete "${c.name}"${kids.length ? ' and its subcategories' : ''}?`, message: n ? `${n} product(s) will move to ${parent ? `"${parent}"` : 'Uncategorized'}.` : 'No products use it.', danger: true, confirmLabel: 'Delete' })) {
                    store.deleteCategory(c.id).catch((err) => ui.toast('error', err.message));
                    if (selId === c.id) setSelId(null);
                  }
                }}
              >
                <Trash2 className="size-3" />
              </IconButton>
            </span>
          )}
        </div>
        {open && kids.map((k) => renderNode(k, depth + 1))}
      </div>
    );
  };

  // Products panel: products in the selected category (or all, to assign)
  const products = useMemo(() => {
    let list = store.sheetOrder().map((id) => store.products.get(id)!);
    if (!showAll) {
      if (selId === '__none') list = list.filter((p) => !p.category_id);
      else if (selId) list = list.filter((p) => p.category_id === selId || (p.category_id && isDescendant(p.category_id, selId)));
    }
    if (q) {
      const t = q.toLowerCase();
      list = list.filter((p) => p.name.toLowerCase().includes(t) || p.sku.toLowerCase().includes(t));
    }
    return list;
  }, [store.dataVersion, selId, q, showAll]); // eslint-disable-line react-hooks/exhaustive-deps
  const sel = selId && selId !== '__none' ? store.categories.get(selId) : undefined;
  const checkedIds = products.filter((p) => checked.has(p.id)).map((p) => p.id);

  return (
    <div className="h-full flex">
      <div className="w-80 shrink-0 border-r border-line flex flex-col">
        <div className="flex items-center justify-between px-3 h-10 border-b border-line">
          <span className="text-xs font-medium text-fg-muted">Category tree · drag to nest</span>
          {canEdit && (
            <Button size="xs" icon={<Plus className="size-3" />} onClick={() => addCategory(null)}>
              New
            </Button>
          )}
        </div>
        <div
          className="flex-1 overflow-y-auto p-1.5"
          onDragOver={(e) => dragCat && (e.preventDefault(), setDropOn('__root'))}
          onDrop={(e) => {
            if (dropOn === '__root' && dragCat) {
              e.preventDefault();
              store.upsertCategory({ id: dragCat, parentId: null });
            }
            setDragCat(null);
            setDropOn(null);
          }}
        >
          <button onClick={() => setSelId('__none')} className={cx('w-full flex items-center h-8 px-2.5 rounded-md text-[13px]', selId === '__none' ? 'bg-accent-soft' : 'hover:bg-hover')}>
            <span className="flex-1 text-left text-fg-muted italic">Uncategorized</span>
            <span className={cx('text-xs tabular-nums', counts.none ? 'text-warn' : 'text-fg-subtle')}>{counts.none}</span>
          </button>
          {(children.get(null) ?? []).map((c) => renderNode(c, 0))}
          {!store.categories.size && <Empty icon={<FolderTree className="size-6" />} title="No categories">Create categories here or type them in the Category / Subcategory columns.</Empty>}
          {dragCat && <div className={cx('mt-2 rounded-md border-2 border-dashed px-3 py-2 text-xs text-center', dropOn === '__root' ? 'border-accent text-accent' : 'border-line text-fg-subtle')}>Drop here to make it a top-level category</div>}
        </div>
      </div>
      <div className="flex-1 min-w-0 flex flex-col">
        <div className="flex flex-wrap items-center gap-2 px-3 py-2 border-b border-line">
          <span className="font-medium text-[13px]">{showAll ? 'All products' : sel ? store.categoryPath(sel.id).map((c) => c.name).join(' › ') : selId === '__none' ? 'Uncategorized products' : 'All products'}</span>
          <span className="text-xs text-fg-subtle">{products.length.toLocaleString()}</span>
          <Checkbox checked={showAll} onChange={setShowAll} label={<span className="text-xs">Show all products</span>} />
          <div className="relative">
            <Search className="size-3.5 absolute left-2 top-2 text-fg-subtle" />
            <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search" className="h-7 pl-7 w-44" />
          </div>
          <div className="flex-1" />
          {canEdit && checkedIds.length > 0 && (
            <>
              <span className="text-xs font-medium">{checkedIds.length} selected</span>
              {sel && (
                <Button size="sm" variant="primary" onClick={() => (store.editProducts(checkedIds.map((id) => ({ id, field: 'category_id', value: sel.id })), 'Assign category'), setChecked(new Set()))}>
                  Move to “{sel.name}”
                </Button>
              )}
              <Button size="sm" onClick={() => (store.editProducts(checkedIds.map((id) => ({ id, field: 'category_id', value: null })), 'Remove category'), setChecked(new Set()))}>
                Remove category
              </Button>
            </>
          )}
        </div>
        <div className="flex-1 overflow-y-auto">
          <table className="w-full text-[13px]">
            <thead className="sticky top-0 bg-subtle text-xs text-fg-muted">
              <tr>
                <th className="w-8 px-3 py-1.5">
                  <input type="checkbox" className="accent-[var(--accent)]" checked={checkedIds.length > 0 && checkedIds.length === products.length} onChange={(e) => setChecked(new Set(e.target.checked ? products.map((p) => p.id) : []))} aria-label="Select all" />
                </th>
                <th className="text-left font-medium px-2 py-1.5">Product</th>
                <th className="text-left font-medium px-2 py-1.5">SKU</th>
                <th className="text-left font-medium px-2 py-1.5">Category</th>
              </tr>
            </thead>
            <tbody>
              {products.slice(0, 2000).map((p) => (
                <tr
                  key={p.id}
                  className="border-b border-line hover:bg-subtle"
                  draggable={canEdit}
                  onDragStart={(e) => e.dataTransfer.setData('text/x-products', JSON.stringify(checked.has(p.id) ? checkedIds : [p.id]))}
                >
                  <td className="px-3 py-1.5">
                    <input type="checkbox" className="accent-[var(--accent)]" checked={checked.has(p.id)} onChange={() => { const s = new Set(checked); s.has(p.id) ? s.delete(p.id) : s.add(p.id); setChecked(s); }} aria-label={`Select ${p.name}`} />
                  </td>
                  <td className="px-2 py-1.5 truncate max-w-0 w-1/2">{p.name || <span className="text-fg-subtle">Untitled</span>}</td>
                  <td className="px-2 py-1.5 text-fg-muted">{p.sku}</td>
                  <td className="px-2 py-1.5 text-fg-muted truncate max-w-0">{store.categoryPath(p.category_id).map((c) => c.name).join(' › ') || <span className="text-warn">—</span>}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {products.length > 2000 && <div className="p-3 text-xs text-fg-subtle">Showing the first 2,000 — use search or the spreadsheet's bulk edit for larger selections.</div>}
          <div className="p-3 text-xs text-fg-subtle">Tip: drag products (or a selection) onto a category in the tree to move them.</div>
        </div>
      </div>
    </div>
  );
}
