import { useCallback, useEffect, useState } from 'react';
import { Link, Route, Routes, useNavigate } from 'react-router-dom';
import { Plus, RefreshCw, Search } from 'lucide-react';
import { get, patch, post, put, errorMessage } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { PageHeader } from '../../components/AppShell';
import { Badge, Button, Card, Checkbox, Field, Input, Modal, Progress, Select, Spinner, Stat, StatusBadge, Tabs, useDebounced, useUi } from '../../components/ui';
import { ACTION_LABELS, dateTime, timeAgo } from '../../lib/format';
import { PROJECT_STATUSES, STATUS_LABEL } from '@shared/workflow';
import { NewProjectDialog, ProjectTable, type ProjectListItem } from '../Dashboard';
import { OrgMembers } from '../Account';

export default function AdminPages() {
  return (
    <Routes>
      <Route index element={<Overview />} />
      <Route path="projects" element={<AllProjects />} />
      <Route path="clients" element={<Clients />} />
      <Route path="users" element={<Users />} />
      <Route path="jobs" element={<Jobs />} />
      <Route path="activity" element={<ActivityPage />} />
      <Route path="settings" element={<SystemSettings />} />
    </Routes>
  );
}

function Overview() {
  const [d, setD] = useState<any>(null);
  const nav = useNavigate();
  useEffect(() => {
    get('/admin/overview').then(setD);
  }, []);
  if (!d) return <div className="p-6"><Spinner /></div>;
  const buckets = ['0–20%', '20–40%', '40–60%', '60–80%', '80–100%', '100%'];
  return (
    <div className="h-full overflow-y-auto">
      <PageHeader title="Admin overview" subtitle="Submissions waiting for review, project health and system status." />
      <div className="p-6 space-y-6 max-w-[1400px]">
        <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-6 gap-3">
          <Stat label="Pending reviews" value={d.projects.pending_review} tone={d.projects.pending_review ? 'warn' : undefined} />
          <Stat label="Projects" value={d.projects.total} hint={`${d.projects.unassigned} unassigned`} onClick={() => nav('projects')} />
          <Stat label="Clients" value={d.organizations} onClick={() => nav('clients')} />
          <Stat label="Products" value={d.projects.products.toLocaleString()} hint={`${d.projects.variations.toLocaleString()} variations`} />
          <Stat label="Images" value={d.projects.images.toLocaleString()} />
          <Stat label="Failed jobs (7d)" value={d.jobs.failed ?? 0} tone={d.jobs.failed ? 'danger' : 'ok'} onClick={() => nav('jobs')} />
        </div>
        <div className="grid grid-cols-1 xl:grid-cols-[1fr_360px] gap-6">
          <Card title="Review queue">
            {d.reviewQueue.length ? (
              <table className="w-full text-[13px]">
                <tbody>
                  {d.reviewQueue.map((p: any) => (
                    <tr key={p.id} className="border-b border-line last:border-0 hover:bg-subtle cursor-pointer" onClick={() => nav(`/projects/${p.id}/review`)}>
                      <td className="px-4 py-2.5"><div className="font-medium">{p.name}</div><div className="text-xs text-fg-subtle">{p.orgName} · {p.productCount.toLocaleString()} products</div></td>
                      <td className="px-3 py-2.5"><StatusBadge status={p.status} /></td>
                      <td className="px-3 py-2.5 w-36"><div className="flex items-center gap-2"><Progress value={p.completionScore} className="w-20" /><span className="text-xs">{Math.round(p.completionScore)}%</span></div></td>
                      <td className="px-3 py-2.5 text-xs text-fg-muted">{p.assignees.length ? p.assignees.join(', ') : <span className="text-warn">Unassigned</span>}</td>
                      <td className="px-3 py-2.5 text-xs text-fg-subtle whitespace-nowrap">waiting {timeAgo(p.lastActivityAt).replace(' ago', '')}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : (
              <p className="p-4 text-fg-subtle text-[13px]">No catalogs waiting for review.</p>
            )}
          </Card>
          <div className="space-y-6">
            <Card title="Projects by status">
              <div className="p-4 space-y-1.5 text-[13px]">
                {PROJECT_STATUSES.map((s) => (
                  <Link key={s.value} to={`projects?status=${s.value}`} className="flex items-center justify-between hover:text-accent">
                    <span>{s.label}</span>
                    <span className="tabular-nums">{d.byStatus[s.value] ?? 0}</span>
                  </Link>
                ))}
              </div>
            </Card>
            <Card title="Completion distribution">
              <div className="p-4 space-y-1.5 text-[13px]">
                {buckets.map((label, i) => {
                  const n = d.completionBuckets.find((b: any) => b.bucket === i + 1)?.count ?? 0;
                  const max = Math.max(1, ...d.completionBuckets.map((b: any) => b.count));
                  return (
                    <div key={label} className="flex items-center gap-2">
                      <span className="w-16 text-xs text-fg-muted">{label}</span>
                      <div className="flex-1 h-2 rounded bg-muted overflow-hidden"><div className="h-full bg-accent" style={{ width: `${(n / max) * 100}%` }} /></div>
                      <span className="w-6 text-right text-xs tabular-nums">{n}</span>
                    </div>
                  );
                })}
              </div>
            </Card>
          </div>
        </div>
      </div>
    </div>
  );
}

function AllProjects() {
  const { isSuper } = useAuth();
  const params = new URLSearchParams(location.search);
  const [status, setStatus] = useState(params.get('status') ?? '');
  const [q, setQ] = useState('');
  const [mine, setMine] = useState(false);
  const [archived, setArchived] = useState(false);
  const [list, setList] = useState<ProjectListItem[] | null>(null);
  const [newOpen, setNewOpen] = useState(false);
  const dq = useDebounced(q, 250);
  const load = useCallback(() => {
    const p = new URLSearchParams();
    if (status) p.set('status', status);
    if (dq) p.set('q', dq);
    if (mine) p.set('assigned', 'me');
    if (archived) p.set('archived', 'true');
    get<{ projects: ProjectListItem[] }>(`/projects?${p}`).then((r) => setList(r.projects));
  }, [status, dq, mine, archived]);
  useEffect(load, [load]);
  return (
    <div className="h-full overflow-y-auto">
      <PageHeader title="All projects" subtitle={isSuper ? 'Every client project.' : 'Projects assigned to you.'} actions={<Button variant="primary" icon={<Plus className="size-4" />} onClick={() => setNewOpen(true)}>New project for a client</Button>} />
      <div className="p-6 max-w-[1400px]">
        <Card
          title={`${list?.length ?? '…'} projects`}
          actions={
            <div className="flex items-center gap-2">
              <div className="relative"><Search className="size-3.5 absolute left-2 top-2 text-fg-subtle" /><Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Project or client" className="h-7 pl-7 w-48" /></div>
              <Select value={status} onChange={(e) => setStatus(e.target.value)} className="h-7">
                <option value="">All statuses</option>
                {PROJECT_STATUSES.map((s) => <option key={s.value} value={s.value}>{s.label}</option>)}
              </Select>
              <Checkbox checked={mine} onChange={setMine} label={<span className="text-xs">Assigned to me</span>} />
              <Checkbox checked={archived} onChange={setArchived} label={<span className="text-xs">Archived</span>} />
            </div>
          }
        >
          {!list ? <div className="p-6"><Spinner /></div> : list.length ? <ProjectTable projects={list} showOrg onChanged={load} /> : <p className="p-4 text-fg-subtle text-[13px]">No projects.</p>}
        </Card>
      </div>
      <NewProjectDialog open={newOpen} onClose={() => setNewOpen(false)} />
    </div>
  );
}

function Clients() {
  const { isSuper } = useAuth();
  const ui = useUi();
  const [orgs, setOrgs] = useState<any[] | null>(null);
  const [open, setOpen] = useState<any>(null);
  const [creating, setCreating] = useState(false);
  const [form, setForm] = useState({ name: '', ownerEmail: '', ownerName: '', ownerPassword: '' });
  const load = () => get<{ orgs: any[] }>('/admin/orgs').then((r) => setOrgs(r.orgs));
  useEffect(() => {
    load();
  }, []);
  return (
    <div className="h-full overflow-y-auto">
      <PageHeader title="Clients" subtitle="Client organizations. Each organization's data is isolated from every other client." actions={isSuper && <Button variant="primary" icon={<Plus className="size-4" />} onClick={() => setCreating(true)}>New client</Button>} />
      <div className="p-6 max-w-[1200px]">
        <Card>
          {!orgs ? (
            <div className="p-6"><Spinner /></div>
          ) : (
            <table className="w-full text-[13px]">
              <thead className="text-xs text-fg-muted border-b border-line"><tr><th className="text-left font-medium px-4 py-2">Organization</th><th className="text-right font-medium px-3 py-2">Members</th><th className="text-right font-medium px-3 py-2">Projects</th><th className="text-right font-medium px-3 py-2">Products</th><th className="px-3 py-2" /><th /></tr></thead>
              <tbody>
                {orgs.map((o) => (
                  <tr key={o.id} className="border-b border-line last:border-0">
                    <td className="px-4 py-2.5"><div className="font-medium">{o.name}</div><div className="text-xs text-fg-subtle">since {dateTime(o.createdAt)}</div></td>
                    <td className="px-3 py-2.5 text-right">{o.members}</td>
                    <td className="px-3 py-2.5 text-right">{o.projects}</td>
                    <td className="px-3 py-2.5 text-right">{o.products.toLocaleString()}</td>
                    <td className="px-3 py-2.5">{o.isActive ? <Badge tone="green">Active</Badge> : <Badge tone="red">Suspended</Badge>}</td>
                    <td className="px-3 py-2.5 text-right whitespace-nowrap">
                      <Button size="xs" onClick={() => setOpen(o)}>Members</Button>
                      {isSuper && <Button size="xs" variant="ghost" onClick={async () => { await patch(`/admin/orgs/${o.id}`, { isActive: !o.isActive }); load(); }}>{o.isActive ? 'Suspend' : 'Reactivate'}</Button>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Card>
      </div>
      {open && (
        <Modal open onClose={() => setOpen(null)} title={open.name} width={720}>
          <OrgMembers orgId={open.id} orgName={open.name} isOwner={isSuper} />
        </Modal>
      )}
      <Modal
        open={creating}
        onClose={() => setCreating(false)}
        title="New client organization"
        footer={<><Button variant="ghost" onClick={() => setCreating(false)}>Cancel</Button><Button variant="primary" disabled={!form.name.trim()} onClick={async () => { try { await post('/admin/orgs', { ...form, ownerEmail: form.ownerEmail || undefined, ownerPassword: form.ownerPassword || undefined, ownerName: form.ownerName || undefined }); setCreating(false); load(); } catch (e) { ui.toast('error', errorMessage(e)); } }}>Create</Button></>}
      >
        <div className="space-y-3">
          <Field label="Organization name"><Input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></Field>
          <Field label="Owner email (optional)"><Input type="email" value={form.ownerEmail} onChange={(e) => setForm({ ...form, ownerEmail: e.target.value })} /></Field>
          <Field label="Owner name"><Input value={form.ownerName} onChange={(e) => setForm({ ...form, ownerName: e.target.value })} /></Field>
          <Field label="Initial password (new users only)"><Input type="password" value={form.ownerPassword} onChange={(e) => setForm({ ...form, ownerPassword: e.target.value })} /></Field>
        </div>
      </Modal>
    </div>
  );
}

function Users() {
  const ui = useUi();
  const { user: me } = useAuth();
  const [users, setUsers] = useState<any[] | null>(null);
  const [q, setQ] = useState('');
  const [role, setRole] = useState('');
  const [creating, setCreating] = useState(false);
  const [orgs, setOrgs] = useState<any[]>([]);
  const [form, setForm] = useState({ email: '', name: '', role: 'admin', password: '', orgId: '', orgRole: 'member' });
  const dq = useDebounced(q, 250);
  const load = useCallback(() => get<{ users: any[] }>(`/admin/users?q=${encodeURIComponent(dq)}&role=${role}`).then((r) => setUsers(r.users)), [dq, role]);
  useEffect(() => {
    load();
  }, [load]);
  useEffect(() => {
    get<{ orgs: any[] }>('/admin/orgs').then((r) => setOrgs(r.orgs));
  }, []);
  const update = async (id: string, body: any) => {
    try {
      await patch(`/admin/users/${id}`, body);
      load();
    } catch (e) {
      ui.toast('error', errorMessage(e));
    }
  };
  return (
    <div className="h-full overflow-y-auto">
      <PageHeader title="Users & permissions" subtitle="Super admins manage everything. Admins / product managers review projects assigned to them. Clients only see their organization." actions={<Button variant="primary" icon={<Plus className="size-4" />} onClick={() => setCreating(true)}>New user</Button>} />
      <div className="p-6 max-w-[1300px]">
        <Card
          actions={
            <div className="flex items-center gap-2">
              <div className="relative"><Search className="size-3.5 absolute left-2 top-2 text-fg-subtle" /><Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Name or email" className="h-7 pl-7 w-48" /></div>
              <Select value={role} onChange={(e) => setRole(e.target.value)} className="h-7"><option value="">All roles</option><option value="super_admin">Super admin</option><option value="admin">Admin / PM</option><option value="client">Client</option></Select>
            </div>
          }
          title={`${users?.length ?? '…'} users`}
        >
          {!users ? <div className="p-6"><Spinner /></div> : (
            <table className="w-full text-[13px]">
              <tbody>
                {users.map((u) => (
                  <tr key={u.id} className="border-b border-line last:border-0">
                    <td className="px-4 py-2"><div className="font-medium">{u.name}</div><div className="text-xs text-fg-subtle">{u.email}</div></td>
                    <td className="px-3 py-2 text-xs text-fg-muted">{u.memberships.map((m: any) => `${m.orgName} (${m.role})`).join(', ') || (u.role !== 'client' ? `${u.assignedProjects} assigned projects` : '—')}</td>
                    <td className="px-3 py-2">
                      <Select value={u.role} disabled={u.id === me!.id} className="h-7" onChange={(e) => update(u.id, { role: e.target.value })}>
                        <option value="super_admin">Super admin</option>
                        <option value="admin">Admin / PM</option>
                        <option value="client">Client</option>
                      </Select>
                    </td>
                    <td className="px-3 py-2 text-xs text-fg-subtle whitespace-nowrap">{u.lastLoginAt ? `last seen ${timeAgo(u.lastLoginAt)}` : 'never signed in'}</td>
                    <td className="px-3 py-2 text-right whitespace-nowrap">
                      <Button size="xs" variant="ghost" onClick={async () => { const p = await ui.prompt({ title: `Reset password for ${u.name}`, label: 'New password (min. 8 characters)', confirmLabel: 'Set password' }); if (p && p.length >= 8) update(u.id, { password: p }); }}>Reset password</Button>
                      {u.id !== me!.id && <Button size="xs" variant={u.isActive ? 'ghost' : 'secondary'} onClick={() => update(u.id, { isActive: !u.isActive })}>{u.isActive ? 'Deactivate' : 'Activate'}</Button>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Card>
      </div>
      <Modal
        open={creating}
        onClose={() => setCreating(false)}
        title="New user"
        footer={<><Button variant="ghost" onClick={() => setCreating(false)}>Cancel</Button><Button variant="primary" onClick={async () => { try { await post('/admin/users', { ...form, orgId: form.orgId || undefined }); setCreating(false); load(); } catch (e) { ui.toast('error', errorMessage(e)); } }}>Create user</Button></>}
      >
        <div className="space-y-3">
          <Field label="Name"><Input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></Field>
          <Field label="Email"><Input type="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} /></Field>
          <Field label="Role">
            <Select className="w-full" value={form.role} onChange={(e) => setForm({ ...form, role: e.target.value })}>
              <option value="admin">Admin / Product manager</option>
              <option value="super_admin">Super admin</option>
              <option value="client">Client</option>
            </Select>
          </Field>
          {form.role === 'client' && (
            <div className="grid grid-cols-2 gap-3">
              <Field label="Organization"><Select className="w-full" value={form.orgId} onChange={(e) => setForm({ ...form, orgId: e.target.value })}><option value="">—</option>{orgs.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}</Select></Field>
              <Field label="Org role"><Select className="w-full" value={form.orgRole} onChange={(e) => setForm({ ...form, orgRole: e.target.value })}><option value="owner">Owner</option><option value="member">Member</option><option value="viewer">Viewer</option></Select></Field>
            </div>
          )}
          <Field label="Initial password"><Input type="password" value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} /></Field>
        </div>
      </Modal>
    </div>
  );
}

function Jobs() {
  const { isSuper } = useAuth();
  const [data, setData] = useState<any>(null);
  const [status, setStatus] = useState('');
  const load = useCallback(() => get(`/admin/jobs?status=${status}`).then(setData), [status]);
  useEffect(() => {
    load();
    const t = setInterval(load, 3000);
    return () => clearInterval(t);
  }, [load]);
  const counts = (data?.counts ?? []) as { type: string; status: string; count: number }[];
  const types = [...new Set(counts.map((c) => c.type))];
  return (
    <div className="h-full overflow-y-auto">
      <PageHeader title="Background jobs" subtitle="Image processing, ZIP extraction, imports, exports, statistics and email delivery run in a durable PostgreSQL-backed queue." actions={<Button icon={<RefreshCw className="size-3.5" />} onClick={load}>Refresh</Button>} />
      <div className="p-6 space-y-6 max-w-[1300px]">
        <Card title="By type">
          <table className="w-full text-[13px]">
            <thead className="text-xs text-fg-muted"><tr><th className="text-left font-medium px-4 py-2">Type</th>{['queued', 'running', 'completed', 'failed'].map((s) => <th key={s} className="text-right font-medium px-3 py-2">{s}</th>)}</tr></thead>
            <tbody>
              {types.map((t) => (
                <tr key={t} className="border-t border-line">
                  <td className="px-4 py-1.5 font-mono text-xs">{t}</td>
                  {['queued', 'running', 'completed', 'failed'].map((s) => <td key={s} className={`px-3 py-1.5 text-right tabular-nums ${s === 'failed' && counts.find((c) => c.type === t && c.status === s) ? 'text-danger' : ''}`}>{counts.find((c) => c.type === t && c.status === s)?.count ?? 0}</td>)}
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
        <Card title="Recent jobs" actions={<Select value={status} onChange={(e) => setStatus(e.target.value)} className="h-7"><option value="">All</option><option value="queued">Queued</option><option value="running">Running</option><option value="failed">Failed</option><option value="completed">Completed</option></Select>}>
          {!data ? <div className="p-6"><Spinner /></div> : (
            <table className="w-full text-[13px]">
              <tbody>
                {data.jobs.map((j: any) => (
                  <tr key={j.id} className="border-b border-line last:border-0 align-top">
                    <td className="px-4 py-2 text-xs text-fg-subtle tabular-nums">#{j.id}</td>
                    <td className="px-3 py-2 font-mono text-xs">{j.type}</td>
                    <td className="px-3 py-2"><Badge tone={j.status === 'completed' ? 'green' : j.status === 'failed' ? 'red' : j.status === 'running' ? 'blue' : 'gray'}>{j.status}</Badge></td>
                    <td className="px-3 py-2 text-xs">{j.projectName ? <Link to={`/projects/${j.projectId}`} className="hover:underline">{j.projectName}</Link> : '—'}</td>
                    <td className="px-3 py-2 text-xs text-fg-muted">attempt {j.attempts}/{j.maxAttempts}{j.progress?.done !== undefined ? ` · ${j.progress.done}/${j.progress.total}` : ''}{j.error && <div className="text-danger max-w-md truncate" title={j.error}>{j.error.split('\n')[0]}</div>}</td>
                    <td className="px-3 py-2 text-xs text-fg-subtle whitespace-nowrap">{timeAgo(j.createdAt)}</td>
                    <td className="px-3 py-2 text-right">{isSuper && j.status === 'failed' && <Button size="xs" onClick={async () => (await post(`/admin/jobs/${j.id}/retry`), load())}>Retry</Button>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Card>
      </div>
    </div>
  );
}

function ActivityPage() {
  const [rows, setRows] = useState<any[] | null>(null);
  const [action, setAction] = useState('');
  const load = (before?: number) =>
    get<{ activity: any[] }>(`/admin/activity?${action ? `action=${action}&` : ''}${before ? `before=${before}` : ''}`).then((r) => setRows((cur) => (before && cur ? [...cur, ...r.activity] : r.activity)));
  useEffect(() => {
    load();
  }, [action]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <div className="h-full overflow-y-auto">
      <PageHeader title="Activity log" subtitle="Audit trail of sign-ins, workflow actions, imports, exports and configuration changes." />
      <div className="p-6 max-w-[1200px]">
        <Card actions={<Select value={action} onChange={(e) => setAction(e.target.value)} className="h-7"><option value="">All actions</option><option value="auth">Authentication</option><option value="workflow">Workflow</option><option value="export">Exports</option><option value="import">Imports</option><option value="comment">Comments</option><option value="project">Projects</option><option value="user">Users</option><option value="org">Organizations</option></Select>}>
          {!rows ? <div className="p-6"><Spinner /></div> : (
            <>
              <table className="w-full text-[13px]">
                <tbody>
                  {rows.map((a) => (
                    <tr key={a.id} className="border-b border-line last:border-0">
                      <td className="px-4 py-2 whitespace-nowrap text-xs text-fg-subtle">{dateTime(a.at)}</td>
                      <td className="px-3 py-2"><span className="font-medium">{a.userName ?? 'System'}</span> {ACTION_LABELS[a.action] ?? <span className="font-mono text-xs">{a.action}</span>}</td>
                      <td className="px-3 py-2 text-xs text-fg-muted">{a.projectName ? <Link className="hover:underline" to={`/projects/${a.projectId}`}>{a.projectName}</Link> : a.orgName ?? ''}</td>
                      <td className="px-3 py-2 text-xs text-fg-subtle">{a.ip}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {rows.length >= 200 && <div className="p-3"><Button size="sm" onClick={() => load(rows[rows.length - 1].id)}>Load more</Button></div>}
            </>
          )}
        </Card>
      </div>
    </div>
  );
}

function SystemSettings() {
  const ui = useUi();
  const [settings, setSettings] = useState<any>(null);
  const [emails, setEmails] = useState<any[]>([]);
  const [tab, setTab] = useState<'general' | 'email'>('general');
  useEffect(() => {
    get('/admin/settings').then((r: any) => setSettings(r.settings));
    get('/admin/outbox').then((r: any) => setEmails(r.emails));
  }, []);
  return (
    <div className="h-full overflow-y-auto">
      <PageHeader title="System" subtitle="Platform-wide settings and outgoing email." />
      <Tabs className="px-6" value={tab} onChange={setTab} items={[{ value: 'general', label: 'General' }, { value: 'email', label: 'Email outbox', count: emails.length }]} />
      <div className="p-6 max-w-[1100px]">
        {tab === 'general' && settings && (
          <Card title="Registration">
            <div className="p-4 space-y-2 text-[13px]">
              <Checkbox
                checked={settings.allowRegistration !== false}
                onChange={async (v) => {
                  try {
                    const r = await put<{ settings: any }>('/admin/settings', { allowRegistration: v });
                    setSettings(r.settings);
                  } catch (e) {
                    ui.toast('error', errorMessage(e));
                  }
                }}
                label="Allow new clients to create accounts themselves"
              />
              <p className="text-xs text-fg-subtle">When disabled, create client organizations and users from the Clients and Users pages.</p>
            </div>
          </Card>
        )}
        {tab === 'email' && (
          <Card title="Recent emails">
            <p className="px-4 pt-3 text-xs text-fg-muted">Status “logged” means no SMTP server is configured (set SMTP_URL); messages are recorded here instead of being sent.</p>
            <div className="divide-y divide-line">
              {emails.map((m) => (
                <details key={m.id} className="px-4 py-2 text-[13px]">
                  <summary className="cursor-pointer flex items-center gap-3">
                    <Badge tone={m.status === 'sent' ? 'green' : m.status === 'failed' ? 'red' : 'gray'}>{m.status}</Badge>
                    <span className="flex-1 truncate">{m.subject}</span>
                    <span className="text-xs text-fg-subtle">{m.to}</span>
                    <span className="text-xs text-fg-subtle">{timeAgo(m.createdAt)}</span>
                  </summary>
                  <pre className="whitespace-pre-wrap text-xs text-fg-muted mt-2 bg-subtle rounded p-2">{m.body}</pre>
                  {m.error && <div className="text-xs text-danger">{m.error}</div>}
                </details>
              ))}
              {!emails.length && <p className="p-4 text-fg-subtle text-[13px]">No emails yet.</p>}
            </div>
          </Card>
        )}
      </div>
    </div>
  );
}

export { STATUS_LABEL };
