import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Eye, EyeOff, GripVertical, Trash2 } from 'lucide-react';
import { useStore } from '../../store/useStore';
import { del, get, post, put, errorMessage } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { Button, Card, Checkbox, Field, Input, Select, Textarea, cx, useUi } from '../../components/ui';
import { productFieldDefs } from '../../grid/columns';
import { useSaveSettings } from './useProjectSettings';
import { PRODUCT_TYPES } from '@shared/fields';
import type { CustomFieldDef } from '@shared/types';

export default function SettingsView() {
  const store = useStore();
  const ui = useUi();
  const nav = useNavigate();
  const { isSuper } = useAuth();
  const save = useSaveSettings();
  const p = store.project;
  const s = p.settings;
  const canEdit = store.canEdit || p.permissions.manage;
  const [name, setName] = useState(p.name);
  const [description, setDescription] = useState(p.description);
  const [drag, setDrag] = useState<number | null>(null);
  const fields = productFieldDefs(store);
  const layout = fields.map((f) => ({ key: f.key, label: s.columns?.products?.find((l) => l.key === f.key)?.label, hidden: f.hidden }));

  const saveLayout = (next: typeof layout) => save({ columns: { ...s.columns, products: next.map((l) => ({ key: l.key, ...(l.label ? { label: l.label } : {}), ...(l.hidden ? { hidden: true } : {}) })) } });

  return (
    <div className="h-full overflow-y-auto">
      <div className="p-6 grid grid-cols-1 xl:grid-cols-2 gap-6 max-w-[1300px]">
        <div className="space-y-6">
          <Card title="General">
            <div className="p-4 space-y-3">
              <Field label="Project name">
                <Input value={name} onChange={(e) => setName(e.target.value)} disabled={!canEdit} />
              </Field>
              <Field label="Description">
                <Textarea rows={3} value={description} onChange={(e) => setDescription(e.target.value)} disabled={!canEdit} />
              </Field>
              <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
                <Field label="Weight unit">
                  <Select className="w-full" value={s.weightUnit ?? 'kg'} disabled={!canEdit} onChange={(e) => save({ weightUnit: e.target.value as any })}>
                    {['kg', 'g', 'lb', 'oz'].map((u) => <option key={u}>{u}</option>)}
                  </Select>
                </Field>
                <Field label="Dimension unit">
                  <Select className="w-full" value={s.dimensionUnit ?? 'cm'} disabled={!canEdit} onChange={(e) => save({ dimensionUnit: e.target.value as any })}>
                    {['cm', 'mm', 'in', 'm'].map((u) => <option key={u}>{u}</option>)}
                  </Select>
                </Field>
                <Field label="Default currency">
                  <Input defaultValue={s.defaultCurrency ?? ''} maxLength={3} placeholder="USD" disabled={!canEdit} onBlur={(e) => save({ defaultCurrency: e.target.value.toUpperCase() })} />
                </Field>
                <Field label="New rows are">
                  <Select className="w-full" value={s.defaultProductType ?? 'simple'} disabled={!canEdit} onChange={(e) => save({ defaultProductType: e.target.value })}>
                    {PRODUCT_TYPES.map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}
                  </Select>
                </Field>
              </div>
              {canEdit && (
                <Button variant="primary" disabled={name === p.name && description === p.description} onClick={() => save({}, { name, description })}>
                  Save
                </Button>
              )}
            </div>
          </Card>
          <CustomFields />
          {isSuper && <Assignees />}
          <Card title="Templates & copies">
            <div className="p-4 space-y-3 text-[13px]">
              <p className="text-fg-muted">Save this project's columns, required fields, attributes, custom fields and rules as a template for future projects.</p>
              <div className="flex gap-2">
                <Button
                  onClick={async () => {
                    const n = await ui.prompt({ title: 'Save as template', label: 'Template name', initial: `${p.name} template`, confirmLabel: 'Save template' });
                    if (!n?.trim()) return;
                    const global = p.permissions.isStaff ? await ui.confirm({ title: 'Make it a global template?', message: 'Global templates are available to all clients. Cancel saves it for this client only.', confirmLabel: 'Global' }) : false;
                    try {
                      await post(`/projects/${p.id}/save-as-template`, { name: n.trim(), global });
                      ui.toast('success', 'Template saved');
                    } catch (e) {
                      ui.toast('error', errorMessage(e));
                    }
                  }}
                >
                  Save as template
                </Button>
                <Button
                  onClick={async () => {
                    const n = await ui.prompt({ title: 'Duplicate project', label: 'Name of the copy', initial: `${p.name} (copy)`, confirmLabel: 'Duplicate with products' });
                    if (!n?.trim()) return;
                    try {
                      const r = await post<{ id: string }>(`/projects/${p.id}/duplicate`, { name: n.trim(), includeProducts: true });
                      nav(`/projects/${r.id}`);
                    } catch (e) {
                      ui.toast('error', errorMessage(e));
                    }
                  }}
                >
                  Duplicate project
                </Button>
              </div>
            </div>
          </Card>
          {p.permissions.manage && (
            <Card title="Danger zone">
              <div className="p-4 flex items-center justify-between gap-3 text-[13px]">
                <span className="text-fg-muted">Archiving hides the project. All data is kept.</span>
                <Button
                  variant="danger"
                  onClick={async () => {
                    if (!(await ui.confirm({ title: `Archive "${p.name}"?`, danger: true, confirmLabel: 'Archive' }))) return;
                    await del(`/projects/${p.id}`);
                    nav('/');
                  }}
                >
                  Archive project
                </Button>
              </div>
            </Card>
          )}
        </div>
        <Card title="Spreadsheet columns (shared by everyone in this project)">
          <p className="px-4 pt-3 text-xs text-fg-muted">Drag to reorder, rename, or remove columns from the project. Removed columns keep their data and can be brought back.</p>
          <div className="p-3 space-y-0.5 max-h-[720px] overflow-y-auto">
            {layout.map((l, i) => {
              const f = fields[i];
              return (
                <div
                  key={l.key}
                  draggable={canEdit}
                  onDragStart={() => setDrag(i)}
                  onDragOver={(e) => e.preventDefault()}
                  onDrop={() => {
                    if (drag === null) return;
                    const n = [...layout];
                    const [m] = n.splice(drag, 1);
                    n.splice(i, 0, m);
                    saveLayout(n);
                    setDrag(null);
                  }}
                  className={cx('flex items-center gap-2 px-2 h-9 rounded-md hover:bg-hover text-[13px]', l.hidden && 'opacity-50')}
                >
                  <GripVertical className="size-3.5 text-fg-subtle cursor-grab" />
                  <span className="w-40 truncate text-xs text-fg-subtle">{f.group}</span>
                  <Input
                    defaultValue={l.label ?? f.label}
                    disabled={!canEdit}
                    className="h-7 flex-1"
                    onBlur={(e) => {
                      const v = e.target.value.trim();
                      if (l.key.startsWith('cf:')) {
                        if (v && v !== f.label) store.upsertCustomField({ id: l.key.slice(3), name: v });
                      } else if (v !== (l.label ?? f.label)) saveLayout(layout.map((x) => (x.key === l.key ? { ...x, label: v || undefined } : x)));
                    }}
                    aria-label={`${f.label} column name`}
                  />
                  {canEdit && (
                    <button className="p-1 text-fg-subtle hover:text-fg" title={l.hidden ? 'Show column' : 'Remove from project'} onClick={() => saveLayout(layout.map((x) => (x.key === l.key ? { ...x, hidden: !x.hidden } : x)))}>
                      {l.hidden ? <EyeOff className="size-3.5" /> : <Eye className="size-3.5" />}
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        </Card>
      </div>
    </div>
  );
}

function CustomFields() {
  const store = useStore();
  const ui = useUi();
  const canEdit = store.canEdit;
  const fields = [...store.customFields.values()].sort((a, b) => a.position - b.position);
  return (
    <Card
      title="Custom fields"
      actions={
        canEdit && (
          <Button
            size="xs"
            onClick={async () => {
              const n = await ui.prompt({ title: 'New custom field', label: 'Name', confirmLabel: 'Create' });
              if (n?.trim()) store.upsertCustomField({ name: n.trim(), fieldType: 'text' });
            }}
          >
            Add field
          </Button>
        )
      }
    >
      <div className="divide-y divide-line">
        {fields.map((f) => (
          <CustomFieldRow key={f.id} f={f} canEdit={canEdit} />
        ))}
        {!fields.length && <p className="p-4 text-fg-subtle text-[13px]">No custom fields. Add columns for anything not covered by the standard fields.</p>}
      </div>
    </Card>
  );
}

function CustomFieldRow({ f, canEdit }: { f: CustomFieldDef; canEdit: boolean }) {
  const store = useStore();
  const ui = useUi();
  return (
    <div className="flex flex-wrap items-center gap-2 px-4 py-2 text-[13px]">
      <span className="font-medium w-40 truncate">{f.name}</span>
      <Select value={f.fieldType} disabled={!canEdit} onChange={(e) => store.upsertCustomField({ id: f.id, fieldType: e.target.value as any })} className="h-7">
        <option value="text">Text</option>
        <option value="longtext">Long text</option>
        <option value="number">Number</option>
        <option value="integer">Whole number</option>
        <option value="boolean">Yes / No</option>
        <option value="enum">Dropdown</option>
        <option value="date">Date</option>
        <option value="url">URL</option>
      </Select>
      {f.fieldType === 'enum' && <Input defaultValue={f.options.join(', ')} disabled={!canEdit} placeholder="Options, comma separated" className="h-7 flex-1 min-w-40" onBlur={(e) => store.upsertCustomField({ id: f.id, options: e.target.value.split(',').map((x) => x.trim()).filter(Boolean) })} />}
      <span className="flex-1" />
      {canEdit && (
        <button
          className="text-fg-subtle hover:text-danger p-1"
          aria-label={`Delete ${f.name}`}
          onClick={async () => {
            if (await ui.confirm({ title: `Delete field "${f.name}"?`, message: 'The column disappears; values already entered are kept in the database.', danger: true, confirmLabel: 'Delete' })) store.deleteCustomField(f.id);
          }}
        >
          <Trash2 className="size-3.5" />
        </button>
      )}
    </div>
  );
}

function Assignees() {
  const store = useStore();
  const ui = useUi();
  const [staff, setStaff] = useState<{ id: string; name: string; email: string; role: string }[]>([]);
  const [sel, setSel] = useState<Set<string>>(new Set(store.project.assignees.map((a) => a.id)));
  useEffect(() => {
    get<{ staff: any[] }>('/admin/staff').then((r) => setStaff(r.staff));
  }, []);
  return (
    <Card
      title="Assigned reviewers"
      actions={
        <Button
          size="xs"
          variant="primary"
          onClick={async () => {
            try {
              await put(`/projects/${store.projectId}/assignees`, { userIds: [...sel] });
              ui.toast('success', 'Reviewers updated');
              store.pollNow();
            } catch (e) {
              ui.toast('error', errorMessage(e));
            }
          }}
        >
          Save
        </Button>
      }
    >
      <div className="p-4 grid grid-cols-2 gap-2 text-[13px]">
        {staff.map((u) => (
          <Checkbox key={u.id} checked={sel.has(u.id)} onChange={(v) => { const s = new Set(sel); v ? s.add(u.id) : s.delete(u.id); setSel(s); }} label={`${u.name}${u.role === 'super_admin' ? ' (super admin)' : ''}`} />
        ))}
      </div>
    </Card>
  );
}
