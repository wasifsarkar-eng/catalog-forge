import { useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { ChevronDown, ChevronRight, RotateCcw, Save } from 'lucide-react';
import { useStore } from '../../store/useStore';
import { get, post, errorMessage } from '../../lib/api';
import { Badge, Button, Card, Modal, Spinner, Tabs, useUi } from '../../components/ui';
import { ACTION_LABELS, dateTime, timeAgo } from '../../lib/format';
import { fieldLabel } from '@shared/validation';
import { DataGrid, type GridColumn } from '../../grid/DataGrid';

export default function HistoryView() {
  const [params] = useSearchParams();
  const [tab, setTab] = useState<'changes' | 'versions' | 'deleted' | 'activity'>(params.get('snapshot') ? 'versions' : 'changes');
  return (
    <div className="h-full flex flex-col">
      <Tabs className="px-3 shrink-0" value={tab} onChange={setTab} items={[{ value: 'changes', label: 'Change history' }, { value: 'versions', label: 'Saved versions' }, { value: 'deleted', label: 'Deleted products' }, { value: 'activity', label: 'Activity log' }]} />
      <div className="flex-1 min-h-0 overflow-y-auto">
        {tab === 'changes' && <Changes />}
        {tab === 'versions' && <Versions openId={params.get('snapshot')} />}
        {tab === 'deleted' && <Deleted />}
        {tab === 'activity' && <ActivityLog />}
      </div>
    </div>
  );
}

function fmtVal(v: any): string {
  if (!v) return '—';
  if (v.i) return `“${v.i}” (invalid)`;
  const x = v.v;
  if (x === null || x === undefined || x === '') return '—';
  if (Array.isArray(x)) return x.length ? x.map((e) => (typeof e === 'object' ? `${e.name}: ${e.values?.join(', ')}` : e)).join('; ') : '—';
  if (typeof x === 'object') return JSON.stringify(x);
  return String(x);
}

function Changes() {
  const store = useStore();
  const ui = useUi();
  const [batches, setBatches] = useState<any[] | null>(null);
  const [open, setOpen] = useState<Record<string, any[]>>({});
  const load = () => get<{ batches: any[] }>(`/projects/${store.projectId}/revisions?batches=true&limit=300`).then((r) => setBatches(r.batches));
  useEffect(() => {
    load();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const cfs = [...store.customFields.values()];
  const expand = async (b: any) => {
    if (open[b.batchId]) return setOpen((o) => { const n = { ...o }; delete n[b.batchId]; return n; });
    const r = await get<{ revisions: any[] }>(`/projects/${store.projectId}/revisions?before=${b.lastId + 1}&limit=500`);
    setOpen((o) => ({ ...o, [b.batchId]: r.revisions.filter((x) => x.batchId === b.batchId) }));
  };
  const revert = async (b: any) => {
    if (!(await ui.confirm({ title: 'Revert these changes?', message: `${b.changes} change(s) to ${b.entities} item(s) will be undone. The revert itself is recorded and can be reverted again.`, confirmLabel: 'Revert' }))) return;
    try {
      await post(`/projects/${store.projectId}/revisions/revert`, { batchId: b.batchId, clientId: 'history' });
      await store.reload();
      ui.toast('success', 'Changes reverted');
      load();
    } catch (e) {
      ui.toast('error', errorMessage(e));
    }
  };
  const label = (r: any) => {
    if (r.entityType === 'product') {
      const p = store.products.get(r.entityId);
      return p ? p.sku || p.name || 'product' : 'deleted product';
    }
    const v = store.variations.get(r.entityId);
    return v ? `variation ${v.sku}` : 'variation';
  };
  if (!batches) return <div className="p-6"><Spinner /></div>;
  return (
    <div className="p-6 max-w-5xl">
      <p className="text-xs text-fg-muted mb-3">Every saved change is recorded field by field. Expand an entry to see exactly what changed, or revert a whole save.</p>
      <Card>
        <div className="divide-y divide-line">
          {batches.map((b) => (
            <div key={b.batchId ?? b.firstId}>
              <div className="flex items-center gap-3 px-4 py-2.5 text-[13px]">
                <button onClick={() => expand(b)} className="text-fg-subtle" aria-label="Expand">
                  {open[b.batchId] ? <ChevronDown className="size-4" /> : <ChevronRight className="size-4" />}
                </button>
                <div className="flex-1 min-w-0">
                  <span className="font-medium">{b.userName ?? 'System'}</span>{' '}
                  <span className="text-fg-muted">
                    changed {b.changes.toLocaleString()} value{b.changes === 1 ? '' : 's'} on {b.entities.toLocaleString()} {b.types.includes('variation') && !b.types.includes('product') ? 'variation' : 'item'}{b.entities === 1 ? '' : 's'}
                  </span>
                  <div className="text-xs text-fg-subtle truncate">{b.fields.map((f: string) => (f.startsWith('_') ? f.slice(1) : fieldLabel(f, cfs))).slice(0, 8).join(', ')}</div>
                </div>
                <span className="text-xs text-fg-subtle whitespace-nowrap" title={dateTime(b.at)}>{timeAgo(b.at)}</span>
                {store.canEdit && b.batchId && (
                  <Button size="xs" variant="ghost" icon={<RotateCcw className="size-3" />} onClick={() => revert(b)}>
                    Revert
                  </Button>
                )}
              </div>
              {open[b.batchId] && (
                <div className="px-12 pb-3">
                  <table className="w-full text-xs">
                    <tbody>
                      {open[b.batchId].slice(0, 200).map((r) => (
                        <tr key={r.id} className="border-t border-line">
                          <td className="py-1 pr-3 w-40 truncate max-w-0">{label(r)}</td>
                          <td className="py-1 pr-3 w-32 text-fg-muted">{r.field.startsWith('_') ? r.field.slice(1) : fieldLabel(r.field.startsWith('attr:') ? 'attributes' : r.field, cfs)}</td>
                          <td className="py-1 pr-3 text-danger/80 line-through truncate max-w-0">{r.field.startsWith('_') ? '' : fmtVal(r.oldValue)}</td>
                          <td className="py-1 text-ok truncate max-w-0">{r.field.startsWith('_') ? '' : fmtVal(r.newValue)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  {open[b.batchId].length > 200 && <div className="text-xs text-fg-subtle mt-1">…and {open[b.batchId].length - 200} more</div>}
                </div>
              )}
            </div>
          ))}
          {!batches.length && <p className="p-4 text-fg-subtle text-[13px]">No changes yet.</p>}
        </div>
      </Card>
    </div>
  );
}

function Versions({ openId }: { openId: string | null }) {
  const store = useStore();
  const ui = useUi();
  const [snaps, setSnaps] = useState<any[] | null>(null);
  const [viewing, setViewing] = useState<string | null>(openId);
  const load = () => get<{ snapshots: any[] }>(`/projects/${store.projectId}/snapshots`).then((r) => setSnaps(r.snapshots));
  useEffect(() => {
    load();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const create = async () => {
    const label = await ui.prompt({ title: 'Save a version', label: 'Label', placeholder: 'e.g. Before price update', confirmLabel: 'Save version' });
    if (label === null) return;
    await post(`/projects/${store.projectId}/snapshots`, { label });
    ui.toast('success', 'Version saved');
    load();
  };
  const restore = async (s: any) => {
    if (!(await ui.confirm({ title: `Restore “${s.label || s.kind}”?`, message: 'The catalog will be changed back to this version. A backup of the current state is saved first, so you can undo the restore.', confirmLabel: 'Restore', danger: true }))) return;
    try {
      const r = await post<{ jobId: number }>(`/snapshots/${s.id}/restore`);
      ui.toast('info', 'Restoring… this can take a moment for large catalogs.');
      const poll = setInterval(async () => {
        const j = await get<{ job: any }>(`/jobs/${r.jobId}`);
        if (j.job.status === 'completed' || j.job.status === 'failed') {
          clearInterval(poll);
          if (j.job.status === 'completed') {
            await store.reload();
            ui.toast('success', `Version restored${j.job.result?.failed ? ` (${j.job.result.failed} items could not be restored)` : ''}`);
          } else ui.toast('error', `Restore failed: ${j.job.error}`);
          load();
        }
      }, 1500);
    } catch (e) {
      ui.toast('error', errorMessage(e));
    }
  };
  const kindLabel: Record<string, string> = { submission: 'Submission', manual: 'Saved', pre_restore: 'Auto backup', approval: 'Approved' };
  if (!snaps) return <div className="p-6"><Spinner /></div>;
  return (
    <div className="p-6 max-w-5xl space-y-3">
      <div className="flex items-center justify-between">
        <p className="text-xs text-fg-muted">A full copy of the catalog is saved on every submission and approval. Save your own versions before big changes.</p>
        <Button size="sm" icon={<Save className="size-3.5" />} onClick={create}>Save version now</Button>
      </div>
      <Card>
        <div className="divide-y divide-line">
          {snaps.map((s) => (
            <div key={s.id} className="flex items-center gap-3 px-4 py-2.5 text-[13px]">
              <Badge tone={s.kind === 'approval' ? 'green' : s.kind === 'submission' ? 'violet' : 'gray'}>{kindLabel[s.kind] ?? s.kind}</Badge>
              <div className="flex-1 min-w-0">
                <div className="font-medium truncate">{s.label || '(no label)'}</div>
                <div className="text-xs text-fg-subtle">
                  {s.userName} · {dateTime(s.at)} · {s.productCount} products · {s.variationCount} variations{s.stats?.score !== undefined ? ` · ${s.stats.score}% complete` : ''}
                </div>
              </div>
              <Button size="xs" onClick={() => setViewing(s.id)}>View</Button>
              {store.canEdit && <Button size="xs" variant="ghost" icon={<RotateCcw className="size-3" />} onClick={() => restore(s)}>Restore</Button>}
            </div>
          ))}
          {!snaps.length && <p className="p-4 text-fg-subtle text-[13px]">No versions yet.</p>}
        </div>
      </Card>
      {viewing && <SnapshotViewer id={viewing} onClose={() => setViewing(null)} />}
    </div>
  );
}

function SnapshotViewer({ id, onClose }: { id: string; onClose: () => void }) {
  const [data, setData] = useState<any>(null);
  useEffect(() => {
    get(`/snapshots/${id}`).then(setData);
  }, [id]);
  const columns: GridColumn[] = useMemo(() => {
    if (!data) return [];
    const cats = new Map<string, any>(data.catalog.categories.map((c: any) => [c.id, c]));
    const path = (cid: string | null) => {
      const out: string[] = [];
      let c = cid ? cats.get(cid) : null;
      while (c) {
        out.unshift(c.name);
        c = c.parentId ? cats.get(c.parentId) : null;
      }
      return out.join(' › ');
    };
    const byId = new Map<string, any>(data.catalog.products.map((x: any) => [x.id, x]));
    const p = (rid: string) => byId.get(rid);
    const t = (k: string) => (rid: string) => {
      const row = p(rid);
      const v = row?.invalid?.[k] ?? row?.[k];
      return v === null || v === undefined ? '' : Array.isArray(v) ? v.join(', ') : String(v);
    };
    return [
      { key: 'name', title: 'Product Name', width: 240, readOnly: true, getText: t('name') },
      { key: 'sku', title: 'SKU', width: 130, readOnly: true, getText: t('sku') },
      { key: 'product_type', title: 'Type', width: 90, readOnly: true, getText: t('product_type') },
      { key: 'regular_price', title: 'Price', width: 90, readOnly: true, align: 'right', getText: t('regular_price') },
      { key: 'sale_price', title: 'Sale', width: 90, readOnly: true, align: 'right', getText: t('sale_price') },
      { key: 'stock_quantity', title: 'Stock', width: 80, readOnly: true, align: 'right', getText: t('stock_quantity') },
      { key: 'category', title: 'Category', width: 180, readOnly: true, getText: (rid) => path(p(rid)?.category_id) },
      { key: 'brand', title: 'Brand', width: 120, readOnly: true, getText: t('brand') },
      { key: 'tags', title: 'Tags', width: 160, readOnly: true, getText: t('tags') },
      { key: 'description', title: 'Description', width: 300, readOnly: true, getText: t('description') },
    ];
  }, [data]);
  return (
    <Modal open onClose={onClose} width={1200} title={data ? `${data.snapshot.label || data.snapshot.kind} · ${dateTime(data.snapshot.at)}` : 'Loading version…'} bodyClassName="p-0">
      {!data ? (
        <div className="p-8 flex justify-center"><Spinner /></div>
      ) : (
        <>
          <div className="px-4 py-2 text-xs text-fg-muted border-b border-line">
            Compared to now: <strong>{data.diff.added}</strong> products added since, <strong>{data.diff.removed}</strong> removed since, <strong>{data.diff.changed}</strong> changed. Read-only view.
          </div>
          <div style={{ height: '60vh' }}>
            <DataGrid rowIds={data.catalog.products.map((p: any) => p.id)} columns={columns} version={1} frozenCount={2} readOnly />
          </div>
        </>
      )}
    </Modal>
  );
}

function Deleted() {
  const store = useStore();
  const ui = useUi();
  const [rows, setRows] = useState<any[] | null>(null);
  const load = () => get<{ products: any[] }>(`/projects/${store.projectId}/deleted`).then((r) => setRows(r.products));
  useEffect(() => {
    load();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const restore = async (ids: string[]) => {
    try {
      await post(`/projects/${store.projectId}/ops`, { clientId: 'history', ops: [{ op: 'product.restore', ids }] });
      await store.reload();
      ui.toast('success', `Restored ${ids.length} product${ids.length === 1 ? '' : 's'}`);
      load();
    } catch (e) {
      ui.toast('error', errorMessage(e));
    }
  };
  if (!rows) return <div className="p-6"><Spinner /></div>;
  return (
    <div className="p-6 max-w-4xl space-y-3">
      <div className="flex items-center justify-between">
        <p className="text-xs text-fg-muted">Deleted products are kept and can be restored with all their variations, images and attributes.</p>
        {rows.length > 0 && store.canEdit && <Button size="sm" onClick={() => restore(rows.map((r) => r.id))}>Restore all ({rows.length})</Button>}
      </div>
      <Card>
        <div className="divide-y divide-line">
          {rows.map((r) => (
            <div key={r.id} className="flex items-center gap-3 px-4 py-2 text-[13px]">
              <span className="flex-1 truncate">{r.name || 'Untitled'} <span className="text-fg-subtle">{r.sku}</span></span>
              <span className="text-xs text-fg-subtle">{timeAgo(r.deletedAt)}</span>
              {store.canEdit && <Button size="xs" onClick={() => restore([r.id])}>Restore</Button>}
            </div>
          ))}
          {!rows.length && <p className="p-4 text-fg-subtle text-[13px]">Nothing deleted.</p>}
        </div>
      </Card>
    </div>
  );
}

function ActivityLog() {
  const store = useStore();
  const [rows, setRows] = useState<any[] | null>(null);
  useEffect(() => {
    get<{ activity: any[] }>(`/projects/${store.projectId}/activity`).then((r) => setRows(r.activity));
  }, [store.projectId]);
  if (!rows) return <div className="p-6"><Spinner /></div>;
  return (
    <div className="p-6 max-w-4xl">
      <Card>
        <div className="divide-y divide-line">
          {rows.map((a) => (
            <div key={a.id} className="px-4 py-2 text-[13px] flex gap-3">
              <span className="flex-1">
                <span className="font-medium">{a.userName ?? 'System'}</span> {ACTION_LABELS[a.action] ?? a.action.replace(/[._]/g, ' ')}
                {a.details?.note && <span className="text-fg-muted"> — “{a.details.note}”</span>}
                {a.details?.platform && <span className="text-fg-muted"> ({a.details.platform})</span>}
              </span>
              <span className="text-xs text-fg-subtle whitespace-nowrap" title={dateTime(a.at)}>{timeAgo(a.at)}</span>
            </div>
          ))}
          {!rows.length && <p className="p-4 text-fg-subtle text-[13px]">No activity yet.</p>}
        </div>
      </Card>
    </div>
  );
}
