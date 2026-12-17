import { useEffect, useState } from 'react';
import { del, get, patch, post, errorMessage } from '../lib/api';
import { useAuth } from '../lib/auth';
import { PageHeader } from '../components/AppShell';
import { Badge, Button, Card, Checkbox, Field, Input, Modal, Select, useUi } from '../components/ui';

export default function AccountPage() {
  const { user, refresh } = useAuth();
  const ui = useUi();
  const [name, setName] = useState(user!.name);
  const [pw, setPw] = useState({ current: '', next: '' });
  return (
    <div className="h-full overflow-y-auto">
      <PageHeader title="Account" subtitle={`${user!.email} · ${user!.role.replace('_', ' ')}`} />
      <div className="p-6 grid grid-cols-1 xl:grid-cols-2 gap-6 max-w-[1200px]">
        <div className="space-y-6">
          <Card title="Profile">
            <div className="p-4 space-y-3">
              <Field label="Name"><Input value={name} onChange={(e) => setName(e.target.value)} /></Field>
              <Checkbox checked={user!.emailNotifications} onChange={async (v) => (await patch('/auth/me', { emailNotifications: v }), refresh())} label="Email me about submissions, reviews and comments" />
              <Button variant="primary" disabled={name === user!.name} onClick={async () => { await patch('/auth/me', { name }); await refresh(); ui.toast('success', 'Saved'); }}>Save</Button>
            </div>
          </Card>
          <Card title="Change password">
            <div className="p-4 space-y-3">
              <Field label="Current password"><Input type="password" value={pw.current} onChange={(e) => setPw({ ...pw, current: e.target.value })} autoComplete="current-password" /></Field>
              <Field label="New password" hint="At least 8 characters. Other sessions are signed out."><Input type="password" value={pw.next} onChange={(e) => setPw({ ...pw, next: e.target.value })} autoComplete="new-password" /></Field>
              <Button
                disabled={!pw.current || pw.next.length < 8}
                onClick={async () => {
                  try {
                    await patch('/auth/me', { currentPassword: pw.current, newPassword: pw.next });
                    setPw({ current: '', next: '' });
                    ui.toast('success', 'Password changed');
                  } catch (e) {
                    ui.toast('error', errorMessage(e));
                  }
                }}
              >
                Change password
              </Button>
            </div>
          </Card>
        </div>
        <div className="space-y-6">
          {user!.memberships.map((m) => (
            <OrgMembers key={m.orgId} orgId={m.orgId} orgName={m.orgName} isOwner={m.role === 'owner'} />
          ))}
        </div>
      </div>
    </div>
  );
}

export function OrgMembers({ orgId, orgName, isOwner }: { orgId: string; orgName: string; isOwner: boolean }) {
  const ui = useUi();
  const { user } = useAuth();
  const [members, setMembers] = useState<any[]>([]);
  const [adding, setAdding] = useState(false);
  const [form, setForm] = useState({ email: '', name: '', role: 'member', canExport: true, password: '' });
  const load = () => get<{ members: any[] }>(`/orgs/${orgId}/members`).then((r) => setMembers(r.members));
  useEffect(() => {
    load();
  }, [orgId]); // eslint-disable-line react-hooks/exhaustive-deps
  const manage = isOwner || user!.role === 'super_admin';
  return (
    <Card title={`Team · ${orgName}`} actions={manage && <Button size="xs" onClick={() => setAdding(true)}>Add member</Button>}>
      <div className="divide-y divide-line">
        {members.map((m) => (
          <div key={m.id} className="flex items-center gap-3 px-4 py-2 text-[13px]">
            <div className="flex-1 min-w-0">
              <div className="font-medium truncate">{m.name}</div>
              <div className="text-xs text-fg-subtle truncate">{m.email}</div>
            </div>
            {manage && m.id !== user!.id ? (
              <>
                <Checkbox checked={m.canExport} onChange={async (v) => (await patch(`/orgs/${orgId}/members/${m.id}`, { canExport: v }).catch((e) => ui.toast('error', errorMessage(e))), load())} label={<span className="text-xs">Can export</span>} />
                <Select value={m.role} className="h-7" onChange={async (e) => (await patch(`/orgs/${orgId}/members/${m.id}`, { role: e.target.value }).catch((er) => ui.toast('error', errorMessage(er))), load())}>
                  <option value="owner">Owner</option>
                  <option value="member">Member</option>
                  <option value="viewer">Viewer</option>
                </Select>
                <Button size="xs" variant="ghost" onClick={async () => { if (await ui.confirm({ title: `Remove ${m.name}?`, danger: true, confirmLabel: 'Remove' })) { await del(`/orgs/${orgId}/members/${m.id}`).catch((e) => ui.toast('error', errorMessage(e))); load(); } }}>Remove</Button>
              </>
            ) : (
              <Badge>{m.role}</Badge>
            )}
          </div>
        ))}
      </div>
      <Modal
        open={adding}
        onClose={() => setAdding(false)}
        title={`Add a member to ${orgName}`}
        footer={
          <>
            <Button variant="ghost" onClick={() => setAdding(false)}>Cancel</Button>
            <Button
              variant="primary"
              onClick={async () => {
                try {
                  await post(`/orgs/${orgId}/members`, { ...form, password: form.password || undefined });
                  setAdding(false);
                  setForm({ email: '', name: '', role: 'member', canExport: true, password: '' });
                  load();
                } catch (e) {
                  ui.toast('error', errorMessage(e));
                }
              }}
            >
              Add member
            </Button>
          </>
        }
      >
        <div className="space-y-3">
          <Field label="Email"><Input type="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} /></Field>
          <Field label="Name"><Input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></Field>
          <Field label="Role">
            <Select className="w-full" value={form.role} onChange={(e) => setForm({ ...form, role: e.target.value })}>
              <option value="member">Member — edit products and submit catalogs</option>
              <option value="owner">Owner — also manages the team</option>
              <option value="viewer">Viewer — read-only</option>
            </Select>
          </Field>
          <Field label="Initial password" hint="Required for new users; share it with them securely. Leave empty if they already have an account."><Input type="password" value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} /></Field>
          <Checkbox checked={form.canExport} onChange={(v) => setForm({ ...form, canExport: v })} label="Allowed to download approved exports" />
        </div>
      </Modal>
    </Card>
  );
}
