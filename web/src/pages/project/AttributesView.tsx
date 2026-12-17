import { useMemo, useState } from 'react';
import { GripVertical, Pencil, Plus, Tags, Trash2 } from 'lucide-react';
import { useStore } from '../../store/useStore';
import { DataGrid, type GridColumn, type GridEdit } from '../../grid/DataGrid';
import { Badge, Button, Checkbox, Empty, Input, Tabs, cx, useUi } from '../../components/ui';

export default function AttributesView() {
  const store = useStore();
  const [tab, setTab] = useState<'attributes' | 'relations'>('attributes');
  return (
    <div className="h-full flex flex-col">
      <Tabs
        className="px-3 shrink-0"
        value={tab}
        onChange={setTab}
        items={[
          { value: 'attributes', label: 'Attributes & values', count: store.attributes.size },
          { value: 'relations', label: 'Product relationships' },
        ]}
      />
      <div className="flex-1 min-h-0">{tab === 'attributes' ? <AttributeManager /> : <RelationsGrid />}</div>
    </div>
  );
}

function AttributeManager() {
  const store = useStore();
  const ui = useUi();
  const canEdit = store.canEdit;
  const attrs = [...store.attributes.values()].sort((a, b) => a.position - b.position || a.name.localeCompare(b.name));
  const [selId, setSelId] = useState<string | null>(attrs[0]?.id ?? null);
  const [newValue, setNewValue] = useState('');
  const [drag, setDrag] = useState<number | null>(null);
  const usage = useMemo(() => {
    const products = new Map<string, number>();
    const values = new Map<string, number>();
    const variations = new Map<string, number>();
    for (const p of store.products.values())
      for (const a of p.attributes) {
        products.set(a.attributeId, (products.get(a.attributeId) ?? 0) + 1);
        for (const v of a.values) values.set(`${a.attributeId}|${v.toLowerCase()}`, (values.get(`${a.attributeId}|${v.toLowerCase()}`) ?? 0) + 1);
      }
    for (const v of store.variations.values()) for (const aid of Object.keys(v.attrs)) variations.set(aid, (variations.get(aid) ?? 0) + 1);
    return { products, values, variations };
  }, [store.dataVersion]); // eslint-disable-line react-hooks/exhaustive-deps
  const sel = selId ? store.attributes.get(selId) : undefined;

  const add = async () => {
    const name = await ui.prompt({ title: 'New attribute', label: 'Name (e.g. Size, Color, Material)', confirmLabel: 'Create' });
    if (!name?.trim()) return;
    if (attrs.some((a) => a.name.toLowerCase() === name.trim().toLowerCase())) return ui.toast('warning', 'An attribute with this name already exists');
    setSelId(store.upsertAttribute({ name: name.trim() }));
  };

  return (
    <div className="h-full flex">
      <div className="w-72 shrink-0 border-r border-line flex flex-col">
        <div className="flex items-center justify-between px-3 h-10 border-b border-line">
          <span className="text-xs font-medium text-fg-muted">Attributes</span>
          {canEdit && (
            <Button size="xs" icon={<Plus className="size-3" />} onClick={add}>
              New
            </Button>
          )}
        </div>
        <div className="flex-1 overflow-y-auto p-1.5">
          {attrs.map((a) => (
            <button key={a.id} onClick={() => setSelId(a.id)} className={cx('w-full text-left px-2.5 py-2 rounded-md', selId === a.id ? 'bg-accent-soft' : 'hover:bg-hover')}>
              <div className="flex items-center gap-2">
                <span className="font-medium text-[13px] flex-1 truncate">{a.name}</span>
                <Badge tone={a.isGlobal ? 'violet' : 'gray'}>{a.isGlobal ? 'Global' : 'Custom'}</Badge>
              </div>
              <div className="text-xs text-fg-subtle">
                {a.terms.length} values · {usage.products.get(a.id) ?? 0} products · {usage.variations.get(a.id) ?? 0} variations
              </div>
            </button>
          ))}
          {!attrs.length && <Empty icon={<Tags className="size-6" />} title="No attributes">Create attributes like Size or Color, or type them in the Attributes column of the spreadsheet.</Empty>}
        </div>
      </div>
      <div className="flex-1 min-w-0 overflow-y-auto">
        {sel ? (
          <div className="p-6 max-w-3xl space-y-6">
            <div className="flex flex-wrap items-end gap-4">
              <label className="space-y-1">
                <span className="text-xs font-medium text-fg-muted">Name</span>
                <Input key={sel.id} defaultValue={sel.name} disabled={!canEdit} className="w-64" onBlur={(e) => e.target.value.trim() && e.target.value !== sel.name && store.upsertAttribute({ id: sel.id, name: e.target.value.trim() })} />
              </label>
              <Checkbox checked={sel.isGlobal} disabled={!canEdit} onChange={(v) => store.upsertAttribute({ id: sel.id, isGlobal: v })} label="Global attribute (shared taxonomy in the store, e.g. WooCommerce pa_*)" />
              <span className="flex-1" />
              {canEdit && (
                <Button
                  variant="ghost"
                  icon={<Trash2 className="size-3.5" />}
                  onClick={async () => {
                    const n = usage.products.get(sel.id) ?? 0;
                    if (await ui.confirm({ title: `Delete attribute "${sel.name}"?`, message: `It is removed from ${n} product(s) and their variations lose this value. You can undo from History.`, danger: true, confirmLabel: 'Delete' })) {
                      store.deleteAttribute(sel.id);
                      setSelId(null);
                    }
                  }}
                >
                  Delete
                </Button>
              )}
            </div>
            <div>
              <div className="text-xs font-medium text-fg-muted mb-2">Values ({sel.terms.length}) · drag to reorder · renaming updates every product and variation</div>
              <div className="border border-line rounded-md divide-y divide-line">
                {sel.terms.map((t, i) => (
                  <div
                    key={t}
                    draggable={canEdit}
                    onDragStart={() => setDrag(i)}
                    onDragOver={(e) => e.preventDefault()}
                    onDrop={() => {
                      if (drag === null) return;
                      const next = [...sel.terms];
                      const [m] = next.splice(drag, 1);
                      next.splice(i, 0, m);
                      store.upsertAttribute({ id: sel.id, terms: next });
                      setDrag(null);
                    }}
                    className="flex items-center gap-2 px-3 h-9 text-[13px] group"
                  >
                    {canEdit && <GripVertical className="size-3.5 text-fg-subtle cursor-grab" />}
                    <span className="flex-1">{t}</span>
                    <span className="text-xs text-fg-subtle">{usage.values.get(`${sel.id}|${t.toLowerCase()}`) ?? 0} products</span>
                    {canEdit && (
                      <span className="flex gap-1 opacity-0 group-hover:opacity-100">
                        <button
                          aria-label={`Rename ${t}`}
                          className="p-1 text-fg-subtle hover:text-fg"
                          onClick={async () => {
                            const to = await ui.prompt({ title: `Rename "${t}"`, label: 'New value (renaming to an existing value merges them)', initial: t, confirmLabel: 'Rename' });
                            if (to?.trim() && to.trim() !== t) store.renameTerm(sel.id, t, to.trim());
                          }}
                        >
                          <Pencil className="size-3.5" />
                        </button>
                        <button
                          aria-label={`Remove ${t}`}
                          className="p-1 text-fg-subtle hover:text-danger"
                          onClick={async () => {
                            const n = usage.values.get(`${sel.id}|${t.toLowerCase()}`) ?? 0;
                            if (!n || (await ui.confirm({ title: `Remove "${t}"?`, message: `${n} product(s) use this value; it will be removed from them and from their variations.`, danger: true, confirmLabel: 'Remove' }))) store.removeTerm(sel.id, t);
                          }}
                        >
                          <Trash2 className="size-3.5" />
                        </button>
                      </span>
                    )}
                  </div>
                ))}
                {canEdit && (
                  <div className="flex items-center gap-2 px-3 h-10">
                    <Input
                      value={newValue}
                      onChange={(e) => setNewValue(e.target.value)}
                      placeholder="Add values, comma separated"
                      className="h-7"
                      onKeyDown={(e) => {
                        if (e.key !== 'Enter' || !newValue.trim()) return;
                        const add = newValue.split(',').map((s) => s.trim()).filter(Boolean).filter((v) => !sel.terms.some((x) => x.toLowerCase() === v.toLowerCase()));
                        store.upsertAttribute({ id: sel.id, terms: [...sel.terms, ...add] });
                        setNewValue('');
                      }}
                    />
                  </div>
                )}
              </div>
            </div>
          </div>
        ) : (
          <div className="p-6 text-fg-subtle text-[13px]">Select an attribute.</div>
        )}
      </div>
    </div>
  );
}

