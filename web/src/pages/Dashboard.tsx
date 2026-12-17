import { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Copy, FolderOpen, MoreHorizontal, Plus, Search } from 'lucide-react';
import { get, post, del, errorMessage } from '../lib/api';
import { useAuth } from '../lib/auth';
import { ACTION_LABELS, timeAgo } from '../lib/format';
import { Badge, Button, Card, Checkbox, Dropdown, Empty, Field, IconButton, Input, Modal, Progress, Select, Spinner, Stat, StatusBadge, Textarea, useDebounced, useUi } from '../components/ui';
import { PageHeader } from '../components/AppShell';
import { PROJECT_STATUSES } from '@shared/workflow';

export interface ProjectListItem {
  id: string;
  name: string;
  description: string;
  status: string;
  exportStatus: string;
  completionScore: number;
  productCount: number;
  variationCount: number;
  imageCount: number;
  updatedAt: string;
  lastActivityAt: string;
  orgId: string;
  orgName: string;
  templateName: string | null;
  incompleteProducts: number;
  errorCount: number;
  assignees: { id: string; name: string }[];
  openCorrections: number;
}

export function ProjectTable({ projects, showOrg, onChanged }: { projects: ProjectListItem[]; showOrg?: boolean; onChanged?: () => void }) {
  const nav = useNavigate();
  const ui = useUi();
  const [dup, setDup] = useState<ProjectListItem | null>(null);
  if (!projects.length) return null;
  return (
    <>
      <div className="overflow-x-auto">
        <table className="w-full text-[13px]">
          <thead>
            <tr className="text-left text-xs text-fg-muted border-b border-line">
              <th className="font-medium px-4 py-2">Project</th>
              {showOrg && <th className="font-medium px-3 py-2">Client</th>}
              <th className="font-medium px-3 py-2 text-right">Products</th>
              <th className="font-medium px-3 py-2 w-44">Completion</th>
              <th className="font-medium px-3 py-2">Status</th>
              <th className="font-medium px-3 py-2">Export</th>
              <th className="font-medium px-3 py-2">Last modified</th>
              <th className="w-10" />
            </tr>
          </thead>
          <tbody>
            {projects.map((p) => (
              <tr key={p.id} className="border-b border-line hover:bg-subtle cursor-pointer" onClick={() => nav(`/projects/${p.id}`)}>
                <td className="px-4 py-2.5">
                  <div className="font-medium">{p.name}</div>
                  <div className="text-xs text-fg-subtle flex gap-2">
                    {p.templateName && <span>{p.templateName}</span>}
                    {p.openCorrections > 0 && <span className="text-danger">{p.openCorrections} open correction{p.openCorrections === 1 ? '' : 's'}</span>}
                    {p.assignees.length > 0 && <span>Reviewer: {p.assignees.map((a) => a.name).join(', ')}</span>}
                  </div>
                </td>
                {showOrg && <td className="px-3 py-2.5 text-fg-muted">{p.orgName}</td>}
                <td className="px-3 py-2.5 text-right tabular-nums">
                  {p.productCount.toLocaleString()}
                  {p.variationCount > 0 && <div className="text-xs text-fg-subtle">{p.variationCount.toLocaleString()} variations</div>}
                </td>
                <td className="px-3 py-2.5">
                  <div className="flex items-center gap-2">
                    <Progress value={p.completionScore} className="w-24" />
                    <span className="tabular-nums text-xs w-10">{Math.round(p.completionScore)}%</span>
                  </div>
                  {p.errorCount > 0 && <div className="text-xs text-danger">{p.errorCount.toLocaleString()} errors</div>}
                </td>
                <td className="px-3 py-2.5">
                  <StatusBadge status={p.status} />
                </td>
                <td className="px-3 py-2.5">{p.exportStatus === 'exported' ? <Badge tone="green">Exported</Badge> : <span className="text-fg-subtle text-xs">Not exported</span>}</td>
                <td className="px-3 py-2.5 text-fg-muted whitespace-nowrap">{timeAgo(p.lastActivityAt)}</td>
                <td className="px-2" onClick={(e) => e.stopPropagation()}>
                  <Dropdown
                    align="right"
                    trigger={(open) => (
                      <IconButton label="Project actions" onClick={open}>
                        <MoreHorizontal className="size-4" />
                      </IconButton>
                    )}
                    items={[
                      { label: 'Open', icon: <FolderOpen className="size-3.5" />, onClick: () => nav(`/projects/${p.id}`) },
                      { label: 'Duplicate…', icon: <Copy className="size-3.5" />, onClick: () => setDup(p) },
                      { label: 'History', onClick: () => nav(`/projects/${p.id}/history`) },
                      { divider: true },
                      {
                        label: 'Archive',
                        danger: true,
                        onClick: async () => {
                          if (!(await ui.confirm({ title: `Archive "${p.name}"?`, message: 'The project will be hidden from lists. Its data is kept.', confirmLabel: 'Archive', danger: true }))) return;
                          try {
                            await del(`/projects/${p.id}`);
                            onChanged?.();
                          } catch (e) {
                            ui.toast('error', errorMessage(e));
                          }
                        },
                      },
                    ]}
                  />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {dup && <DuplicateDialog project={dup} onClose={() => setDup(null)} />}
    </>
  );
}

function DuplicateDialog({ project, onClose }: { project: ProjectListItem; onClose: () => void }) {
  const [name, setName] = useState(`${project.name} (copy)`);
  const [withProducts, setWithProducts] = useState(false);
  const [busy, setBusy] = useState(false);
  const nav = useNavigate();
  const ui = useUi();
  return (
    <Modal
      open
      onClose={onClose}
      title="Duplicate project"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button
            variant="primary"
            loading={busy}
            onClick={async () => {
              setBusy(true);
              try {
                const r = await post<{ id: string }>(`/projects/${project.id}/duplicate`, { name, includeProducts: withProducts });
                nav(`/projects/${r.id}`);
              } catch (e) {
                ui.toast('error', errorMessage(e));
                setBusy(false);
              }
            }}
          >
            Duplicate
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        <Field label="New project name">
          <Input value={name} onChange={(e) => setName(e.target.value)} autoFocus />
        </Field>
        <Checkbox checked={withProducts} onChange={setWithProducts} label="Also copy products, variations, images and collections" />
        <p className="text-xs text-fg-subtle">Columns, custom fields, attributes, categories and settings are always copied.</p>
      </div>
    </Modal>
  );
}

export function NewProjectDialog({ open, onClose, orgId: fixedOrg }: { open: boolean; onClose: () => void; orgId?: string }) {
  const { user, isStaff } = useAuth();
  const nav = useNavigate();
  const ui = useUi();
  const [templates, setTemplates] = useState<any[]>([]);
  const [orgs, setOrgs] = useState<{ id: string; name: string }[]>([]);
  const [form, setForm] = useState({ name: '', description: '', templateId: '', orgId: fixedOrg ?? '' });
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!open) return;
    get<{ templates: any[] }>('/templates').then((r) => {
      setTemplates(r.templates);
      setForm((f) => ({ ...f, templateId: f.templateId || r.templates.find((t) => t.name === 'General Products')?.id || '' }));
    });
    if (isStaff) get<{ orgs: any[] }>('/admin/orgs').then((r) => setOrgs(r.orgs));
    else setOrgs(user!.memberships.filter((m) => m.role !== 'viewer').map((m) => ({ id: m.orgId, name: m.orgName })));
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!form.orgId && orgs.length) setForm((f) => ({ ...f, orgId: orgs[0].id }));
  }, [orgs]); // eslint-disable-line react-hooks/exhaustive-deps
  const available = templates.filter((t) => !t.orgId || t.orgId === form.orgId);
  const tpl = templates.find((t) => t.id === form.templateId);
  return (
    <Modal
      open={open}
      onClose={onClose}
      title="New product project"
      width={640}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button
            variant="primary"
            loading={busy}
            disabled={!form.name.trim() || !form.orgId}
            onClick={async () => {
              setBusy(true);
              try {
                const r = await post<{ id: string }>('/projects', { orgId: form.orgId, name: form.name, description: form.description, templateId: form.templateId || null });
                onClose();
                nav(`/projects/${r.id}`);
              } catch (e) {
                ui.toast('error', errorMessage(e));
              } finally {
                setBusy(false);
              }
            }}
          >
            Create project
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <Field label="Project name">
            <Input autoFocus value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="e.g. Summer Collection 2026" />
          </Field>
          {orgs.length > 1 || isStaff ? (
            <Field label="Client organization">
              <Select className="w-full" value={form.orgId} onChange={(e) => setForm({ ...form, orgId: e.target.value })} disabled={!!fixedOrg}>
                {orgs.map((o) => (
                  <option key={o.id} value={o.id}>{o.name}</option>
                ))}
              </Select>
            </Field>
          ) : null}
        </div>
        <Field label="Description (optional)">
          <Textarea rows={2} value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} />
        </Field>
        <div>
          <div className="text-xs font-medium text-fg-muted mb-2">Product template</div>
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
            {available.map((t) => (
              <button
                key={t.id}
                onClick={() => setForm({ ...form, templateId: t.id })}
                className={`text-left rounded-md border px-3 py-2 ${form.templateId === t.id ? 'border-accent bg-accent-soft' : 'border-line hover:border-line-strong'}`}
              >
                <div className="font-medium text-[13px]">{t.name}</div>
                <div className="text-xs text-fg-subtle line-clamp-2">{t.description || (t.orgId ? 'Your template' : 'Global template')}</div>
              </button>
            ))}
          </div>
          {tpl && (
            <div className="mt-3 text-xs text-fg-muted space-y-1 rounded-md bg-subtle p-3">
              <div>
                <span className="font-medium">Required:</span> {tpl.config.requiredFields.map((f: string) => f.replace(/^cf:/, '').replace(/_/g, ' ')).join(', ')}
              </div>
              {tpl.config.attributes.length > 0 && (
                <div>
                  <span className="font-medium">Attributes:</span> {tpl.config.attributes.map((a: any) => `${a.name}${a.variation ? ' (variations)' : ''}`).join(', ')}
                </div>
              )}
              {tpl.config.customFields.length > 0 && (
                <div>
                  <span className="font-medium">Extra fields:</span> {tpl.config.customFields.map((c: any) => c.name).join(', ')}
                </div>
              )}
              <div>
                <span className="font-medium">Default type:</span> {tpl.config.defaultProductType}
              </div>
            </div>
          )}
        </div>
      </div>
    </Modal>
  );
}

