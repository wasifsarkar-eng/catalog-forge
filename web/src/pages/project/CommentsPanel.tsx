import { useCallback, useEffect, useState } from 'react';
import { CheckCircle2, CornerDownRight, EyeOff, MessageSquare, Trash2, X } from 'lucide-react';
import { del, get, patch, post, errorMessage } from '../../lib/api';
import { useStore } from '../../store/useStore';
import { useAuth } from '../../lib/auth';
import { Badge, Button, Checkbox, IconButton, Select, Spinner, Textarea, cx, useUi } from '../../components/ui';
import { timeAgo } from '../../lib/format';
import { fieldLabel } from '@shared/validation';

export interface Comment {
  id: string;
  parentId: string | null;
  productId: string | null;
  variationId: string | null;
  field: string | null;
  kind: 'comment' | 'correction' | 'note';
  body: string;
  isInternal: boolean;
  authorId: string;
  authorName: string;
  authorRole: string;
  productName: string | null;
  productSku: string | null;
  variationSku: string | null;
  resolvedAt: string;
  resolvedByName: string | null;
  createdAt: string;
}

export function useComments(query: string) {
  const store = useStore();
  const [comments, setComments] = useState<Comment[] | null>(null);
  const load = useCallback(() => {
    get<{ comments: Comment[] }>(`/projects/${store.projectId}/comments${query}`).then((r) => setComments(r.comments)).catch(() => setComments([]));
  }, [store.projectId, query]);
  useEffect(load, [load]);
  // refresh when the comment index changes (someone else commented)
  const sig = JSON.stringify(store.commentIndex);
  useEffect(load, [sig]); // eslint-disable-line react-hooks/exhaustive-deps
  return { comments, reload: load };
}

