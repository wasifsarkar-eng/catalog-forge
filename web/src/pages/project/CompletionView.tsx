import { useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { AlertCircle, AlertTriangle, CheckCircle2, ChevronRight, Settings2 } from 'lucide-react';
import { useStore } from '../../store/useStore';
import { Button, Card, Checkbox, Input, Modal, Progress, Select, Stat, cx } from '../../components/ui';
import { ISSUE_LABELS, fieldLabel } from '@shared/validation';
import { PRODUCT_FIELDS, VARIATION_FIELDS } from '@shared/fields';
import { productFieldDefs } from '../../grid/columns';
import { useSaveSettings } from './useProjectSettings';
import type { CustomRule } from '@shared/types';

export default function CompletionView() {
  const store = useStore();
  const nav = useNavigate();
  const { completion, validation } = store.validation();
  const s = completion.summary;
  const [configOpen, setConfigOpen] = useState(false);
  const [sortWorst, setSortWorst] = useState(true);
  const cfs = [...store.customFields.values()];
  const go = (quick: string) => {
    store.setView('products', { quick, search: '', type: '', category: '', colFilters: {}, sort: null });
    nav(`/projects/${store.projectId}/products`);
  };
  const worst = useMemo(() => {
    const rows = [...completion.perProduct.entries()].map(([id, c]) => ({ id, ...c, p: store.products.get(id)! }));
    rows.sort((a, b) => (sortWorst ? a.score - b.score || b.errors - a.errors : b.score - a.score));
    return rows.slice(0, 200);
  }, [completion, sortWorst]); // eslint-disable-line react-hooks/exhaustive-deps
  const cfg = store.completionConfig();
  return (
    <div className="h-full overflow-y-auto">
      <div className="p-6 space-y-6 max-w-[1200px]">
        <div className="flex flex-wrap items-center gap-6">
          <div className="relative size-28">
            <svg viewBox="0 0 36 36" className="size-28 -rotate-90">
              <circle cx="18" cy="18" r="15.9" fill="none" stroke="var(--bg-muted)" strokeWidth="3" />
              <circle cx="18" cy="18" r="15.9" fill="none" stroke={s.score >= 100 ? 'var(--ok)' : 'var(--accent)'} strokeWidth="3" strokeDasharray={`${s.score} 100`} strokeLinecap="round" />
            </svg>
            <div className="absolute inset-0 flex flex-col items-center justify-center">
              <span className="text-2xl font-semibold tabular-nums">{s.score}%</span>
              <span className="text-[11px] text-fg-subtle">complete</span>
            </div>
          </div>
          <div className="flex-1 min-w-64">
            <h2 className="text-base font-semibold">{store.project.name}</h2>
            <p className="text-fg-muted text-[13px] mt-1">
              Completion is based on the required fields of this project{store.project.templateName ? ` (template: ${store.project.templateName})` : ''}. Optional fields never count against you.
              {cfg.countErrorsAsIncomplete && ' Products with validation errors are not counted as complete.'}
            </p>
            {store.project.permissions.isStaff && (
              <Button size="sm" className="mt-2" icon={<Settings2 className="size-3.5" />} onClick={() => setConfigOpen(true)}>
                Configure scoring & rules
              </Button>
            )}
          </div>
        </div>
        <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
          <Stat label="Total products" value={s.totalProducts.toLocaleString()} hint={`${s.totalVariations.toLocaleString()} variations`} onClick={() => go('all')} />
          <Stat label="Complete" value={s.completeProducts.toLocaleString()} tone="ok" onClick={() => go('complete')} />
          <Stat label="Incomplete" value={s.incompleteProducts.toLocaleString()} tone={s.incompleteProducts ? 'warn' : undefined} onClick={() => go('incomplete')} />
          <Stat label="Errors" value={s.errorCount.toLocaleString()} hint={`${s.productsWithErrors.toLocaleString()} products`} tone={s.errorCount ? 'danger' : 'ok'} onClick={() => go('errors')} />
          <Stat label="Warnings" value={s.warningCount.toLocaleString()} onClick={() => go('warnings')} />
        </div>
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <Card title="Missing information">
            {s.missing.length ? (
              <div className="divide-y divide-line">
                {s.missing.map((m) => (
                  <button key={m.field} onClick={() => go(`missing:${m.field}`)} className="w-full flex items-center gap-3 px-4 py-2.5 text-[13px] hover:bg-subtle text-left">
                    <AlertCircle className="size-4 text-warn shrink-0" />
                    <span className="flex-1">{m.label}</span>
                    <span className="tabular-nums font-medium">{m.count.toLocaleString()}</span>
                    <ChevronRight className="size-4 text-fg-subtle" />
                  </button>
                ))}
              </div>
            ) : (
              <div className="p-4 flex items-center gap-2 text-ok text-[13px]">
                <CheckCircle2 className="size-4" /> All required information is filled in.
              </div>
            )}
          </Card>
          <Card title="Validation problems">
            {s.issuesByCode.length ? (
              <div className="divide-y divide-line">
                {s.issuesByCode.map((m) => (
                  <button key={m.code} onClick={() => go(`issue:${m.code}`)} className="w-full flex items-center gap-3 px-4 py-2.5 text-[13px] hover:bg-subtle text-left">
                    {m.severity === 'error' ? <AlertCircle className="size-4 text-danger shrink-0" /> : <AlertTriangle className="size-4 text-warn shrink-0" />}
                    <span className="flex-1">{ISSUE_LABELS[m.code] ?? m.code}</span>
                    <span className="tabular-nums font-medium">{m.count.toLocaleString()}</span>
                    <ChevronRight className="size-4 text-fg-subtle" />
                  </button>
                ))}
              </div>
            ) : (
              <div className="p-4 flex items-center gap-2 text-ok text-[13px]">
                <CheckCircle2 className="size-4" /> No validation problems.
              </div>
            )}
          </Card>
        </div>
        <Card
          title="Product completion"
          actions={
            <Select value={sortWorst ? 'worst' : 'best'} onChange={(e) => setSortWorst(e.target.value === 'worst')} className="h-7">
              <option value="worst">Least complete first</option>
              <option value="best">Most complete first</option>
            </Select>
          }
        >
          <table className="w-full text-[13px]">
            <tbody>
              {worst.map((r) => (
                <tr key={r.id} className="border-b border-line last:border-0 hover:bg-subtle cursor-pointer" onClick={() => (store.setView('products', { search: r.p.sku || r.p.name, quick: 'all' }), nav(`/projects/${store.projectId}/products`))}>
                  <td className="px-4 py-2 w-1/3 truncate max-w-0">
                    <span className="font-medium">{r.p.name || 'Untitled'}</span> <span className="text-fg-subtle text-xs">{r.p.sku}</span>
                  </td>
                  <td className="px-3 py-2 w-40">
                    <div className="flex items-center gap-2">
                      <Progress value={r.score * 100} className="w-24" />
                      <span className="text-xs tabular-nums">{Math.round(r.score * 100)}%</span>
                    </div>
                  </td>
                  <td className="px-3 py-2 text-xs text-fg-muted truncate max-w-0">{r.missing.map((m) => (m.startsWith('attribute:') ? m.slice(10) : m === 'variations' ? 'variations' : m === 'variation_fields' ? 'variation data' : fieldLabel(m, cfs))).join(', ')}</td>
                  <td className="px-3 py-2 text-xs w-24 text-right">{r.errors > 0 && <span className="text-danger">{r.errors} error{r.errors === 1 ? '' : 's'}</span>}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {!worst.length && <div className="p-6 text-center text-fg-subtle text-[13px]">No products yet.</div>}
          {validation.issues.length > 0 && null}
        </Card>
      </div>
      {configOpen && <ScoringConfig onClose={() => setConfigOpen(false)} />}
    </div>
  );
}

function ScoringConfig({ onClose }: { onClose: () => void }) {
  const store = useStore();
  const save = useSaveSettings();
  const cfg = store.completionConfig();
  const [required, setRequired] = useState<Set<string>>(new Set(cfg.requiredFields));
  const [varRequired, setVarRequired] = useState<Set<string>>(new Set(cfg.variationRequiredFields));
  const [reqAttrs, setReqAttrs] = useState(cfg.requiredAttributes.join(', '));
  const [weights, setWeights] = useState<Record<string, number>>(cfg.weights);
  const [countErrors, setCountErrors] = useState(cfg.countErrorsAsIncomplete);
  const [includeVars, setIncludeVars] = useState(cfg.includeVariations);
  const [rules, setRules] = useState<CustomRule[]>(store.project.settings.rules ?? []);
  const fields = productFieldDefs(store).filter((f) => !['grouped_children'].includes(f.key));
  const toggle = (set: Set<string>, k: string, fn: (s: Set<string>) => void) => {
    const n = new Set(set);
    n.has(k) ? n.delete(k) : n.add(k);
    fn(n);
  };
  const apply = async () => {
    const ok = await save({
      completion: {
        requiredFields: [...required],
        variationRequiredFields: [...varRequired],
        requiredAttributes: reqAttrs.split(',').map((s) => s.trim()).filter(Boolean),
        weights,
        countErrorsAsIncomplete: countErrors,
        includeVariations: includeVars,
      },
      rules,
    });
    if (ok) onClose();
  };
  const ruleFields = [...PRODUCT_FIELDS.map((f) => ({ key: f.key, label: f.label })), ...[...store.customFields.values()].map((c) => ({ key: `cf:${c.id}`, label: c.name }))];
  return (
    <Modal
      open
      onClose={onClose}
      width={860}
      title="Completion scoring & validation rules"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button variant="primary" onClick={apply}>Save configuration</Button>
        </>
      }
    >
      <div className="space-y-6 text-[13px]">
        <section>
          <h3 className="font-medium mb-2">Required product fields <span className="text-fg-subtle font-normal">(weight = how much each field counts)</span></h3>
          <div className="grid grid-cols-2 md:grid-cols-3 gap-x-4 gap-y-1">
            {fields.map((f) => (
              <div key={f.key} className="flex items-center gap-2">
                <Checkbox checked={required.has(f.key)} disabled={f.key === 'name'} onChange={() => toggle(required, f.key, setRequired)} label={f.label} className="flex-1" />
                {required.has(f.key) && (
                  <Input type="number" min={0} max={10} value={weights[f.key] ?? 1} onChange={(e) => setWeights({ ...weights, [f.key]: Number(e.target.value) })} className="h-6 w-14 text-xs" aria-label={`${f.label} weight`} />
                )}
              </div>
            ))}
          </div>
        </section>
        <section className="grid grid-cols-1 md:grid-cols-2 gap-6">
          <div>
            <h3 className="font-medium mb-2">Required variation fields</h3>
            <div className="grid grid-cols-2 gap-1">
              {VARIATION_FIELDS.filter((f) => !f.readOnly && f.key !== 'enabled').map((f) => (
                <Checkbox key={f.key} checked={varRequired.has(f.key)} onChange={() => toggle(varRequired, f.key, setVarRequired)} label={f.label} />
              ))}
            </div>
          </div>
          <div className="space-y-3">
            <label className="block space-y-1">
              <span className="font-medium">Required attributes</span>
              <Input value={reqAttrs} onChange={(e) => setReqAttrs(e.target.value)} placeholder="e.g. Size, Color" />
            </label>
            <Checkbox checked={includeVars} onChange={setIncludeVars} label="Include variations in the score" />
            <Checkbox checked={countErrors} onChange={setCountErrors} label="Products with validation errors are not complete" />
          </div>
        </section>
        <section>
          <div className="flex items-center justify-between mb-2">
            <h3 className="font-medium">Custom validation rules</h3>
            <Button size="xs" onClick={() => setRules([...rules, { id: crypto.randomUUID(), appliesTo: 'product', field: 'name', op: 'maxLength', value: 120, severity: 'warning' }])}>Add rule</Button>
          </div>
          <div className="space-y-2">
            {rules.map((r, i) => {
              const upd = (p: Partial<CustomRule>) => setRules(rules.map((x, j) => (j === i ? { ...x, ...p } : x)));
              return (
                <div key={r.id} className="flex flex-wrap items-center gap-2">
                  <Select value={r.appliesTo} onChange={(e) => upd({ appliesTo: e.target.value as any })} className="h-7">
                    <option value="product">Product</option>
                    <option value="variation">Variation</option>
                  </Select>
                  <Select value={r.field} onChange={(e) => upd({ field: e.target.value })} className="h-7 w-40">
                    {(r.appliesTo === 'product' ? ruleFields : VARIATION_FIELDS.map((f) => ({ key: f.key, label: f.label }))).map((f) => (
                      <option key={f.key} value={f.key}>{f.label}</option>
                    ))}
                  </Select>
                  <Select value={r.op} onChange={(e) => upd({ op: e.target.value as any })} className="h-7">
                    <option value="required">is required</option>
                    <option value="min">min value</option>
                    <option value="max">max value</option>
                    <option value="minLength">min length</option>
                    <option value="maxLength">max length</option>
                    <option value="pattern">matches regex</option>
                    <option value="oneOf">one of (comma list)</option>
                  </Select>
                  {r.op !== 'required' && <Input value={String(r.value ?? '')} onChange={(e) => upd({ value: ['min', 'max', 'minLength', 'maxLength'].includes(r.op) ? Number(e.target.value) : e.target.value })} className="h-7 w-36" />}
                  <Select value={r.severity} onChange={(e) => upd({ severity: e.target.value as any })} className={cx('h-7', r.severity === 'error' ? 'text-danger' : 'text-warn')}>
                    <option value="error">Error</option>
                    <option value="warning">Warning</option>
                  </Select>
                  <Input value={r.message ?? ''} onChange={(e) => upd({ message: e.target.value })} placeholder="Message (optional)" className="h-7 flex-1 min-w-40" />
                  <Button size="xs" variant="ghost" onClick={() => setRules(rules.filter((_, j) => j !== i))}>Remove</Button>
                </div>
              );
            })}
            {!rules.length && <p className="text-fg-subtle">No custom rules. Built-in checks (duplicates, invalid numbers, variations, images…) always run.</p>}
          </div>
        </section>
      </div>
    </Modal>
  );
}
