import { useState } from 'react';
import { Plus, Trash2, X } from 'lucide-react';
import { useStore } from '../../store/useStore';
import { Button, Checkbox, Input, Modal, Select, useUi } from '../../components/ui';
import type { ProductAttr } from '../../store/types';
import { MAX_COMBINATIONS } from '@shared/attributes';

/** Structured attribute editing for one product, with variation generation. */
export function AttributeEditor({ productId, onClose }: { productId: string; onClose: () => void }) {
  const store = useStore();
  const ui = useUi();
  const p = store.products.get(productId);
  const [attrs, setAttrs] = useState<ProductAttr[]>(() => (p?.attributes ?? []).map((a) => ({ ...a, values: [...a.values] })));
  const [type, setType] = useState(p?.product_type ?? 'simple');
  const [newName, setNewName] = useState('');
  const [busy, setBusy] = useState(false);
  if (!p) return null;
  const available = [...store.attributes.values()].filter((a) => !attrs.some((x) => x.attributeId === a.id));
  const combos = attrs.filter((a) => a.variation && a.values.length).reduce((n, a) => n * a.values.length, 1);
  const hasVarAttrs = attrs.some((a) => a.variation && a.values.length);
  const update = (i: number, patch: Partial<ProductAttr>) => setAttrs(attrs.map((a, j) => (j === i ? { ...a, ...patch } : a)));
  const addAttr = (attrId: string | null, name?: string) => {
    if (attrId) {
      const a = store.attributes.get(attrId)!;
      setAttrs([...attrs, { attributeId: a.id, name: a.name, values: [], variation: type === 'variable', visible: true }]);
    } else if (name?.trim()) {
      const existing = [...store.attributes.values()].find((a) => a.name.toLowerCase() === name.trim().toLowerCase());
      const id = existing?.id ?? store.upsertAttribute({ name: name.trim() });
      setAttrs([...attrs, { attributeId: id, name: name.trim(), values: [], variation: type === 'variable', visible: true }]);
      setNewName('');
    }
  };
  const save = (thenGenerate = false) => {
    const edits = [];
    if (type !== p.product_type) edits.push({ id: p.id, field: 'product_type', value: type });
    edits.push({ id: p.id, field: 'attributes', value: attrs });
    store.editProducts(edits, 'Edit attributes');
    if (thenGenerate) {
      setBusy(true);
      store
        .generateVariations(p.id)
        .then((r) => {
          ui.toast('success', `${r.data.created} variation${r.data.created === 1 ? '' : 's'} created (${r.data.total} combinations).`);
          onClose();
        })
        .catch((e) => ui.toast('error', e.message))
        .finally(() => setBusy(false));
    } else onClose();
  };
  const existingVars = store.variationsOf(p.id).length;
  return (
    <Modal
      open
      onClose={onClose}
      width={720}
      title={`Attributes · ${p.sku || p.name || 'product'}`}
      footer={
        <>
          <span className="text-xs text-fg-subtle mr-auto">{existingVars} existing variation{existingVars === 1 ? '' : 's'}</span>
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button onClick={() => save(false)} disabled={!store.canEdit}>Save</Button>
          {type === 'variable' && (
            <Button variant="primary" onClick={() => save(true)} loading={busy} disabled={!store.canEdit || !hasVarAttrs || combos > MAX_COMBINATIONS}>
              Save & generate {combos.toLocaleString()} combination{combos === 1 ? '' : 's'}
            </Button>
          )}
        </>
      }
    >
      <div className="space-y-4">
        <div className="flex items-center gap-3">
          <span className="text-xs font-medium text-fg-muted">Product type</span>
          <Select value={type} onChange={(e) => setType(e.target.value)}>
            <option value="simple">Simple</option>
            <option value="variable">Variable (has variations)</option>
            <option value="grouped">Grouped</option>
            <option value="digital">Digital</option>
            <option value="downloadable">Downloadable</option>
          </Select>
        </div>
        <div className="space-y-3">
          {attrs.map((a, i) => (
            <AttrRow key={a.attributeId} attr={a} terms={store.attributes.get(a.attributeId)?.terms ?? []} isGlobal={store.attributes.get(a.attributeId)?.isGlobal ?? true} variable={type === 'variable'} onChange={(patch) => update(i, patch)} onRemove={() => setAttrs(attrs.filter((_, j) => j !== i))} />
          ))}
          {!attrs.length && <div className="text-[13px] text-fg-subtle">No attributes yet.</div>}
        </div>
        <div className="flex items-center gap-2 pt-2 border-t border-line">
          {available.length > 0 && (
            <Select value="" onChange={(e) => e.target.value && addAttr(e.target.value)} className="w-52">
              <option value="">Add existing attribute…</option>
              {available.map((a) => (
                <option key={a.id} value={a.id}>{a.name}</option>
              ))}
            </Select>
          )}
          <Input value={newName} onChange={(e) => setNewName(e.target.value)} placeholder="New attribute name (e.g. Material)" className="w-60" onKeyDown={(e) => e.key === 'Enter' && addAttr(null, newName)} />
          <Button icon={<Plus className="size-3.5" />} onClick={() => addAttr(null, newName)} disabled={!newName.trim()}>Add</Button>
        </div>
        {type === 'variable' && combos > MAX_COMBINATIONS && <div className="text-danger text-xs">Too many combinations ({combos.toLocaleString()}); the limit is {MAX_COMBINATIONS.toLocaleString()} per product.</div>}
      </div>
    </Modal>
  );
}