/** One row per product × attribute. Edits write back to the product's attributes. */
function RelationsGrid() {
  const store = useStore();
  const rows = useMemo(() => {
    const out: string[] = [];
    for (const pid of store.sheetOrder()) for (const a of store.products.get(pid)!.attributes) out.push(`${pid}|${a.attributeId}`);
    return out;
  }, [store.dataVersion]); // eslint-disable-line react-hooks/exhaustive-deps
  const split = (id: string) => {
    const [pid, aid] = id.split('|');
    const p = store.products.get(pid);
    return { p, a: p?.attributes.find((x) => x.attributeId === aid), aid };
  };
  const columns: GridColumn[] = useMemo(
    () => [
      { key: 'sku', title: 'Product SKU', width: 140, readOnly: true, getText: (id) => split(id).p?.sku ?? '' },
      { key: 'name', title: 'Product', width: 220, readOnly: true, getText: (id) => split(id).p?.name ?? '' },
      { key: 'type', title: 'Type', width: 90, readOnly: true, getText: (id) => split(id).p?.product_type ?? '' },
      { key: 'attribute', title: 'Attribute', width: 140, readOnly: true, getText: (id) => store.attrName(split(id).aid) },
      { key: 'values', title: 'Values', width: 300, getText: (id) => split(id).a?.values.join(', ') ?? '' },
      { key: 'variation', title: 'Used for variations', width: 130, editor: 'boolean', getText: (id) => (split(id).a?.variation ? 'yes' : 'no'), getBool: (id) => !!split(id).a?.variation },
      { key: 'visible', title: 'Visible', width: 80, editor: 'boolean', getText: (id) => (split(id).a?.visible ? 'yes' : 'no'), getBool: (id) => !!split(id).a?.visible },
      { key: 'global', title: 'Global / Custom', width: 120, readOnly: true, getText: (id) => (store.attributes.get(split(id).aid)?.isGlobal ? 'Global' : 'Custom') },
    ],
    [store.dataVersion], // eslint-disable-line react-hooks/exhaustive-deps
  );
  const onEdit = (edits: GridEdit[], label: string) => {
    const byProduct = new Map<string, Map<string, Record<string, unknown>>>();
    for (const e of edits) {
      const [pid, aid] = e.rowId.split('|');
      const m = byProduct.get(pid) ?? new Map();
      m.set(aid, { ...(m.get(aid) ?? {}), [e.key]: e.value });
      byProduct.set(pid, m);
    }
    store.editProducts(
      [...byProduct.entries()].map(([pid, changes]) => {
        const p = store.products.get(pid)!;
        return {
          id: pid,
          field: 'attributes',
          value: p.attributes.map((a) => {
            const c = changes.get(a.attributeId);
            if (!c) return a;
            return {
              ...a,
              values: c.values !== undefined ? String(c.values).split(/[,|]/).map((s) => s.trim()).filter(Boolean) : a.values,
              variation: c.variation !== undefined ? !!c.variation && c.variation !== 'no' : a.variation,
              visible: c.visible !== undefined ? !!c.visible && c.visible !== 'no' : a.visible,
            };
          }),
        };
      }),
      label,
    );
  };
  if (!rows.length) return <Empty title="No product attributes yet">Add attributes to products in the spreadsheet's Attributes column (e.g. “Size: S, M, L; Color: Black”).</Empty>;
  return <DataGrid rowIds={rows} columns={columns} version={store.dataVersion} frozenCount={2} readOnly={!store.canEdit} onEdit={onEdit} onUndo={() => store.undo()} onRedo={() => store.redo()} />;
}
