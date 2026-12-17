import { useEffect, useState } from 'react';
import { LayoutTemplate, Plus, Trash2 } from 'lucide-react';
import { del, get, patch, post, errorMessage } from '../lib/api';
import { useAuth } from '../lib/auth';
import { PageHeader } from '../components/AppShell';
import { Badge, Button, Card, Checkbox, Empty, Field, Input, Modal, Select, Spinner, Textarea, useUi } from '../components/ui';
import { PRODUCT_FIELDS, PRODUCT_TYPES, VARIATION_FIELDS } from '@shared/fields';
import type { TemplateConfig } from '@shared/templates';

interface Template {
  id: string;
  orgId: string | null;
  orgName: string | null;
  name: string;
  description: string;
  config: TemplateConfig;
  isSystem: boolean;
  usage: number;
}

export default function TemplatesPage() {
  const { user, isStaff, isSuper } = useAuth();
  const ui = useUi();
  const [list, setList] = useState<Template[] | null>(null);
  const [editing, setEditing] = useState<Template | 'new' | null>(null);
  const load = () => get<{ templates: Template[] }>('/templates').then((r) => setList(r.templates));
  useEffect(() => {
    load();
  }, []);
  const canEdit = (t: Template) => (t.isSystem ? isSuper : t.orgId ? isStaff || user!.memberships.some((m) => m.orgId === t.orgId && m.role !== 'viewer') : isStaff);
  return (
    <div className="h-full overflow-y-auto">
      <PageHeader title="Product templates" subtitle="Templates define the columns, required fields, attributes, variation structure and validation rules of new projects." actions={<Button variant="primary" icon={<Plus className="size-4" />} onClick={() => setEditing('new')}>New template</Button>} />
      <div className="p-6 grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4 max-w-[1300px]">
        {!list ? (
          <Spinner />
        ) : list.length ? (
          list.map((t) => (
            <Card key={t.id} className="flex flex-col">
              <div className="p-4 flex-1">
                <div className="flex items-start gap-2">
                  <LayoutTemplate className="size-4 text-accent mt-0.5" />
                  <div className="flex-1 min-w-0">
                    <div className="font-medium">{t.name}</div>
                    <div className="text-xs text-fg-subtle">{t.isSystem ? 'Built-in' : t.orgId ? t.orgName : 'Global'} · used by {t.usage} project{t.usage === 1 ? '' : 's'}</div>
                  </div>
                  <Badge tone={t.orgId ? 'gray' : 'violet'}>{t.orgId ? 'Client' : 'Global'}</Badge>
                </div>
                <p className="text-[13px] text-fg-muted mt-2">{t.description}</p>
                <div className="text-xs text-fg-muted mt-3 space-y-1">
                  <div><span className="font-medium">Type:</span> {t.config.defaultProductType}</div>
                  <div><span className="font-medium">Required:</span> {t.config.requiredFields.map((f) => f.replace(/^cf:/, '').replace(/_/g, ' ')).join(', ')}</div>
                  {t.config.attributes.length > 0 && <div><span className="font-medium">Attributes:</span> {t.config.attributes.map((a) => a.name).join(', ')}</div>}
                  {t.config.customFields.length > 0 && <div><span className="font-medium">Custom fields:</span> {t.config.customFields.map((c) => c.name).join(', ')}</div>}
                </div>
              </div>
              {canEdit(t) && (
                <div className="flex justify-end gap-1 px-3 py-2 border-t border-line">
                  <Button size="xs" onClick={() => setEditing(t)}>Edit</Button>
                  {!t.isSystem && (
                    <Button
                      size="xs"
                      variant="ghost"
                      icon={<Trash2 className="size-3" />}
                      onClick={async () => {
                        if (!(await ui.confirm({ title: `Delete template "${t.name}"?`, message: 'Existing projects keep their configuration.', danger: true, confirmLabel: 'Delete' }))) return;
                        await del(`/templates/${t.id}`);
                        load();
                      }}
                    />
                  )}
                </div>
              )}
            </Card>
          ))
        ) : (
          <Empty title="No templates" />
        )}
      </div>
      {editing && <TemplateEditor template={editing === 'new' ? null : editing} onClose={() => setEditing(null)} onSaved={() => (setEditing(null), load())} />}
    </div>
  );
}

