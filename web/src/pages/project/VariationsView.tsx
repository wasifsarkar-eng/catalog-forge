import { useCallback, useMemo, useState } from 'react';
import { Layers, MessageSquare, Pencil, Plus, Search, Trash2, Wand2, X } from 'lucide-react';
import { useStore } from '../../store/useStore';
import { DataGrid, type GridEdit } from '../../grid/DataGrid';
import { buildVariationColumns, issueLookup } from '../../grid/columns';
import { Button, Empty, IconButton, Input, Modal, Select, cx, useUi } from '../../components/ui';
import { BulkEditDialog } from './BulkEdit';
import { ImageEditor } from './MediaPicker';
import { AttributeEditor } from './AttributeEditor';
import { CommentsPanel } from './CommentsPanel';
import { cartesian, comboKey, MAX_COMBINATIONS } from '@shared/attributes';

interface VarView {
  search: string;
  product: string;
  quick: string;
  widths: Record<string, number>;
  hidden: string[];
}
const DEFAULT: VarView = { search: '', product: '', quick: 'all', widths: {}, hidden: [] };

export default function VariationsView() {
  const store = useStore();
  const ui = useUi();
  const vs: VarView = store.getView('variations', DEFAULT);
  const setVs = useCallback((p: Partial<VarView>) => store.setView('variations', p), [store]);
  const [selection, setSelection] = useState<{ rowIds: string[]; active: { rowId: string; key: string } | null }>({ rowIds: [], active: null });
  const [bulk, setBulk] = useState(false);
  const [imageFor, setImageFor] = useState<string | null>(null);
  const [generator, setGenerator] = useState(false);
  const [attrsFor, setAttrsFor] = useState<string | null>(null);
  const [comments, setComments] = useState(false);
  const canEdit = store.canEdit;

  const columns = useMemo(() => buildVariationColumns(store, { openImage: (id) => setImageFor(id) }, { widths: vs.widths, hidden: vs.hidden }), [store.dataVersion, vs.widths, vs.hidden]); // eslint-disable-line react-hooks/exhaustive-deps
  const issues = useMemo(() => issueLookup(store), [store.dataVersion]); // eslint-disable-line react-hooks/exhaustive-deps
  const rowIds = useMemo(() => {
    let ids = store.variationOrder();
    if (vs.product) ids = ids.filter((id) => store.variations.get(id)!.productId === vs.product);
    if (vs.quick === 'errors') {
      const { validation } = store.validation();
      ids = ids.filter((id) => (validation.byEntity.get(id) ?? []).some((i) => i.severity === 'error'));
    } else if (vs.quick === 'disabled') ids = ids.filter((id) => !store.variations.get(id)!.enabled);
    else if (vs.quick === 'noprice') ids = ids.filter((id) => store.variations.get(id)!.regular_price === null);
    else if (vs.quick === 'nostock') ids = ids.filter((id) => store.variations.get(id)!.stock_quantity === null);
    else if (vs.quick === 'noimage') ids = ids.filter((id) => !store.variations.get(id)!.image);
    if (vs.search.trim()) {
      const t = vs.search.toLowerCase();
      ids = ids.filter((id) => {
        const v = store.variations.get(id)!;
        const p = store.products.get(v.productId);
        return `${v.sku} ${p?.sku} ${p?.name} ${Object.values(v.attrs).join(' ')} ${v.barcode}`.toLowerCase().includes(t);
      });
    }
    return ids;
  }, [store.dataVersion, vs.product, vs.quick, vs.search]); // eslint-disable-line react-hooks/exhaustive-deps

  const variableProducts = useMemo(() => store.sheetOrder().map((id) => store.products.get(id)!).filter((p) => p.product_type === 'variable'), [store.dataVersion]); // eslint-disable-line react-hooks/exhaustive-deps
  const onEdit = useCallback((edits: GridEdit[], label: string) => store.editVariations(edits.map((e) => ({ id: e.rowId, field: e.key, value: e.value })), label), [store]);
  const selected = selection.rowIds;
  const filtered = !!(vs.search || vs.product || vs.quick !== 'all');

  const commentsIdx = useMemo(() => {
    const m = new Map<string, number>();
    for (const e of store.commentIndex) if (e.variationId && e.open) m.set(`${e.variationId}|${e.field ?? '_'}`, (m.get(`${e.variationId}|${e.field ?? '_'}`) ?? 0) + e.open);
    return (rowId: string, key: string) => (m.get(`${rowId}|${key}`) ?? 0) + (key === 'sku' ? (m.get(`${rowId}|_`) ?? 0) : 0);
  }, [store.commentIndex]);

  if (!store.variations.size && !variableProducts.length)
    return (
      <Empty icon={<Layers className="size-8" />} title="No variable products yet">
        Set a product's type to <strong>Variable</strong>, give it attributes such as Size and Color (double-click the Attributes cell), then generate every combination here.
      </Empty>
    );

  const active = selection.active ? store.variations.get(selection.active.rowId) : undefined;

  return (
    <div className="h-full flex flex-col">
      <div className="flex flex-wrap items-center gap-2 px-3 py-2 border-b border-line shrink-0">
        <div className="relative">
          <Search className="size-3.5 absolute left-2 top-2 text-fg-subtle" />
          <Input value={vs.search} onChange={(e) => setVs({ search: e.target.value })} placeholder="Search SKU, parent, values…" className="h-7 pl-7 w-52" />
        </div>
        <Select value={vs.product} onChange={(e) => setVs({ product: e.target.value })} className={cx('h-7 max-w-64', vs.product && 'border-accent text-accent')}>
          <option value="">All parent products</option>
          {variableProducts.map((p) => (
            <option key={p.id} value={p.id}>{p.sku ? `${p.sku} — ` : ''}{p.name || 'Untitled'}</option>
          ))}
        </Select>
        <Select value={vs.quick} onChange={(e) => setVs({ quick: e.target.value })} className={cx('h-7', vs.quick !== 'all' && 'border-accent text-accent')}>
          <option value="all">All variations</option>
          <option value="errors">With errors</option>
          <option value="noprice">Missing price</option>
          <option value="nostock">Missing stock</option>
          <option value="noimage">Without image</option>
          <option value="disabled">Disabled combinations</option>
        </Select>
        {filtered && (
          <Button size="sm" variant="ghost" icon={<X className="size-3.5" />} onClick={() => setVs({ search: '', product: '', quick: 'all' })}>
            Clear
          </Button>
        )}
        <div className="flex-1" />
        <span className="text-xs text-fg-subtle tabular-nums">
          {filtered ? `${rowIds.length.toLocaleString()} of ${store.variations.size.toLocaleString()}` : `${store.variations.size.toLocaleString()} variations`}
          {selected.length > 1 && ` · ${selected.length} selected`}
        </span>
        {canEdit && selected.length > 0 && (
          <>
            <Button size="sm" icon={<Pencil className="size-3.5" />} onClick={() => setBulk(true)}>
              Bulk edit
            </Button>
            <Button size="sm" variant="ghost" onClick={() => store.editVariations(selected.map((id) => ({ id, field: 'enabled', value: true })), 'Enable')}>Enable</Button>
            <Button size="sm" variant="ghost" onClick={() => store.editVariations(selected.map((id) => ({ id, field: 'enabled', value: false })), 'Disable')}>Disable</Button>
            <IconButton
              label="Delete selected"
              onClick={async () => {
                if (selected.length > 1 && !(await ui.confirm({ title: `Delete ${selected.length} variations?`, message: 'Tip: disabling keeps them for later. You can undo deletes.', danger: true, confirmLabel: 'Delete' }))) return;
                store.deleteVariations(selected);
              }}
            >
              <Trash2 className="size-4" />
            </IconButton>
          </>
        )}
        {canEdit && (
          <Button size="sm" variant="primary" icon={<Wand2 className="size-3.5" />} onClick={() => setGenerator(true)}>
            Generate variations
          </Button>
        )}
        <IconButton label="Comments" active={comments} onClick={() => setComments(!comments)}>
          <MessageSquare className="size-4" />
        </IconButton>
      </div>
      <div className="flex-1 min-h-0 flex">
        <div className="flex-1 min-w-0">
          <DataGrid
            rowIds={rowIds}
            columns={columns}
            version={store.dataVersion}
            frozenCount={3}
            readOnly={!canEdit}
            cellIssues={issues}
            cellComments={commentsIdx}
            onEdit={onEdit}
            onDeleteRows={(ids) => store.deleteVariations(ids)}
            onUndo={() => store.undo()}
            onRedo={() => store.redo()}
            onColumnResize={(key, w) => setVs({ widths: { ...vs.widths, [key]: w } })}
            onSelectionChange={setSelection}
            onOpenComments={() => setComments(true)}
            headerMenu={(key) => [{ label: 'Hide column for me', onClick: () => setVs({ hidden: [...vs.hidden, key] }) }, ...(vs.hidden.length ? [{ label: 'Show all columns', onClick: () => setVs({ hidden: [] }) }] : [])]}
            contextItems={(ids) => {
              const v = store.variations.get(ids[0]);
              return v
                ? [
                    { label: 'Add variation to this product', icon: <Plus className="size-3.5" />, onClick: () => store.createVariations(v.productId, [{ sku: '' }]) },
                    { label: 'Edit parent attributes…', onClick: () => setAttrsFor(v.productId) },
                    { label: 'Show only this product', onClick: () => setVs({ product: v.productId }) },
                  ]
                : [];
            }}
            emptyState={<div className="text-center text-fg-muted text-[13px] py-10">{filtered ? 'No variations match.' : 'No variations yet — use “Generate variations”.'}</div>}
          />
        </div>
        {comments && <CommentsPanel target={active ? { productId: active.productId, variationId: active.id, field: selection.active!.key } : null} onClose={() => setComments(false)} />}
      </div>
      {bulk && (
        <BulkEditDialog
          columns={columns}
          rowCount={selected.length}
          numericKeys={new Set(['regular_price', 'sale_price', 'stock_quantity', 'weight', 'length', 'width', 'height'])}
          getNumber={(i, key) => (store.variations.get(selected[i]) as any)?.[key] ?? null}
          onApply={(val, key) => store.editVariations(selected.map((id, i) => ({ id, field: key, value: val(i) })), `Bulk edit ${key}`)}
          onClose={() => setBulk(false)}
        />
      )}
      {imageFor && <ImageEditor target={{ kind: 'variation', id: imageFor }} onClose={() => setImageFor(null)} />}
      {attrsFor && <AttributeEditor productId={attrsFor} onClose={() => setAttrsFor(null)} />}
      {generator && <GeneratorDialog initial={vs.product} onClose={() => setGenerator(false)} onEditAttrs={(id) => (setGenerator(false), setAttrsFor(id))} />}
    </div>
  );
}