function AttrRow({ attr, terms, isGlobal, variable, onChange, onRemove }: { attr: ProductAttr; terms: string[]; isGlobal: boolean; variable: boolean; onChange: (p: Partial<ProductAttr>) => void; onRemove: () => void }) {
  const [input, setInput] = useState('');
  const addValues = (text: string) => {
    const vals = text.split(/[,|]/).map((s) => s.trim()).filter(Boolean);
    const next = [...attr.values];
    for (const v of vals) if (!next.some((x) => x.toLowerCase() === v.toLowerCase())) next.push(v);
    onChange({ values: next });
    setInput('');
  };
  const suggestions = terms.filter((t) => !attr.values.some((v) => v.toLowerCase() === t.toLowerCase()));
  return (
    <div className="rounded-md border border-line p-3">
      <div className="flex items-center gap-3">
        <span className="font-medium">{attr.name}</span>
        <span className="text-xs text-fg-subtle">{isGlobal ? 'Global' : 'Custom'}</span>
        <span className="flex-1" />
        {variable && <Checkbox checked={attr.variation} onChange={(v) => onChange({ variation: v })} label={<span className="text-xs">Used for variations</span>} />}
        <Checkbox checked={attr.visible} onChange={(v) => onChange({ visible: v })} label={<span className="text-xs">Visible</span>} />
        <button onClick={onRemove} className="text-fg-subtle hover:text-danger" aria-label={`Remove ${attr.name}`}>
          <Trash2 className="size-3.5" />
        </button>
      </div>
      <div className="flex flex-wrap items-center gap-1.5 mt-2">
        {attr.values.map((v) => (
          <span key={v} className="inline-flex items-center gap-1 rounded bg-muted pl-2 pr-1 h-6 text-xs">
            {v}
            <button onClick={() => onChange({ values: attr.values.filter((x) => x !== v) })} aria-label={`Remove ${v}`}>
              <X className="size-3" />
            </button>
          </span>
        ))}
        <input
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ',') {
              e.preventDefault();
              addValues(input);
            } else if (e.key === 'Backspace' && !input && attr.values.length) onChange({ values: attr.values.slice(0, -1) });
          }}
          onBlur={() => input && addValues(input)}
          placeholder="Add values (comma separated)"
          className="flex-1 min-w-40 h-6 bg-transparent text-xs outline-none"
        />
      </div>
      {suggestions.length > 0 && (
        <div className="flex flex-wrap gap-1 mt-2">
          {suggestions.slice(0, 20).map((t) => (
            <button key={t} className="rounded border border-dashed border-line-strong px-1.5 h-5 text-[11px] text-fg-muted hover:border-accent hover:text-accent" onClick={() => onChange({ values: [...attr.values, t] })}>
              + {t}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