export function CommentThread({ c, replies, onChanged, showTarget, onJump }: { c: Comment; replies: Comment[]; onChanged: () => void; showTarget?: boolean; onJump?: (c: Comment) => void }) {
  const store = useStore();
  const { user } = useAuth();
  const ui = useUi();
  const [reply, setReply] = useState('');
  const [replying, setReplying] = useState(false);
  const cfs = [...store.customFields.values()];
  const resolved = !!c.resolvedAt;
  const toggle = async () => {
    try {
      await patch(`/comments/${c.id}`, { resolved: !resolved });
      onChanged();
      store.pollNow();
    } catch (e) {
      ui.toast('error', errorMessage(e));
    }
  };
  const send = async () => {
    if (!reply.trim()) return;
    try {
      await post(`/projects/${store.projectId}/comments`, { body: reply, parentId: c.id });
      setReply('');
      setReplying(false);
      onChanged();
    } catch (e) {
      ui.toast('error', errorMessage(e));
    }
  };
  return (
    <div className={cx('rounded-md border px-3 py-2.5 text-[13px]', c.isInternal ? 'border-warn/40 bg-warn-soft' : 'border-line', resolved && 'opacity-60')}>
      <div className="flex items-center gap-2 text-xs">
        <span className="font-medium text-fg">{c.authorName ?? 'Deleted user'}</span>
        {c.authorRole !== 'client' && <Badge tone="violet">Team</Badge>}
        {c.kind === 'correction' && <Badge tone="red">Correction</Badge>}
        {c.isInternal && (
          <Badge tone="amber">
            <EyeOff className="size-3" /> Internal
          </Badge>
        )}
        <span className="text-fg-subtle">{timeAgo(c.createdAt)}</span>
        <span className="flex-1" />
        {c.authorId === user?.id && (
          <IconButton
            label="Delete"
            className="size-6"
            onClick={async () => {
              if (!(await ui.confirm({ title: 'Delete comment?', danger: true, confirmLabel: 'Delete' }))) return;
              await del(`/comments/${c.id}`);
              onChanged();
            }}
          >
            <Trash2 className="size-3" />
          </IconButton>
        )}
      </div>
      {showTarget && (c.productId || c.field) && (
        <button className="mt-1 text-xs text-accent hover:underline text-left" onClick={() => onJump?.(c)}>
          {c.productSku || c.productName || 'Product'}
          {c.variationSku ? ` / ${c.variationSku}` : ''}
          {c.field ? ` · ${fieldLabel(c.field, cfs)}` : ''}
        </button>
      )}
      <div className="mt-1 whitespace-pre-wrap break-words">{c.body}</div>
      {replies.map((r) => (
        <div key={r.id} className="mt-2 pl-3 border-l-2 border-line">
          <div className="text-xs">
            <span className="font-medium">{r.authorName}</span> <span className="text-fg-subtle">{timeAgo(r.createdAt)}</span>
          </div>
          <div className="whitespace-pre-wrap break-words">{r.body}</div>
        </div>
      ))}
      <div className="flex items-center gap-2 mt-2">
        <button className="text-xs text-fg-muted hover:text-fg flex items-center gap-1" onClick={() => setReplying(!replying)}>
          <CornerDownRight className="size-3" /> Reply
        </button>
        <button className={cx('text-xs flex items-center gap-1', resolved ? 'text-ok' : 'text-fg-muted hover:text-fg')} onClick={toggle}>
          <CheckCircle2 className="size-3" /> {resolved ? `Resolved${c.resolvedByName ? ` by ${c.resolvedByName}` : ''}` : 'Mark resolved'}
        </button>
      </div>
      {replying && (
        <div className="mt-2 space-y-1.5">
          <Textarea rows={2} autoFocus value={reply} onChange={(e) => setReply(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && (e.ctrlKey || e.metaKey) && send()} />
          <Button size="xs" variant="primary" onClick={send}>Reply</Button>
        </div>
      )}
    </div>
  );
}

export function NewCommentBox({ productId, variationId, field, onPosted, compact }: { productId?: string | null; variationId?: string | null; field?: string | null; onPosted: () => void; compact?: boolean }) {
  const store = useStore();
  const ui = useUi();
  const staff = store.project.permissions.isStaff;
  const [body, setBody] = useState('');
  const [kind, setKind] = useState<'comment' | 'correction' | 'note'>('comment');
  const [busy, setBusy] = useState(false);
  const send = async () => {
    if (!body.trim()) return;
    setBusy(true);
    try {
      await post(`/projects/${store.projectId}/comments`, { body, productId: productId ?? null, variationId: variationId ?? null, field: field ?? null, kind, isInternal: kind === 'note' });
      setBody('');
      onPosted();
      store.pollNow();
    } catch (e) {
      ui.toast('error', errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="space-y-2">
      <Textarea rows={compact ? 2 : 3} value={body} onChange={(e) => setBody(e.target.value)} placeholder={field ? 'Comment on this cell…' : productId ? 'Comment on this product…' : 'Write a general project comment…'} onKeyDown={(e) => e.key === 'Enter' && (e.ctrlKey || e.metaKey) && send()} />
      <div className="flex items-center gap-2">
        {staff && (
          <Select value={kind} onChange={(e) => setKind(e.target.value as any)} className="h-7 text-xs">
            <option value="comment">Comment (client sees it)</option>
            <option value="correction">Correction request</option>
            <option value="note">Internal note (team only)</option>
          </Select>
        )}
        <span className="flex-1" />
        <Button size="sm" variant="primary" loading={busy} onClick={send} disabled={!body.trim()}>
          Post
        </Button>
      </div>
    </div>
  );
}

/** Side panel attached to the spreadsheet: comments for the selected product / cell. */
export function CommentsPanel({ target, onClose }: { target: { productId: string | null; variationId: string | null; field: string | null } | null; onClose: () => void }) {
  const store = useStore();
  const [cellOnly, setCellOnly] = useState(true);
  const qs = target ? (target.variationId ? `?variationId=${target.variationId}` : target.productId ? `?productId=${target.productId}` : '') : '';
  const { comments, reload } = useComments(qs || '?kind=__none');
  const p = target?.productId ? store.products.get(target.productId) : undefined;
  const v = target?.variationId ? store.variations.get(target.variationId) : undefined;
  const cfs = [...store.customFields.values()];
  const roots = (comments ?? []).filter((c) => !c.parentId && (!cellOnly || !target?.field || c.field === target.field));
  return (
    <aside className="w-[340px] shrink-0 border-l border-line flex flex-col bg-bg h-full">
      <div className="flex items-center gap-2 px-3 h-10 border-b border-line shrink-0">
        <MessageSquare className="size-4 text-fg-subtle" />
        <div className="flex-1 min-w-0 text-[13px] font-medium truncate">
          {v ? `Variation ${v.sku || ''}` : p ? p.sku || p.name || 'Product' : 'Comments'}
          {target?.field && <span className="text-fg-subtle font-normal"> · {fieldLabel(target.field.replace(/^attr:.*/, 'attributes'), cfs)}</span>}
        </div>
        <IconButton label="Close comments" onClick={onClose}>
          <X className="size-4" />
        </IconButton>
      </div>
      {!target?.productId && !target?.variationId ? (
        <div className="p-4 text-fg-subtle text-[13px]">Select a cell to see and add comments for that product or field.</div>
      ) : (
        <>
          {target.field && (
            <div className="px-3 pt-2">
              <Checkbox checked={cellOnly} onChange={setCellOnly} label={<span className="text-xs">Only this field</span>} />
            </div>
          )}
          <div className="flex-1 overflow-y-auto p-3 space-y-2">
            {!comments ? (
              <Spinner />
            ) : roots.length ? (
              roots.map((c) => <CommentThread key={c.id} c={c} replies={comments.filter((r) => r.parentId === c.id)} onChanged={reload} />)
            ) : (
              <div className="text-fg-subtle text-[13px]">No comments yet.</div>
            )}
          </div>
          <div className="p-3 border-t border-line">
            <NewCommentBox productId={target.productId} variationId={target.variationId} field={cellOnly ? target.field : null} onPosted={reload} compact />
          </div>
        </>
      )}
    </aside>
  );
}
