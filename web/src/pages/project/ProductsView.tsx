import { useCallback, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Columns3, Copy, FileUp, Filter, MessageSquare, Pencil, Plus, Search, Trash2, X } from 'lucide-react';
import { useStore } from '../../store/useStore';
import { DataGrid, type GridEdit } from '../../grid/DataGrid';
import { buildProductColumns, issueLookup, productFieldDefs } from '../../grid/columns';
import { Button, Checkbox, Dropdown, IconButton, Input, Popover, Select, cx, useUi, type MenuItem } from '../../components/ui';
import { DEFAULT_PRODUCT_VIEW, filterProducts, isFiltered, type ProductViewState } from './filters';
import { CommentsPanel } from './CommentsPanel';
import { ImageEditor } from './MediaPicker';
import { AttributeEditor } from './AttributeEditor';
import { BulkEditDialog } from './BulkEdit';
import { ImportDialog } from './ImportDialog';
import { useSaveSettings } from './useProjectSettings';
import { PRODUCT_TYPES } from '@shared/fields';
import { ISSUE_LABELS, missingLabel } from '@shared/validation';
import type { ColumnLayoutEntry } from '@shared/types';

export default function ProductsView() {
  const store = useStore();
  const ui = useUi();
  const nav = useNavigate();
  const saveSettings = useSaveSettings();
  const vs: ProductViewState = store.getView('products', DEFAULT_PRODUCT_VIEW);
  const setVs = useCallback((p: Partial<ProductViewState>) => store.setView('products', p), [store]);
  const [selection, setSelection] = useState<{ rowIds: string[]; active: { rowId: string; key: string } | null }>({ rowIds: [], active: null });
  const [commentsOpen, setCommentsOpen] = useState(false);
  const [commentTarget, setCommentTarget] = useState<{ productId: string; field: string } | null>(null);
  const [imageFor, setImageFor] = useState<string | null>(null);
  const [attrsFor, setAttrsFor] = useState<string | null>(null);
  const [bulk, setBulk] = useState(false);
  const [importing, setImporting] = useState(false);
  const canEdit = store.canEdit;

  const columns = useMemo(
    () => buildProductColumns(store, { openImage: (id) => setImageFor(id), openAttributes: (id) => setAttrsFor(id) }, { hidden: vs.hidden, widths: vs.widths }),
    [store.dataVersion, store.project.settings, vs.hidden, vs.widths], // eslint-disable-line react-hooks/exhaustive-deps
  );
  const rowIds = useMemo(() => filterProducts(store, vs, columns), [store.dataVersion, vs, columns]); // eslint-disable-line react-hooks/exhaustive-deps
  const issues = useMemo(() => issueLookup(store), [store.dataVersion]); // eslint-disable-line react-hooks/exhaustive-deps
  const comments = useMemo(() => {
    const m = new Map<string, number>();
    for (const e of store.commentIndex) if (e.productId && !e.variationId && e.open) m.set(`${e.productId}|${e.field ?? '_'}`, (m.get(`${e.productId}|${e.field ?? '_'}`) ?? 0) + e.open);
    return (rowId: string, key: string) => (m.get(`${rowId}|${key}`) ?? 0) + (key === 'name' ? (m.get(`${rowId}|_`) ?? 0) : 0);
  }, [store.commentIndex]);
  const filtered = isFiltered(vs);
  const selected = selection.rowIds;

  const onEdit = useCallback((edits: GridEdit[], label: string) => store.editProducts(edits.map((e) => ({ id: e.rowId, field: e.key, value: e.value })), label), [store]);

  const layout = (): ColumnLayoutEntry[] => {
    const cur = store.project.settings.columns?.products;
    return cur?.length ? cur : productFieldDefs(store).map((f) => ({ key: f.key }));
  };

  const headerMenu = (key: string): MenuItem[] => {
    const isCf = key.startsWith('cf:');
    const idx = columns.findIndex((c) => c.key === key);
    const col = columns[idx];
    return [
      { label: 'Sort A → Z', onClick: () => setVs({ sort: { key, dir: 'asc' } }) },
      { label: 'Sort Z → A', onClick: () => setVs({ sort: { key, dir: 'desc' } }) },
      ...(vs.sort?.key === key ? [{ label: 'Clear sort', onClick: () => setVs({ sort: null }) }] : []),
      { divider: true },
      {
        label: vs.colFilters[key] ? `Filter: "${vs.colFilters[key]}"…` : 'Filter this column…',
        icon: <Filter className="size-3.5" />,
        onClick: async () => {
          const v = await ui.prompt({ title: `Filter ${col.title}`, label: 'Contains (or type "(empty)" / "(not empty)")', initial: vs.colFilters[key] ?? '', confirmLabel: 'Apply' });
          if (v !== null) setVs({ colFilters: { ...vs.colFilters, [key]: v } });
        },
      },
      { label: 'Freeze up to this column', onClick: () => setVs({ frozen: idx + 1 }) },
      ...(vs.frozen ? [{ label: 'Unfreeze columns', onClick: () => setVs({ frozen: 0 }) }] : []),
      { label: 'Hide for me', onClick: () => setVs({ hidden: [...vs.hidden, key] }) },
      { divider: true },
      {
        label: 'Rename column…',
        disabled: !canEdit,
        icon: <Pencil className="size-3.5" />,
        onClick: async () => {
          const v = await ui.prompt({ title: 'Rename column', label: 'Column name (shown to everyone in this project)', initial: col.title, confirmLabel: 'Rename' });
          if (!v?.trim()) return;
          if (isCf) store.upsertCustomField({ id: key.slice(3), name: v.trim() });
          else saveSettings({ columns: { ...store.project.settings.columns, products: layout().map((l) => (l.key === key ? { ...l, label: v.trim() } : l)) } });
        },
      },
      {
        label: isCf ? 'Delete custom column…' : 'Remove from project',
        danger: true,
        disabled: !canEdit,
        onClick: async () => {
          if (isCf) {
            if (await ui.confirm({ title: `Delete column "${col.title}"?`, message: 'The column is removed for everyone. Values already entered are kept in the database and can be recovered by re-creating the field.', danger: true, confirmLabel: 'Delete' }))
              store.deleteCustomField(key.slice(3));
          } else saveSettings({ columns: { ...store.project.settings.columns, products: layout().map((l) => (l.key === key ? { ...l, hidden: true } : l)) } });
        },
      },
    ];
  };

  const onColumnMove = (key: string, beforeKey: string | null) => {
    if (!canEdit) return;
    const l = layout().filter((x) => x.key !== key);
    const moving = layout().find((x) => x.key === key) ?? { key };
    const i = beforeKey ? l.findIndex((x) => x.key === beforeKey) : l.length;
    l.splice(i < 0 ? l.length : i, 0, moving);
    saveSettings({ columns: { ...store.project.settings.columns, products: l } });
  };

  const addCustomColumn = async () => {
    const name = await ui.prompt({ title: 'Add custom column', label: 'Column name', placeholder: 'e.g. Country of origin', confirmLabel: 'Add column' });
    if (!name?.trim()) return;
    const id = store.upsertCustomField({ name: name.trim(), fieldType: 'text' });
    saveSettings({ columns: { ...store.project.settings.columns, products: [...layout(), { key: `cf:${id}` }] } });
  };

  const deleteRows = async (ids: string[]) => {
    if (ids.length > 1 && !(await ui.confirm({ title: `Delete ${ids.length} products?`, message: 'Their variations are hidden too. You can undo, or restore them later from History.', danger: true, confirmLabel: 'Delete' }))) return;
    store.deleteProducts(ids);
    ui.toast('success', `Deleted ${ids.length} product${ids.length === 1 ? '' : 's'}`, { label: 'Undo', onClick: () => store.undo() });
  };

  const activeTarget = commentTarget ?? (selection.active ? { productId: selection.active.rowId, field: selection.active.key } : null);
  const { completion } = store.validation();

  const quickOptions = [
    { value: 'all', label: 'All products' },
    { value: 'errors', label: `With errors (${completion.summary.productsWithErrors})` },
    { value: 'warnings', label: 'With warnings' },
    { value: 'incomplete', label: `Incomplete (${completion.summary.incompleteProducts})` },
    { value: 'complete', label: `Complete (${completion.summary.completeProducts})` },
    { value: 'comments', label: 'With open comments' },
    ...completion.summary.missing.map((m) => ({ value: `missing:${m.field}`, label: `${m.label} (${m.count})` })),
    ...completion.summary.issuesByCode.map((m) => ({ value: `issue:${m.code}`, label: `${ISSUE_LABELS[m.code] ?? m.code} (${m.count})` })),
  ];
  if (vs.quick !== 'all' && !quickOptions.some((o) => o.value === vs.quick))
    quickOptions.push({ value: vs.quick, label: vs.quick.startsWith('missing:') ? missingLabel(vs.quick.slice(8)) : (ISSUE_LABELS[vs.quick.slice(6)] ?? vs.quick) });

  const allFields = productFieldDefs(store);

  return (
    <div className="h-full flex flex-col">
      <div className="flex flex-wrap items-center gap-2 px-3 py-2 border-b border-line shrink-0">
        <div className="relative">
          <Search className="size-3.5 absolute left-2 top-2 text-fg-subtle" />
          <Input value={vs.search} onChange={(e) => setVs({ search: e.target.value })} placeholder="Search name, SKU, brand, tags…" className="h-7 pl-7 w-56" />
        </div>
        <Select value={vs.quick} onChange={(e) => setVs({ quick: e.target.value })} className={cx('h-7 max-w-56', vs.quick !== 'all' && 'border-accent text-accent')}>
          {quickOptions.map((o) => (
            <option key={o.value} value={o.value}>{o.label}</option>
          ))}
        </Select>
        <Select value={vs.type} onChange={(e) => setVs({ type: e.target.value })} className={cx('h-7', vs.type && 'border-accent text-accent')}>
          <option value="">All types</option>
          {PRODUCT_TYPES.map((t) => (
            <option key={t.value} value={t.value}>{t.label}</option>
          ))}
        </Select>
        <Select value={vs.category} onChange={(e) => setVs({ category: e.target.value })} className={cx('h-7 max-w-44', vs.category && 'border-accent text-accent')}>
          <option value="">All categories</option>
          <option value="__none">Uncategorized</option>
          {[...store.categories.values()]
            .sort((a, b) => store.categoryPath(a.id).map((c) => c.name).join('/').localeCompare(store.categoryPath(b.id).map((c) => c.name).join('/')))
            .map((c) => (
              <option key={c.id} value={c.id}>{store.categoryPath(c.id).map((x) => x.name).join(' › ')}</option>
            ))}
        </Select>
        {(filtered || vs.sort) && (
          <Button size="sm" variant="ghost" icon={<X className="size-3.5" />} onClick={() => setVs({ search: '', quick: 'all', type: '', category: '', status: '', collection: '', colFilters: {}, sort: null })}>
            Clear
          </Button>
        )}
        <div className="flex-1" />
        <span className="text-xs text-fg-subtle tabular-nums">
          {filtered ? `${rowIds.length.toLocaleString()} of ${store.products.size.toLocaleString()}` : `${store.products.size.toLocaleString()} products`}
          {selected.length > 1 && ` · ${selected.length.toLocaleString()} selected`}
        </span>
        {canEdit && selected.length > 0 && (
          <>
            <Button size="sm" icon={<Pencil className="size-3.5" />} onClick={() => setBulk(true)}>
              Bulk edit
            </Button>
            <IconButton label="Duplicate selected" onClick={() => store.duplicateProducts(selected)}>
              <Copy className="size-4" />
            </IconButton>
            <IconButton label="Delete selected" onClick={() => deleteRows(selected)}>
              <Trash2 className="size-4" />
            </IconButton>
          </>
        )}
        <Popover
          align="right"
          width={300}
          trigger={(toggle) => (
            <Button size="sm" icon={<Columns3 className="size-3.5" />} onClick={toggle}>
              Columns
            </Button>
          )}
        >
          {() => (
            <div className="p-2">
              <div className="flex items-center justify-between px-1 pb-2">
                <span className="text-xs font-medium text-fg-muted">Visible columns</span>
                <span className="flex items-center gap-1 text-xs">
                  Freeze
                  <Select className="h-6 text-xs" value={vs.frozen} onChange={(e) => setVs({ frozen: Number(e.target.value) })}>
                    {[0, 1, 2, 3, 4].map((n) => (
                      <option key={n} value={n}>{n}</option>
                    ))}
                  </Select>
                </span>
              </div>
              <div className="max-h-80 overflow-y-auto space-y-0.5">
                {allFields.map((f) => (
                  <div key={f.key} className="flex items-center gap-2 px-1 h-7 rounded hover:bg-hover">
                    <Checkbox
                      checked={!f.hidden && !vs.hidden.includes(f.key)}
                      onChange={(v) => {
                        if (f.hidden) {
                          if (v && canEdit) saveSettings({ columns: { ...store.project.settings.columns, products: [...layout().filter((l) => l.key !== f.key), { key: f.key }] } });
                          return;
                        }
                        setVs({ hidden: v ? vs.hidden.filter((h) => h !== f.key) : [...vs.hidden, f.key] });
                      }}
                      label={
                        <span className="text-[13px]">
                          {f.label}
                          {f.hidden && <span className="text-fg-subtle text-xs"> (removed)</span>}
                        </span>
                      }
                    />
                  </div>
                ))}
              </div>
              {canEdit && (
                <Button size="sm" variant="ghost" className="w-full mt-2" icon={<Plus className="size-3.5" />} onClick={addCustomColumn}>
                  Add custom column
                </Button>
              )}
              <p className="text-[11px] text-fg-subtle px-1 pt-2">Drag column headers to reorder. Unticking hides a column just for you.</p>
            </div>
          )}
        </Popover>
        {canEdit && (
          <>
            <Button size="sm" icon={<FileUp className="size-3.5" />} onClick={() => setImporting(true)}>
              Import
            </Button>
            <Dropdown
              align="right"
              trigger={(open) => (
                <Button size="sm" variant="primary" icon={<Plus className="size-3.5" />} onClick={open}>
                  Add
                </Button>
              )}
              items={[
                { label: 'Add 1 row', onClick: () => store.createProducts([{}]) },
                { label: 'Add 10 rows', onClick: () => store.createProducts(Array.from({ length: 10 }, () => ({}))) },
                { label: 'Add 50 rows', onClick: () => store.createProducts(Array.from({ length: 50 }, () => ({}))) },
                { divider: true },
                { label: 'Add custom column…', onClick: addCustomColumn },
              ]}
            />
          </>
        )}
        <IconButton label="Comments" active={commentsOpen} onClick={() => setCommentsOpen(!commentsOpen)}>
          <MessageSquare className="size-4" />
        </IconButton>
      </div>
      <div className="flex-1 min-h-0 flex">
        <div className="flex-1 min-w-0">
          <DataGrid
            rowIds={rowIds}
            columns={columns}
            version={store.dataVersion}
            frozenCount={vs.frozen}
            readOnly={!canEdit}
            cellIssues={issues}
            cellComments={comments}
            onEdit={onEdit}
            onAppendRows={canEdit ? (n) => store.createProducts(Array.from({ length: n }, () => ({})), {}, n > 1 ? `Paste ${n} new rows` : 'Add row') : undefined}
            onInsertRows={(anchor, where, n) => store.createProducts(Array.from({ length: n }, () => ({})), where === 'above' ? { beforeId: anchor } : { afterId: anchor })}
            onDeleteRows={deleteRows}
            onDuplicateRows={(ids) => store.duplicateProducts(ids)}
            onMoveRows={!filtered && !vs.sort ? (ids, before) => store.moveProducts(ids, before, 'sheet') : undefined}
            onUndo={() => store.undo()}
            onRedo={() => store.redo()}
            onColumnResize={(key, w) => setVs({ widths: { ...vs.widths, [key]: w } })}
            onColumnMove={canEdit ? onColumnMove : undefined}
            headerMenu={headerMenu}
            sort={vs.sort}
            onSelectionChange={setSelection}
            onOpenComments={(rowId, key) => {
              setCommentTarget({ productId: rowId, field: key });
              setCommentsOpen(true);
            }}
            contextItems={(ids) => [
              { label: 'Edit images…', onClick: () => setImageFor(ids[0]) },
              { label: 'Edit attributes & variations…', onClick: () => setAttrsFor(ids[0]) },
              { label: 'Show variations', onClick: () => (store.setView('variations', { product: ids[0] }), nav(`/projects/${store.projectId}/variations`)) },
            ]}
            addRowLabel="New product"
            emptyState={
              <div className="text-center text-fg-muted text-[13px] py-10">
                {filtered ? 'No products match the current filters.' : canEdit ? 'Paste rows from Excel or Google Sheets (Ctrl+V), import a file, or click “New product”.' : 'No products yet.'}
              </div>
            }
          />
        </div>
        {commentsOpen && (
          <CommentsPanel
            target={activeTarget ? { productId: activeTarget.productId, variationId: null, field: activeTarget.field } : null}
            onClose={() => {
              setCommentsOpen(false);
              setCommentTarget(null);
            }}
          />
        )}
      </div>
      {imageFor && <ImageEditor target={{ kind: 'product', id: imageFor }} onClose={() => setImageFor(null)} />}
      {attrsFor && <AttributeEditor productId={attrsFor} onClose={() => setAttrsFor(null)} />}
      {bulk && (
        <BulkEditDialog
          columns={columns}
          rowCount={selected.length}
          numericKeys={new Set(['regular_price', 'sale_price', 'cost_price', 'stock_quantity', 'weight', 'length', 'width', 'height'])}
          listKeys={new Set(['tags'])}
          getNumber={(i, key) => (store.products.get(selected[i]) as any)?.[key] ?? null}
          getList={(i, key) => (store.products.get(selected[i]) as any)?.[key] ?? []}
          onApply={(val, key) => store.editProducts(selected.map((id, i) => ({ id, field: key, value: val(i) })), `Bulk edit ${key}`)}
          onClose={() => setBulk(false)}
        />
      )}
      {importing && <ImportDialog onClose={() => setImporting(false)} />}
    </div>
  );
}
