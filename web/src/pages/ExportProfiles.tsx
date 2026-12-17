import { useEffect, useState } from 'react';
import { FileOutput, Trash2 } from 'lucide-react';
import { del, get, patch, errorMessage } from '../lib/api';
import { useAuth } from '../lib/auth';
import { PageHeader } from '../components/AppShell';
import { Badge, Button, Card, Empty, Spinner, useUi } from '../components/ui';
import { dateTime } from '../lib/format';

export default function ExportProfilesPage() {
  const { isStaff, isSuper, user } = useAuth();
  const ui = useUi();
  const [list, setList] = useState<any[] | null>(null);
  const load = () => get<{ profiles: any[] }>('/export-profiles').then((r) => setList(r.profiles));
  useEffect(() => {
    load();
  }, []);
  const canEdit = (p: any) => (p.isSystem ? isSuper : p.orgId ? isStaff || user!.memberships.some((m) => m.orgId === p.orgId && m.role !== 'viewer') : isStaff);
  return (
    <div className="h-full overflow-y-auto">
      <PageHeader title="Export profiles" subtitle="Saved platform mappings and formatting rules. Create or update them from any project's Export tab, then reuse them for future catalogs." />
      <div className="p-6 max-w-5xl">
        <Card>
          {!list ? (
            <div className="p-6"><Spinner /></div>
          ) : !list.length ? (
            <Empty icon={<FileOutput className="size-6" />} title="No profiles" />
          ) : (
            <div className="divide-y divide-line">
              {list.map((p) => (
                <div key={p.id} className="flex items-center gap-3 px-4 py-3 text-[13px]">
                  <div className="flex-1 min-w-0">
                    <div className="font-medium">{p.name}</div>
                    <div className="text-xs text-fg-subtle">
                      {p.platform} · {p.config.columns?.length ? `${p.config.columns.length} mapped columns` : 'platform default columns'}
                      {p.config.options && Object.keys(p.config.options).length ? ` · ${Object.keys(p.config.options).length} options` : ''} · updated {dateTime(p.updatedAt)}
                    </div>
                  </div>
                  <Badge tone={p.isSystem ? 'violet' : p.orgId ? 'gray' : 'blue'}>{p.isSystem ? 'Built-in' : p.orgId ? p.orgName ?? 'Client' : 'Global'}</Badge>
                  {canEdit(p) && !p.isSystem && (
                    <>
                      <Button
                        size="xs"
                        onClick={async () => {
                          const n = await ui.prompt({ title: 'Rename profile', initial: p.name, label: 'Name', confirmLabel: 'Rename' });
                          if (n?.trim()) {
                            await patch(`/export-profiles/${p.id}`, { name: n.trim() }).catch((e) => ui.toast('error', errorMessage(e)));
                            load();
                          }
                        }}
                      >
                        Rename
                      </Button>
                      <Button
                        size="xs"
                        variant="ghost"
                        icon={<Trash2 className="size-3" />}
                        onClick={async () => {
                          if (!(await ui.confirm({ title: `Delete "${p.name}"?`, danger: true, confirmLabel: 'Delete' }))) return;
                          await del(`/export-profiles/${p.id}`);
                          load();
                        }}
                      />
                    </>
                  )}
                </div>
              ))}
            </div>
          )}
        </Card>
      </div>
    </div>
  );
}