export function DashboardPage() {
  const { user } = useAuth();
  const [projects, setProjects] = useState<ProjectListItem[] | null>(null);
  const [dash, setDash] = useState<any>(null);
  const [q, setQ] = useState('');
  const [status, setStatus] = useState('');
  const [newOpen, setNewOpen] = useState(false);
  const dq = useDebounced(q, 250);
  const load = useCallback(() => {
    const params = new URLSearchParams();
    if (dq) params.set('q', dq);
    if (status) params.set('status', status);
    get<{ projects: ProjectListItem[] }>(`/projects?${params}`).then((r) => setProjects(r.projects));
    get('/dashboard').then(setDash);
  }, [dq, status]);
  useEffect(load, [load]);
  const s = dash?.stats;
  const canCreate = user?.role !== 'client' || user.memberships.some((m) => m.role !== 'viewer');
  return (
    <div className="h-full overflow-y-auto">
      <PageHeader
        title={`Welcome back, ${user?.name.split(' ')[0]}`}
        subtitle={user?.memberships.length ? user.memberships.map((m) => m.orgName).join(' · ') : 'Your product projects'}
        actions={
          canCreate && (
            <Button variant="primary" icon={<Plus className="size-4" />} onClick={() => setNewOpen(true)}>
              New project
            </Button>
          )
        }
      />
      <div className="p-6 space-y-6 max-w-[1400px]">
        <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-6 gap-3">
          <Stat label="Total projects" value={s ? s.total : '–'} />
          <Stat label="Active" value={s ? s.active : '–'} onClick={() => setStatus('draft,in_progress,ready_for_review,changes_requested')} />
          <Stat label="Pending review" value={s ? s.pending_review : '–'} onClick={() => setStatus('submitted,resubmitted,under_review')} />
          <Stat label="Completed" value={s ? s.completed : '–'} tone="ok" onClick={() => setStatus('approved,exported')} />
          <Stat label="Products submitted" value={s ? s.products_submitted.toLocaleString() : '–'} hint={s ? `${s.products.toLocaleString()} total` : undefined} />
          <Stat label="Incomplete products" value={s ? s.incomplete_products.toLocaleString() : '–'} tone={s?.incomplete_products ? 'warn' : undefined} hint={s ? `Avg. completion ${s.avg_completion}%` : undefined} />
        </div>
        {s?.changes_requested > 0 && (
          <div className="rounded-md border border-danger/30 bg-danger-soft px-4 py-2.5 text-[13px] flex items-center justify-between">
            <span>
              <strong>{s.changes_requested}</strong> project{s.changes_requested === 1 ? ' needs' : 's need'} corrections from you.
            </span>
            <Button size="xs" onClick={() => setStatus('changes_requested')}>Show</Button>
          </div>
        )}
        <div className="grid grid-cols-1 xl:grid-cols-[1fr_320px] gap-6">
          <Card
            title="Projects"
            actions={
              <div className="flex items-center gap-2">
                <div className="relative">
                  <Search className="size-3.5 absolute left-2 top-2 text-fg-subtle" />
                  <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search projects" className="h-7 pl-7 w-48" />
                </div>
                <Select value={status} onChange={(e) => setStatus(e.target.value)} className="h-7">
                  <option value="">All statuses</option>
                  {PROJECT_STATUSES.map((st) => (
                    <option key={st.value} value={st.value}>{st.label}</option>
                  ))}
                  {status.includes(',') && <option value={status}>Filtered</option>}
                </Select>
              </div>
            }
          >
            {!projects ? (
              <div className="p-8 flex justify-center"><Spinner /></div>
            ) : projects.length === 0 ? (
              <Empty title={q || status ? 'No matching projects' : 'No projects yet'} action={canCreate && !q && !status && <Button variant="primary" onClick={() => setNewOpen(true)} icon={<Plus className="size-4" />}>Create your first project</Button>}>
                {!q && !status && 'A project holds one product catalog: paste products from Excel, upload images, then submit it for review.'}
              </Empty>
            ) : (
              <ProjectTable projects={projects} onChanged={load} showOrg={user?.role !== 'client' || (user?.memberships.length ?? 0) > 1} />
            )}
          </Card>
          <Card title="Recent activity">
            <div className="divide-y divide-line max-h-[520px] overflow-y-auto">
              {(dash?.activity ?? []).map((a: any) => (
                <div key={a.id} className="px-4 py-2.5 text-[13px]">
                  <div>
                    <span className="font-medium">{a.userName ?? 'System'}</span> {ACTION_LABELS[a.action] ?? a.action.replace(/[._]/g, ' ')}
                  </div>
                  <div className="text-xs text-fg-subtle">
                    <Link to={`/projects/${a.projectId}`} className="hover:underline">{a.projectName}</Link> · {timeAgo(a.at)}
                  </div>
                </div>
              ))}
              {dash && !dash.activity.length && <div className="px-4 py-6 text-fg-subtle text-[13px]">Nothing yet.</div>}
            </div>
          </Card>
        </div>
      </div>
      <NewProjectDialog open={newOpen} onClose={() => setNewOpen(false)} />
    </div>
  );
}
