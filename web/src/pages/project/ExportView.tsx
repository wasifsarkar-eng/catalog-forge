import { useEffect, useMemo, useState } from 'react';
import { AlertCircle, AlertTriangle, Download, Eye, FileDown, GripVertical, Lock, Plus, Save, Trash2 } from 'lucide-react';
import { useStore } from '../../store/useStore';
import { del, get, patch, post, errorMessage } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { Badge, Button, Card, Checkbox, Field, Input, Select, Spinner, Tabs, cx, useUi } from '../../components/ui';
import { dateTime } from '../../lib/format';

interface ExporterInfo {
  id: string;
  label: string;
  format: string;
  description: string;
  baseColumns: { id: string; header: string }[];
  supportsMapping: boolean;
  defaults: Record<string, any>;
}
interface Profile {
  id: string;
  orgId: string | null;
  name: string;
  platform: string;
  config: { options?: Record<string, any>; columns?: MapCol[] };
  isSystem: boolean;
}
interface MapCol {
  source: string;
  header: string;
  include: boolean;
}

export default function ExportView() {
  const store = useStore();
  const ui = useUi();
  const { isStaff } = useAuth();
  const [exporters, setExporters] = useState<ExporterInfo[]>([]);
  const [sourceFields, setSourceFields] = useState<{ key: string; label: string }[]>([]);
  const [profiles, setProfiles] = useState<Profile[]>([]);
  const [platform, setPlatform] = useState('shopify');
  const [profileId, setProfileId] = useState<string>('');
  const [options, setOptions] = useState<Record<string, any>>({});
  const [columns, setColumns] = useState<MapCol[] | null>(null);
  const [preview, setPreview] = useState<any>(null);
  const [previewing, setPreviewing] = useState(false);
  const [jobs, setJobs] = useState<any[]>([]);
  const [tab, setTab] = useState<'options' | 'mapping' | 'preview'>('options');
  const [drag, setDrag] = useState<number | null>(null);
  const perms = store.project.permissions;

  const loadProfiles = () => get<{ profiles: Profile[] }>('/export-profiles').then((r) => setProfiles(r.profiles));
  const loadJobs = () => get<{ exports: any[] }>(`/projects/${store.projectId}/exports`).then((r) => setJobs(r.exports));
  useEffect(() => {
    get<{ exporters: ExporterInfo[]; sourceFields: any[] }>('/exporters').then((r) => {
      setExporters(r.exporters);
      setSourceFields(r.sourceFields);
    });
    loadProfiles();
    loadJobs();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!jobs.some((j) => j.status === 'queued' || j.status === 'running')) return;
    const t = setInterval(loadJobs, 1500);
    return () => clearInterval(t);
  }, [jobs]); // eslint-disable-line react-hooks/exhaustive-deps

  const exporter = exporters.find((e) => e.id === platform);
  const profile = profiles.find((p) => p.id === profileId);
  const platformProfiles = profiles.filter((p) => p.platform === platform && (!p.orgId || p.orgId === store.project.orgId));

  // Load a profile's configuration into the editor
  useEffect(() => {
    if (!exporter) return;
    setOptions({ ...exporter.defaults, ...(profile?.config.options ?? {}) });
    setColumns(profile?.config.columns?.length ? profile.config.columns : null);
    setPreview(null);
  }, [profileId, platform, exporter?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const effectiveColumns: MapCol[] = useMemo(() => columns ?? exporter?.baseColumns.map((c) => ({ source: c.id, header: c.header, include: true })) ?? [], [columns, exporter]);
  const config = () => ({ options, columns: exporter?.supportsMapping && columns ? columns : undefined });

  const runPreview = async () => {
    setPreviewing(true);
    setTab('preview');
    try {
      // make sure pending edits are saved first so the preview reflects them
      if (store.pendingCount) store.retryNow();
      setPreview(await post(`/projects/${store.projectId}/exports/preview`, { platform, config: config() }));
    } catch (e) {
      ui.toast('error', errorMessage(e));
    } finally {
      setPreviewing(false);
    }
  };

  const runExport = async () => {
    try {
      await post(`/projects/${store.projectId}/exports`, { platform, profileId: profileId || null, config: config() });
      ui.toast('success', 'Export started — it will appear below when ready.');
      loadJobs();
    } catch (e) {
      ui.toast('error', errorMessage(e));
    }
  };

  const saveProfile = async (asNew: boolean) => {
    try {
      if (!asNew && profile && !profile.isSystem) {
        await patch(`/export-profiles/${profile.id}`, { config: config() });
        ui.toast('success', `Profile "${profile.name}" updated`);
      } else {
        const name = await ui.prompt({ title: 'Save export profile', label: 'Profile name', initial: `${exporter?.label} – ${store.project.orgName}`, confirmLabel: 'Save' });
        if (!name?.trim()) return;
        const global = isStaff ? await ui.confirm({ title: 'Make it a global profile?', message: 'Global profiles are available to every client. Choose Cancel to save it for this client only.', confirmLabel: 'Global' }) : false;
        const r = await post<{ profile: Profile }>('/export-profiles', { name: name.trim(), platform, orgId: global ? null : store.project.orgId, config: config() });
        await loadProfiles();
        setProfileId(r.profile.id);
        ui.toast('success', 'Profile saved — reuse it for future projects.');
      }
      loadProfiles();
    } catch (e) {
      ui.toast('error', errorMessage(e));
    }
  };

  const opt = (k: string, v: unknown) => setOptions({ ...options, [k]: v });
  const setCols = (c: MapCol[]) => setColumns(c);

  return (
    <div className="h-full overflow-y-auto">
      <div className="p-6 space-y-6 max-w-[1300px]">
        {!perms.export && (
          <div className="flex items-start gap-2 rounded-md border border-line bg-subtle p-3 text-[13px]">
            <Lock className="size-4 text-fg-subtle mt-0.5" />
            <div>
              <div className="font-medium">Download is available once the catalog is approved.</div>
              <div className="text-fg-muted">You can already configure the export and preview the result, including platform readiness checks.</div>
            </div>
          </div>
        )}
        <div className="grid grid-cols-2 md:grid-cols-4 xl:grid-cols-7 gap-2">
          {exporters.map((e) => (
            <button key={e.id} onClick={() => (setPlatform(e.id), setProfileId(''))} className={cx('rounded-md border px-3 py-2 text-left', platform === e.id ? 'border-accent bg-accent-soft' : 'border-line hover:border-line-strong')}>
              <div className="font-medium text-[13px]">{e.label}</div>
              <div className="text-[11px] text-fg-subtle uppercase">{e.format}</div>
            </button>
          ))}
        </div>
        {exporter && (
          <Card
            title={
              <div className="flex items-center gap-2">
                {exporter.label}
                <Select className="h-7 font-normal" value={profileId} onChange={(e) => setProfileId(e.target.value)}>
                  <option value="">Default settings</option>
                  {platformProfiles.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                      {p.isSystem ? ' (built-in)' : p.orgId ? '' : ' (global)'}
                    </option>
                  ))}
                </Select>
              </div>
            }
            actions={
              <>
                {profile && !profile.isSystem && (
                  <>
                    <Button size="sm" icon={<Save className="size-3.5" />} onClick={() => saveProfile(false)}>Update profile</Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      icon={<Trash2 className="size-3.5" />}
                      onClick={async () => {
                        if (!(await ui.confirm({ title: `Delete profile "${profile.name}"?`, danger: true, confirmLabel: 'Delete' }))) return;
                        await del(`/export-profiles/${profile.id}`);
                        setProfileId('');
                        loadProfiles();
                      }}
                    />
                  </>
                )}
                <Button size="sm" icon={<Plus className="size-3.5" />} onClick={() => saveProfile(true)}>Save as profile</Button>
                <Button size="sm" icon={<Eye className="size-3.5" />} onClick={runPreview} loading={previewing}>Preview</Button>
                <Button size="sm" variant="primary" icon={<FileDown className="size-3.5" />} onClick={runExport} disabled={!perms.export}>Export</Button>
              </>
            }
          >
            <p className="px-4 pt-3 text-xs text-fg-muted">{exporter.description}</p>
            <Tabs className="px-4" value={tab} onChange={setTab} items={[{ value: 'options', label: 'Options' }, ...(exporter.supportsMapping ? [{ value: 'mapping' as const, label: 'Column mapping' }] : []), { value: 'preview', label: 'Preview & checks' }]} />
            <div className="p-4">
              {tab === 'options' && (
                <div className="grid grid-cols-1 md:grid-cols-3 gap-4 text-[13px]">
                  <Field label="Product order">
                    <Select className="w-full" value={options.ordering ?? store.project.settings.exportOrdering ?? 'sheet'} onChange={(e) => opt('ordering', e.target.value)}>
                      <option value="sheet">Spreadsheet order</option>
                      <option value="manual">Manual order (Organize tab)</option>
                      <option value="name">Name</option>
                      <option value="sku">SKU</option>
                      <option value="price">Price</option>
                      <option value="created">Date added</option>
                    </Select>
                  </Field>
                  <Field label="Only these product statuses" hint="Leave all unticked to export everything">
                    <div className="flex flex-wrap gap-3 pt-1">
                      {['draft', 'published', 'pending', 'private'].map((s) => (
                        <Checkbox key={s} checked={(options.statusFilter ?? []).includes(s)} onChange={(v) => opt('statusFilter', v ? [...(options.statusFilter ?? []), s] : (options.statusFilter ?? []).filter((x: string) => x !== s))} label={s} />
                      ))}
                    </div>
                  </Field>
                  <Field label="Collection">
                    <Select className="w-full" value={options.collectionId ?? ''} onChange={(e) => opt('collectionId', e.target.value || null)}>
                      <option value="">All products</option>
                      {[...store.collections.values()].map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                    </Select>
                  </Field>
                  <Field label="Image URLs">
                    <Select className="w-full" value={options.imageUrlMode ?? 'absolute'} onChange={(e) => opt('imageUrlMode', e.target.value)}>
                      <option value="absolute">Full public URLs (hosted by us)</option>
                      <option value="filename">File names only (upload images separately)</option>
                      <option value="base">Custom base URL + file name</option>
                    </Select>
                  </Field>
                  {options.imageUrlMode === 'base' && (
                    <Field label="Image base URL">
                      <Input value={options.imageBaseUrl ?? ''} onChange={(e) => opt('imageBaseUrl', e.target.value)} placeholder="https://cdn.mystore.com/products" />
                    </Field>
                  )}
                  <Field label="Booleans">
                    <Select className="w-full" value={options.booleanFormat ?? 'platform'} onChange={(e) => opt('booleanFormat', e.target.value)}>
                      <option value="platform">Platform default</option>
                      <option value="TRUE/FALSE">TRUE / FALSE</option>
                      <option value="1/0">1 / 0</option>
                      <option value="yes/no">yes / no</option>
                    </Select>
                  </Field>
                  <Field label="Weight unit in file">
                    <Select className="w-full" value={options.targetWeightUnit ?? 'kg'} onChange={(e) => opt('targetWeightUnit', e.target.value)}>
                      {['kg', 'g', 'lb', 'oz'].map((u) => <option key={u}>{u}</option>)}
                    </Select>
                  </Field>
                  <Field label="Dimension unit in file">
                    <Select className="w-full" value={options.targetDimensionUnit ?? 'cm'} onChange={(e) => opt('targetDimensionUnit', e.target.value)}>
                      {['cm', 'mm', 'in', 'm'].map((u) => <option key={u}>{u}</option>)}
                    </Select>
                  </Field>
                  <Field label="CSV delimiter">
                    <Select className="w-full" value={options.delimiter ?? ','} onChange={(e) => opt('delimiter', e.target.value)}>
                      <option value=",">Comma ,</option>
                      <option value=";">Semicolon ; (decimal comma)</option>
                      <option value={'\t'}>Tab</option>
                    </Select>
                  </Field>
                  <Field label="Price decimals">
                    <Input type="number" min={0} max={6} value={options.priceDecimals ?? 2} onChange={(e) => opt('priceDecimals', Number(e.target.value))} />
                  </Field>
                  <Field label="Products without a status">
                    <Select className="w-full" value={options.defaultStatus ?? 'draft'} onChange={(e) => opt('defaultStatus', e.target.value)}>
                      <option value="draft">Import as draft</option>
                      <option value="published">Import as published</option>
                    </Select>
                  </Field>
                  {platform === 'woocommerce' && (
                    <Field label="SEO plugin">
                      <Select className="w-full" value={options.seoPlugin ?? 'yoast'} onChange={(e) => opt('seoPlugin', e.target.value)}>
                        <option value="yoast">Yoast SEO</option>
                        <option value="rankmath">Rank Math</option>
                        <option value="none">None</option>
                      </Select>
                    </Field>
                  )}
                  <div className="space-y-2 pt-5">
                    <Checkbox checked={options.includeVariations !== false} onChange={(v) => opt('includeVariations', v)} label="Include variations" />
                    <Checkbox checked={options.onlyEnabledVariations !== false} onChange={(v) => opt('onlyEnabledVariations', v)} label="Skip disabled variations" />
                    <Checkbox checked={options.htmlDescriptions !== false} onChange={(v) => opt('htmlDescriptions', v)} label="Convert line breaks to HTML" />
                    <Checkbox checked={options.includeCustomFields !== false} onChange={(v) => opt('includeCustomFields', v)} label="Include custom fields" />
                    <Checkbox checked={options.includeInvalidRaw !== false} onChange={(v) => opt('includeInvalidRaw', v)} label="Keep invalid values as typed (never dropped)" />
                  </div>
                  <Field label="Rename attributes on export" hint="One per line: Internal name = Export name">
                    <textarea
                      className="w-full rounded-md border border-line-strong bg-bg px-2.5 py-1.5 text-xs font-mono h-20"
                      value={Object.entries(options.attributeNameMap ?? {}).map(([k, v]) => `${k} = ${v}`).join('\n')}
                      onChange={(e) => opt('attributeNameMap', Object.fromEntries(e.target.value.split('\n').map((l) => l.split('=').map((s) => s.trim())).filter((p) => p.length === 2 && p[0] && p[1])))}
                    />
                  </Field>
                </div>
              )}
              {tab === 'mapping' && (
                <div className="space-y-3">
                  <p className="text-xs text-fg-muted">Rename headers, exclude columns, drag to reorder, or add your own columns mapped to any internal field. Platform columns not listed here (e.g. extra attribute or image columns) are appended automatically.</p>
                  <div className="border border-line rounded-md divide-y divide-line max-h-[520px] overflow-y-auto">
                    {effectiveColumns.map((c, i) => (
                      <div
                        key={`${c.source}-${i}`}
                        draggable
                        onDragStart={() => setDrag(i)}
                        onDragOver={(e) => e.preventDefault()}
                        onDrop={() => {
                          if (drag === null) return;
                          const n = [...effectiveColumns];
                          const [m] = n.splice(drag, 1);
                          n.splice(i, 0, m);
                          setCols(n);
                          setDrag(null);
                        }}
                        className={cx('flex items-center gap-2 px-2 h-9 text-[13px]', !c.include && 'opacity-50')}
                      >
                        <GripVertical className="size-3.5 text-fg-subtle cursor-grab" />
                        <input type="checkbox" className="accent-[var(--accent)]" checked={c.include} onChange={(e) => setCols(effectiveColumns.map((x, j) => (j === i ? { ...x, include: e.target.checked } : x)))} aria-label="Include column" />
                        <span className="w-56 truncate text-xs text-fg-muted">{describeSource(c.source, exporter, sourceFields, store)}</span>
                        <Input value={c.header} onChange={(e) => setCols(effectiveColumns.map((x, j) => (j === i ? { ...x, header: e.target.value } : x)))} className="h-7 flex-1" aria-label="Header" />
                        {(c.source.startsWith('field:') || c.source.startsWith('cf:') || c.source.startsWith('const:')) && (
                          <button className="text-fg-subtle hover:text-danger p-1" onClick={() => setCols(effectiveColumns.filter((_, j) => j !== i))} aria-label="Remove column">
                            <Trash2 className="size-3.5" />
                          </button>
                        )}
                      </div>
                    ))}
                  </div>
                  <AddColumn sourceFields={sourceFields} onAdd={(c) => setCols([...effectiveColumns, c])} />
                  {columns && <Button size="sm" variant="ghost" onClick={() => setColumns(null)}>Reset to platform defaults</Button>}
                </div>
              )}
              {tab === 'preview' && (previewing ? <div className="py-8 flex justify-center"><Spinner /></div> : preview ? <PreviewPanel preview={preview} /> : <p className="text-[13px] text-fg-subtle">Click “Preview” to see the first rows and the readiness checks.</p>)}
            </div>
          </Card>
        )}
        <Card title="Export history">
          {jobs.length ? (
            <table className="w-full text-[13px]">
              <tbody>
                {jobs.map((j) => (
                  <tr key={j.id} className="border-b border-line last:border-0">
                    <td className="px-4 py-2">
                      <div className="font-medium">{j.profileName || j.platform}</div>
                      <div className="text-xs text-fg-subtle">{j.userName} · {dateTime(j.createdAt)}</div>
                    </td>
                    <td className="px-3 py-2">
                      <Badge tone={j.status === 'completed' ? 'green' : j.status === 'failed' ? 'red' : 'blue'}>{j.status}</Badge>
                    </td>
                    <td className="px-3 py-2 text-xs text-fg-muted">
                      {j.stats ? `${j.stats.products} products · ${j.stats.rows} rows · ${j.stats.images} images` : j.error}
                      {j.failedCount > 0 && <span className="text-danger"> · {j.failedCount} failed records</span>}
                      {j.errorCount > 0 && <span className="text-warn"> · {j.errorCount} errors reported</span>}
                    </td>
                    <td className="px-3 py-2 text-right whitespace-nowrap">
                      {j.status === 'completed' && (
                        <>
                          <a href={`/api/exports/${j.id}/report.csv`} className="text-xs text-fg-muted hover:text-fg mr-3">Report</a>
                          {perms.export && (
                            <a href={`/api/exports/${j.id}/download`} className="inline-flex items-center gap-1 text-xs text-accent font-medium">
                              <Download className="size-3.5" /> {j.fileName}
                            </a>
                          )}
                        </>
                      )}
                      {(j.status === 'queued' || j.status === 'running') && <Spinner />}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <p className="p-4 text-fg-subtle text-[13px]">No exports yet.</p>
          )}
        </Card>
      </div>
    </div>
  );
}

function describeSource(source: string, exporter: ExporterInfo, fields: { key: string; label: string }[], store: ReturnType<typeof useStore>) {
  if (source.startsWith('field:')) return `Internal: ${fields.find((f) => f.key === source.slice(6))?.label ?? source.slice(6)}`;
  if (source.startsWith('cf:')) return `Custom field: ${store.customFields.get(source.slice(3))?.name ?? '?'}`;
  if (source.startsWith('const:')) return `Fixed value: “${source.slice(6)}”`;
  return `${exporter.label}: ${exporter.baseColumns.find((c) => c.id === source)?.header ?? source}`;
}

function AddColumn({ sourceFields, onAdd }: { sourceFields: { key: string; label: string }[]; onAdd: (c: MapCol) => void }) {
  const store = useStore();
  const [src, setSrc] = useState('field:brand');
  const [constant, setConstant] = useState('');
  const [header, setHeader] = useState('');
  return (
    <div className="flex flex-wrap items-center gap-2 text-[13px]">
      <span className="text-xs font-medium text-fg-muted">Add column</span>
      <Select value={src} onChange={(e) => setSrc(e.target.value)} className="h-7">
        <optgroup label="Internal fields">
          {sourceFields.map((f) => <option key={f.key} value={`field:${f.key}`}>{f.label}</option>)}
        </optgroup>
        {store.customFields.size > 0 && (
          <optgroup label="Custom fields">
            {[...store.customFields.values()].map((c) => <option key={c.id} value={`cf:${c.id}`}>{c.name}</option>)}
          </optgroup>
        )}
        <option value="const">Fixed value…</option>
      </Select>
      {src === 'const' && <Input value={constant} onChange={(e) => setConstant(e.target.value)} placeholder="Value" className="h-7 w-36" />}
      <Input value={header} onChange={(e) => setHeader(e.target.value)} placeholder="Header in file" className="h-7 w-44" />
      <Button
        size="sm"
        icon={<Plus className="size-3.5" />}
        disabled={!header.trim()}
        onClick={() => {
          onAdd({ source: src === 'const' ? `const:${constant}` : src, header: header.trim(), include: true });
          setHeader('');
        }}
      >
        Add
      </Button>
    </div>
  );
}

function PreviewPanel({ preview }: { preview: any }) {
  const errors = preview.issues.filter((i: any) => i.severity === 'error');
  const warnings = preview.issues.filter((i: any) => i.severity === 'warning');
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap gap-2 text-[13px]">
        <Badge tone="gray">{preview.stats.products} products</Badge>
        <Badge tone="gray">{preview.stats.rows} rows</Badge>
        <Badge tone="gray">{preview.stats.images} images</Badge>
        <Badge tone={preview.failed.length ? 'red' : 'green'}>{preview.failed.length} failed records</Badge>
        <Badge tone={preview.errorCount ? 'red' : 'green'}>{preview.errorCount} errors</Badge>
        <Badge tone={warnings.length ? 'amber' : 'green'}>{warnings.length} warnings</Badge>
      </div>
      {preview.failed.length > 0 && (
        <div className="rounded-md border border-danger/30 bg-danger-soft p-3 text-[13px]">
          <div className="font-medium mb-1 flex items-center gap-1.5"><AlertCircle className="size-4 text-danger" /> These products cannot be represented on this platform and are listed in the export report (not in the file):</div>
          <ul className="text-xs space-y-0.5 max-h-40 overflow-y-auto">
            {preview.failed.map((f: any, i: number) => <li key={i}><strong>{f.sku || f.name || 'Untitled'}</strong>: {f.reason}</li>)}
          </ul>
        </div>
      )}
      {(errors.length > 0 || warnings.length > 0) && (
        <details className="rounded-md border border-line p-3 text-[13px]" open={errors.length > 0 && errors.length < 20}>
          <summary className="cursor-pointer font-medium flex items-center gap-1.5"><AlertTriangle className="size-4 text-warn" /> Readiness checks ({preview.totalIssues})</summary>
          <ul className="mt-2 text-xs space-y-0.5 max-h-56 overflow-y-auto">
            {preview.issues.map((i: any, k: number) => (
              <li key={k} className={i.severity === 'error' ? 'text-danger' : 'text-warn'}>
                {i.sku ? <strong>{i.sku}: </strong> : null}
                {i.message}
              </li>
            ))}
          </ul>
        </details>
      )}
      {preview.document ? (
        <pre className="text-xs bg-subtle rounded-md p-3 overflow-auto max-h-[480px]">{preview.document}</pre>
      ) : (
        <div className="overflow-auto border border-line rounded-md max-h-[480px] scrollbar-thin">
          <table className="text-xs whitespace-nowrap">
            <thead className="sticky top-0 bg-subtle">
              <tr>{preview.headers.map((h: string) => <th key={h} className="text-left font-medium px-2 py-1.5 border-b border-r border-line">{h}</th>)}</tr>
            </thead>
            <tbody>
              {preview.rows.map((r: Record<string, string>, i: number) => (
                <tr key={i} className="border-b border-line">
                  {preview.headers.map((h: string) => <td key={h} className="px-2 py-1 border-r border-line max-w-64 truncate" title={r[h]}>{r[h]}</td>)}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <p className="text-xs text-fg-subtle">Showing the first {preview.rows.length} rows. The full file is generated in the background when you click Export.</p>
    </div>
  );
}
