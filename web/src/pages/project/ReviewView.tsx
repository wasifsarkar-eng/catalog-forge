import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ClipboardCheck, History } from 'lucide-react';
import { useStore } from '../../store/useStore';
import { get } from '../../lib/api';
import { Badge, Card, Segmented, Spinner, StatusBadge } from '../../components/ui';
import { dateTime, timeAgo } from '../../lib/format';
import { STATUS_LABEL } from '@shared/workflow';
import { CommentThread, NewCommentBox, useComments, type Comment } from './CommentsPanel';

const STATUS_HELP: Record<string, string> = {
  draft: 'Start adding products. The catalog is private to your team until you submit it.',
  in_progress: 'Keep filling in products. Submit when everything required is complete.',
  ready_for_review: 'All required information is complete and there are no errors — ready to submit.',
  submitted: 'Submitted. Our team will start reviewing shortly; editing is locked meanwhile.',
  under_review: 'Our team is reviewing the catalog.',
  changes_requested: 'Corrections were requested. Fix the items below, then resubmit.',
  resubmitted: 'Resubmitted with corrections. Waiting for the next review.',
  approved: 'Approved! The catalog can now be exported.',
  exported: 'Approved and exported.',
};

export default function ReviewView() {
  const store = useStore();
  const nav = useNavigate();
  const [data, setData] = useState<{ submissions: any[]; history: any[] } | null>(null);
  const [filter, setFilter] = useState<'open' | 'corrections' | 'all' | 'internal'>('open');
  const { comments, reload } = useComments('');
  const status = store.project.status;
  useEffect(() => {
    get(`/projects/${store.projectId}/review`).then(setData);
  }, [store.projectId, status]);

  const all = comments ?? [];
  const roots = all.filter((c) => !c.parentId).filter((c) => (filter === 'open' ? !c.resolvedAt : filter === 'corrections' ? c.kind === 'correction' : filter === 'internal' ? c.isInternal : true)).reverse();
  const openCorrections = all.filter((c) => !c.parentId && c.kind === 'correction' && !c.resolvedAt).length;

  const jump = (c: Comment) => {
    if (c.variationId) {
      store.setView('variations', { product: c.productId ?? '', search: c.variationSku ?? '' });
      nav(`/projects/${store.projectId}/variations`);
    } else if (c.productId) {
      const p = store.products.get(c.productId);
      store.setView('products', { search: p?.sku || p?.name || '', quick: 'all', colFilters: {} });
      nav(`/projects/${store.projectId}/products`);
    }
  };

  return (
    <div className="h-full overflow-y-auto">
      <div className="p-6 grid grid-cols-1 xl:grid-cols-[1fr_380px] gap-6 max-w-[1300px]">
        <div className="space-y-6 min-w-0">
          <div className="rounded-lg border border-line p-4 flex items-start gap-3">
            <ClipboardCheck className="size-5 text-accent mt-0.5" />
            <div className="flex-1">
              <div className="flex items-center gap-2">
                <span className="font-medium">Status</span>
                <StatusBadge status={status} />
                {openCorrections > 0 && <Badge tone="red">{openCorrections} open correction{openCorrections === 1 ? '' : 's'}</Badge>}
              </div>
              <p className="text-[13px] text-fg-muted mt-1">{STATUS_HELP[status]}</p>
              {store.project.assignees.length > 0 && <p className="text-xs text-fg-subtle mt-1">Reviewer: {store.project.assignees.map((a) => a.name).join(', ')}</p>}
              <p className="text-xs text-fg-subtle mt-1">Use the buttons at the top right to submit, review or approve.</p>
            </div>
          </div>
          <Card
            title="Comments & corrections"
            actions={
              <Segmented
                value={filter}
                onChange={setFilter}
                items={[
                  { value: 'open', label: 'Open' },
                  { value: 'corrections', label: 'Corrections' },
                  { value: 'all', label: 'All' },
                  ...(store.project.permissions.isStaff ? [{ value: 'internal' as const, label: 'Internal notes' }] : []),
                ]}
              />
            }
          >
            <div className="p-4 space-y-3">
              <NewCommentBox onPosted={reload} />
              {!comments ? (
                <Spinner />
              ) : roots.length ? (
                roots.map((c) => <CommentThread key={c.id} c={c} replies={all.filter((r) => r.parentId === c.id)} onChanged={reload} showTarget onJump={jump} />)
              ) : (
                <p className="text-fg-subtle text-[13px]">No {filter === 'open' ? 'open ' : ''}comments.</p>
              )}
            </div>
          </Card>
        </div>
        <div className="space-y-6">
          <Card title="Submissions">
            {!data ? (
              <div className="p-4"><Spinner /></div>
            ) : data.submissions.length ? (
              <div className="divide-y divide-line">
                {data.submissions.map((s) => (
                  <div key={s.id} className="px-4 py-3 text-[13px]">
                    <div className="flex items-center gap-2">
                      <span className="font-medium">Submission #{s.number}</span>
                      <Badge tone={s.status === 'approved' ? 'green' : s.status === 'changes_requested' ? 'red' : 'violet'}>{s.status.replace(/_/g, ' ')}</Badge>
                    </div>
                    <div className="text-xs text-fg-subtle">
                      {s.userName} · {dateTime(s.submittedAt)}
                    </div>
                    {s.stats?.totalProducts !== undefined && (
                      <div className="text-xs text-fg-muted mt-1">
                        {s.stats.totalProducts} products · {s.stats.score}% complete · {s.stats.errorCount} errors
                      </div>
                    )}
                    {s.message && <div className="mt-1 text-fg-muted">“{s.message}”</div>}
                    {s.snapshotId && (
                      <button className="text-xs text-accent hover:underline mt-1 flex items-center gap-1" onClick={() => nav(`/projects/${store.projectId}/history?snapshot=${s.snapshotId}`)}>
                        <History className="size-3" /> View this version
                      </button>
                    )}
                  </div>
                ))}
              </div>
            ) : (
              <p className="p-4 text-fg-subtle text-[13px]">Not submitted yet.</p>
            )}
          </Card>
          <Card title="Review history">
            <div className="divide-y divide-line">
              {(data?.history ?? []).map((h) => (
                <div key={h.id} className="px-4 py-2.5 text-[13px]">
                  <div>
                    <span className="font-medium">{h.userName}</span> → <span className="text-fg-muted">{STATUS_LABEL[h.to] ?? h.to}</span>
                  </div>
                  {h.note && <div className="text-fg-muted text-xs mt-0.5 whitespace-pre-wrap">{h.note}</div>}
                  <div className="text-[11px] text-fg-subtle">{timeAgo(h.at)}</div>
                </div>
              ))}
              {data && !data.history.length && <p className="p-4 text-fg-subtle text-[13px]">No review activity yet.</p>}
            </div>
          </Card>
        </div>
      </div>
    </div>
  );
}