const BLANK: TemplateConfig = {
  defaultProductType: 'simple',
  columns: PRODUCT_FIELDS.map((f) => f.key),
  requiredFields: ['name', 'sku', 'regular_price', 'description', 'category', 'featured_image'],
  variationRequiredFields: ['sku', 'regular_price'],
  requiredAttributes: [],
  attributes: [],
  customFields: [],
  rules: [],
};

function TemplateEditor({ template, onClose, onSaved }: { template: Template | null; onClose: () => void; onSaved: () => void }) {
  const { user, isStaff } = useAuth();
  const ui = useUi();
  const [name, setName] = useState(template?.name ?? '');
  const [description, setDescription] = useState(template?.description ?? '');
  const [orgId, setOrgId] = useState<string>(template ? (template.orgId ?? '') : isStaff ? '' : (user!.memberships[0]?.orgId ?? ''));
  const [cfg, setCfg] = useState<TemplateConfig>(template?.config ?? BLANK);
  const [busy, setBusy] = useState(false);
  const set = (p: Partial<TemplateConfig>) => setCfg({ ...cfg, ...p });
  const allFields = [...PRODUCT_FIELDS.map((f) => ({ key: f.key, label: f.label })), ...cfg.customFields.map((c) => ({ key: `cf:${c.name}`, label: `${c.name} (custom)` }))];
  const toggle = (list: string[], k: string) => (list.includes(k) ? list.filter((x) => x !== k) : [...list, k]);
  const saveIt = async () => {
    setBusy(true);
    try {
      const body = { name, description, config: { ...cfg, columns: [...cfg.columns.filter((c) => !c.startsWith('cf:')), ...cfg.customFields.map((c) => `cf:${c.name}`)] } };
      if (template) await patch(`/templates/${template.id}`, body);
      else await post('/templates', { ...body, orgId: orgId || null });
      onSaved();
    } catch (e) {
      ui.toast('error', errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal open onClose={onClose} width={900} title={template ? `Edit template · ${template.name}` : 'New template'} footer={<><Button variant="ghost" onClick={onClose}>Cancel</Button><Button variant="primary" loading={busy} disabled={!name.trim()} onClick={saveIt}>Save template</Button></>}>
      <div className="space-y-5 text-[13px]">
        <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
          <Field label="Name"><Input value={name} onChange={(e) => setName(e.target.value)} /></Field>
          <Field label="Default product type">
            <Select className="w-full" value={cfg.defaultProductType} onChange={(e) => set({ defaultProductType: e.target.value })}>
              {PRODUCT_TYPES.map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}
            </Select>
          </Field>
          {!template && (
            <Field label="Available to">
              <Select className="w-full" value={orgId} onChange={(e) => setOrgId(e.target.value)}>
                {isStaff && <option value="">All clients (global)</option>}
                {user!.memberships.filter((m) => m.role !== 'viewer').map((m) => <option key={m.orgId} value={m.orgId}>{m.orgName} only</option>)}
              </Select>
            </Field>
          )}
        </div>
        <Field label="Description"><Textarea rows={2} value={description} onChange={(e) => setDescription(e.target.value)} /></Field>
        <section>
          <h3 className="font-medium mb-2">Fields <span className="font-normal text-fg-subtle">(shown = column visible by default, required = counts toward completion)</span></h3>
          <div className="grid grid-cols-2 md:grid-cols-3 gap-x-4 gap-y-1 max-h-64 overflow-y-auto">
            {allFields.map((f) => (
              <div key={f.key} className="flex items-center gap-3">
                <span className="flex-1 truncate">{f.label}</span>
                {!f.key.startsWith('cf:') && <Checkbox checked={cfg.columns.includes(f.key)} onChange={() => set({ columns: toggle(cfg.columns, f.key) })} label={<span className="text-xs">shown</span>} />}
                <Checkbox checked={cfg.requiredFields.includes(f.key)} disabled={f.key === 'name'} onChange={() => set({ requiredFields: toggle(cfg.requiredFields, f.key) })} label={<span className="text-xs">required</span>} />
              </div>
            ))}
          </div>
        </section>
        <section className="grid grid-cols-1 md:grid-cols-2 gap-5">
          <div>
            <div className="flex items-center justify-between mb-2">
              <h3 className="font-medium">Attributes & variation structure</h3>
              <Button size="xs" onClick={() => set({ attributes: [...cfg.attributes, { name: '', values: [], variation: true }] })}>Add</Button>
            </div>
            <div className="space-y-2">
              {cfg.attributes.map((a, i) => (
                <div key={i} className="flex items-center gap-2">
                  <Input value={a.name} placeholder="Name" className="h-7 w-28" onChange={(e) => set({ attributes: cfg.attributes.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)) })} />
                  <Input value={a.values.join(', ')} placeholder="Values, comma separated" className="h-7 flex-1" onChange={(e) => set({ attributes: cfg.attributes.map((x, j) => (j === i ? { ...x, values: e.target.value.split(',').map((v) => v.trim()).filter(Boolean) } : x)) })} />
                  <Checkbox checked={a.variation} onChange={(v) => set({ attributes: cfg.attributes.map((x, j) => (j === i ? { ...x, variation: v } : x)) })} label={<span className="text-xs">variations</span>} />
                  <Checkbox checked={cfg.requiredAttributes.includes(a.name)} onChange={() => set({ requiredAttributes: toggle(cfg.requiredAttributes, a.name) })} label={<span className="text-xs">required</span>} />
                  <button className="text-fg-subtle hover:text-danger" onClick={() => set({ attributes: cfg.attributes.filter((_, j) => j !== i) })} aria-label="Remove"><Trash2 className="size-3.5" /></button>
                </div>
              ))}
            </div>
            <div className="mt-3">
              <div className="text-xs font-medium text-fg-muted mb-1">Required variation fields</div>
              <div className="flex flex-wrap gap-3">
                {VARIATION_FIELDS.filter((f) => !f.readOnly && f.key !== 'enabled').map((f) => (
                  <Checkbox key={f.key} checked={cfg.variationRequiredFields.includes(f.key)} onChange={() => set({ variationRequiredFields: toggle(cfg.variationRequiredFields, f.key) })} label={<span className="text-xs">{f.label}</span>} />
                ))}
              </div>
            </div>
          </div>
          <div>
            <div className="flex items-center justify-between mb-2">
              <h3 className="font-medium">Custom fields</h3>
              <Button size="xs" onClick={() => set({ customFields: [...cfg.customFields, { name: '', fieldType: 'text' }] })}>Add</Button>
            </div>
            <div className="space-y-2">
              {cfg.customFields.map((c, i) => (
                <div key={i} className="flex items-center gap-2">
                  <Input value={c.name} placeholder="Name" className="h-7 w-36" onChange={(e) => {
                    const old = c.name;
                    const nn = e.target.value;
                    set({ customFields: cfg.customFields.map((x, j) => (j === i ? { ...x, name: nn } : x)), requiredFields: cfg.requiredFields.map((r) => (r === `cf:${old}` ? `cf:${nn}` : r)) });
                  }} />
                  <Select value={c.fieldType} className="h-7" onChange={(e) => set({ customFields: cfg.customFields.map((x, j) => (j === i ? { ...x, fieldType: e.target.value as any } : x)) })}>
                    {['text', 'longtext', 'number', 'integer', 'boolean', 'enum', 'date', 'url'].map((t) => <option key={t}>{t}</option>)}
                  </Select>
                  {c.fieldType === 'enum' && <Input value={(c.options ?? []).join(', ')} placeholder="Options" className="h-7 flex-1" onChange={(e) => set({ customFields: cfg.customFields.map((x, j) => (j === i ? { ...x, options: e.target.value.split(',').map((v) => v.trim()).filter(Boolean) } : x)) })} />}
                  <button className="text-fg-subtle hover:text-danger" onClick={() => set({ customFields: cfg.customFields.filter((_, j) => j !== i) })} aria-label="Remove"><Trash2 className="size-3.5" /></button>
                </div>
              ))}
            </div>
            {cfg.rules.length > 0 && <p className="text-xs text-fg-subtle mt-3">{cfg.rules.length} validation rule(s) included; edit them per project under Completion → Configure.</p>}
          </div>
        </section>
      </div>
    </Modal>
  );
}