function GeneratorDialog({ initial, onClose, onEditAttrs }: { initial: string; onClose: () => void; onEditAttrs: (productId: string) => void }) {
  const store = useStore();
  const ui = useUi();
  const variable = store.sheetOrder().map((id) => store.products.get(id)!).filter((p) => p.product_type === 'variable');
  const [productId, setProductId] = useState(initial || variable[0]?.id || '');
  const [removeObsolete, setRemoveObsolete] = useState(false);
  const [busy, setBusy] = useState(false);
  const [all, setAll] = useState(false);
  const p = store.products.get(productId);
  const varAttrs = p?.attributes.filter((a) => a.variation && a.values.length) ?? [];
  const combos = cartesian(varAttrs.map((a) => ({ attributeId: a.attributeId, values: a.values })));
  const ids = varAttrs.map((a) => a.attributeId);
  const existing = p ? store.variationsOf(p.id) : [];
  const existingKeys = new Set(existing.map((v) => comboKey(v.attrs, ids)));
  const missing = combos.filter((c) => !existingKeys.has(comboKey(c, ids))).length;
  const obsolete = existing.filter((v) => !combos.some((c) => comboKey(c, ids) === comboKey(v.attrs, ids))).length;
  const run = async () => {
    setBusy(true);
    try {
      if (all) {
        let created = 0;
        for (const vp of variable) {
          const r = await store.generateVariations(vp.id, removeObsolete).catch(() => null);
          created += r?.data?.created ?? 0;
        }
        ui.toast('success', `Created ${created} variations across ${variable.length} products`);
      } else {
        const r = await store.generateVariations(productId, removeObsolete);
        ui.toast('success', `Created ${r.data.created} variation${r.data.created === 1 ? '' : 's'}${r.data.removed ? `, removed ${r.data.removed}` : ''}`);
      }
      onClose();
    } catch (e: any) {
      ui.toast('error', e.message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal
      open
      onClose={onClose}
      title="Generate variations"
      width={560}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button variant="primary" loading={busy} onClick={run} disabled={!all && (!p || !varAttrs.length || combos.length > MAX_COMBINATIONS)}>
            {all ? `Generate for ${variable.length} products` : `Create ${missing} variation${missing === 1 ? '' : 's'}`}
          </Button>
        </>
      }
    >
      {!variable.length ? (
        <p className="text-[13px] text-fg-muted">No variable products. Set a product's type to “Variable” first.</p>
      ) : (
        <div className="space-y-4 text-[13px]">
          <label className="flex items-center gap-2">
            <input type="checkbox" checked={all} onChange={(e) => setAll(e.target.checked)} className="accent-[var(--accent)]" />
            Generate missing combinations for <strong>all {variable.length}</strong> variable products
          </label>
          {!all && (
            <>
              <Select className="w-full" value={productId} onChange={(e) => setProductId(e.target.value)}>
                {variable.map((vp) => (
                  <option key={vp.id} value={vp.id}>{vp.sku ? `${vp.sku} — ` : ''}{vp.name || 'Untitled'}</option>
                ))}
              </Select>
              {varAttrs.length ? (
                <div className="rounded-md bg-subtle p-3 space-y-1">
                  {varAttrs.map((a) => (
                    <div key={a.attributeId}>
                      <span className="font-medium">{a.name}:</span> {a.values.join(', ')}
                    </div>
                  ))}
                  <div className="pt-2 text-fg-muted">
                    {combos.length.toLocaleString()} combinations · {existing.length} existing · <strong>{missing} new</strong>
                    {obsolete > 0 && ` · ${obsolete} no longer match`}
                  </div>
                </div>
              ) : (
                <div className="text-warn">This product has no attributes marked “used for variations”.</div>
              )}
              <Button size="sm" variant="ghost" onClick={() => onEditAttrs(productId)}>Edit attributes…</Button>
            </>
          )}
          <label className="flex items-center gap-2">
            <input type="checkbox" checked={removeObsolete} onChange={(e) => setRemoveObsolete(e.target.checked)} className="accent-[var(--accent)]" />
            Delete existing variations whose combination is no longer valid
          </label>
          <p className="text-xs text-fg-subtle">SKUs are generated as PARENT-VALUE-VALUE (editable afterwards). New variations inherit the parent's prices. Existing variations are never duplicated. Disable unwanted combinations instead of deleting them.</p>
        </div>
      )}
    </Modal>
  );
}
