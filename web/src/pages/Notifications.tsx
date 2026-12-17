import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Bell } from 'lucide-react';
import { get, post } from '../lib/api';
import { PageHeader } from '../components/AppShell';
import { Button, Card, Empty, Spinner, cx } from '../components/ui';
import { timeAgo } from '../lib/format';

export default function NotificationsPage() {
  const nav = useNavigate();
  const [data, setData] = useState<{ unread: number; notifications: any[] } | null>(null);
  const load = () => get('/notifications').then(setData);
  useEffect(() => {
    load();
  }, []);
  return (
    <div className="h-full overflow-y-auto">
      <PageHeader
        title="Notifications"
        subtitle={data ? `${data.unread} unread` : undefined}
        actions={data?.unread ? <Button onClick={async () => (await post('/notifications/read', { all: true }), load())}>Mark all as read</Button> : undefined}
      />
      <div className="p-6 max-w-3xl">
        <Card>
          {!data ? (
            <div className="p-6"><Spinner /></div>
          ) : !data.notifications.length ? (
            <Empty icon={<Bell className="size-6" />} title="You're all caught up" />
          ) : (
            <div className="divide-y divide-line">
              {data.notifications.map((n) => (
                <button
                  key={n.id}
                  className={cx('w-full text-left px-4 py-3 hover:bg-subtle flex gap-3', !n.read && 'bg-accent-soft/40')}
                  onClick={async () => {
                    if (!n.read) await post('/notifications/read', { ids: [n.id] });
                    if (n.link) nav(n.link);
                    else load();
                  }}
                >
                  <span className={cx('mt-1.5 size-2 rounded-full shrink-0', n.read ? 'bg-transparent' : 'bg-accent')} />
                  <span className="flex-1 min-w-0">
                    <span className="block text-[13px] font-medium">{n.title}</span>
                    {n.body && <span className="block text-xs text-fg-muted mt-0.5 line-clamp-2">{n.body}</span>}
                    <span className="block text-[11px] text-fg-subtle mt-0.5">{n.projectName ? `${n.projectName} · ` : ''}{timeAgo(n.at)}</span>
                  </span>
                </button>
              ))}
            </div>
          )}
        </Card>
      </div>
    </div>
  );
}
