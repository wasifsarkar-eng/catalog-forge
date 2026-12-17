import { lazy, Suspense, useEffect, useMemo, useState } from 'react';
import { Link, NavLink, Navigate, Route, Routes, useParams } from 'react-router-dom';
import { AlertTriangle, ArrowLeft, Check, CloudOff, Loader2, Lock, Redo2, RotateCcw, Undo2 } from 'lucide-react';
import { ProjectStore } from '../../store/projectStore';
import { StoreContext, useStore } from '../../store/useStore';
import { useAuth } from '../../lib/auth';
import { post, errorMessage } from '../../lib/api';
import { Button, IconButton, Spinner, StatusBadge, cx, useUi } from '../../components/ui';
import { availableTransitions } from '@shared/workflow';
import { timeAgo } from '../../lib/format';
import ProductsView from './ProductsView';

const VariationsView = lazy(() => import('./VariationsView'));
const ImagesView = lazy(() => import('./ImagesView'));
const AttributesView = lazy(() => import('./AttributesView'));
const CategoriesView = lazy(() => import('./CategoriesView'));
const OrganizeView = lazy(() => import('./OrganizeView'));
const CompletionView = lazy(() => import('./CompletionView'));
const ReviewView = lazy(() => import('./ReviewView'));
const ExportView = lazy(() => import('./ExportView'));
const HistoryView = lazy(() => import('./HistoryView'));
const SettingsView = lazy(() => import('./SettingsView'));

export default function Workspace() {
  const { projectId } = useParams();
  const { user } = useAuth();
  const store = useMemo(() => new ProjectStore(projectId!, user!.id), [projectId, user]);
  useEffect(() => {
    store.load();
    return () => store.dispose();
  }, [store]);
  useEffect(() => {
    const h = (e: BeforeUnloadEvent) => {
      if (store.pendingCount > 0) {
        store.flushNow(true);
        e.preventDefault();
        e.returnValue = '';
      }
    };
    window.addEventListener('beforeunload', h);
    return () => window.removeEventListener('beforeunload', h);
  }, [store]);
  return (
    <StoreContext.Provider value={store}>
      <WorkspaceInner />
    </StoreContext.Provider>
  );
}

function SaveIndicator() {
  const store = useStore();
  const s = store.saveState;
  const pending = store.pendingCount;
  const [, tick] = useState(0);
  useEffect(() => {
    const t = setInterval(() => tick((x) => x + 1), 30_000);
    return () => clearInterval(t);
  }, []);
  if (s === 'saving' || s === 'pending')
    return (
      <span className="flex items-center gap-1.5 text-xs text-fg-muted" aria-live="polite">
        <Loader2 className="size-3.5 animate-spin" /> {s === 'saving' ? 'Saving…' : 'Unsaved changes'}
      </span>
    );
  if (s === 'offline')
    return (
      <span className="flex items-center gap-1.5 text-xs text-warn" title={store.lastError ?? ''}>
        <CloudOff className="size-3.5" /> Offline · {pending} change{pending === 1 ? '' : 's'} kept
        <button className="underline" onClick={() => store.retryNow()}>Retry</button>
      </span>
    );
  if (s === 'error')
    return (
      <span className="flex items-center gap-1.5 text-xs text-danger" title={store.lastError ?? ''}>
        <AlertTriangle className="size-3.5" /> {pending ? `Not saved (${pending})` : 'Some changes were rejected'}
        {pending > 0 && <button className="underline" onClick={() => store.retryNow()}>Retry</button>}
      </span>
    );
  return (
    <span className="flex items-center gap-1.5 text-xs text-fg-subtle" aria-live="polite">
      <Check className="size-3.5 text-ok" /> Saved{store.lastSavedAt ? ` ${timeAgo(new Date(store.lastSavedAt).toISOString())}` : ''}
    </span>
  );
}

function WorkflowActions() {
  const store = useStore();
  const ui = useUi();
  const p = store.project;
  const { user } = useAuth();
  const isMember = !!user?.memberships.some((m) => m.orgId === p.orgId && m.role !== 'viewer');
  const transitions = availableTransitions(p.status, p.permissions.isStaff, isMember || p.permissions.isStaff);
  const [busy, setBusy] = useState<string | null>(null);
  const run = async (action: string, requiresNote?: boolean, label?: string) => {
    let note = '';
    if (action === 'submit') {
      const { completion } = store.validation();
      const s = completion.summary;
      const ok = await ui.confirm({
        title: 'Submit catalog for review?',
        message: (
          <div className="space-y-2">
            <p>
              {s.totalProducts.toLocaleString()} products · {s.score}% complete
              {s.errorCount > 0 && <span className="text-danger"> · {s.errorCount.toLocaleString()} validation errors</span>}
            </p>
            {s.errorCount > 0 && <p>You can submit now, but our team will likely ask you to fix the errors first.</p>}
            <p>Editing is locked while the catalog is under review. A version is saved automatically.</p>
          </div>
        ),
        confirmLabel: 'Submit',
      });
      if (!ok) return;
    }
    if (requiresNote || action === 'approve') {
      const n = await ui.prompt({ title: label ?? 'Add a note', label: requiresNote ? 'What needs to change? (visible to the client)' : 'Note for the client (optional)', multiline: true, confirmLabel: label });
      if (n === null) return;
      if (requiresNote && !n.trim()) return ui.toast('warning', 'Please describe what needs to change.');
      note = n;
    }
    setBusy(action);
    try {
      await new Promise<void>((resolve) => {
        if (!store.pendingCount) return resolve();
        store.retryNow();
        const t = setInterval(() => {
          if (!store.pendingCount) (clearInterval(t), resolve());
        }, 200);
        setTimeout(() => (clearInterval(t), resolve()), 8000);
      });
      const r = await post<{ project: any }>(`/projects/${p.id}/workflow`, { action, note });
      store.setProject(r.project);
      ui.toast('success', `Catalog ${r.project.status.replace(/_/g, ' ')}`);
    } catch (e) {
      ui.toast('error', errorMessage(e));
    } finally {
      setBusy(null);
    }
  };
  return (
    <>
      {transitions.map((t) => (
        <Button
          key={t.action}
          size="sm"
          variant={t.action === 'submit' || t.action === 'approve' ? 'primary' : t.action === 'reject' ? 'danger' : 'secondary'}
          loading={busy === t.action}
          onClick={() => run(t.action, t.requiresNote, t.label)}
        >
          {t.action === 'submit' && p.status === 'changes_requested' ? 'Resubmit' : t.label}
        </Button>
      ))}
    </>
  );
}

function ConflictBanner() {
  const store = useStore();
  if (!store.conflicts.length) return null;
  const c = store.conflicts[0];
  return (
    <div className="flex flex-wrap items-center gap-3 px-4 py-2 bg-warn-soft border-b border-warn/30 text-[13px]">
      <AlertTriangle className="size-4 text-warn" />
      <span className="flex-1 min-w-0">
        Someone else changed <strong>{c.field.replace(/^cf:.*/, 'a custom field').replace(/_/g, ' ')}</strong> of <strong>{c.label}</strong> while you were editing. Their value was kept.
        {store.conflicts.length > 1 && ` (${store.conflicts.length - 1} more)`}
      </span>
      <Button size="xs" onClick={() => store.resolveConflict(0, true)}>Use my value</Button>
      <Button size="xs" variant="ghost" onClick={() => store.resolveConflict(0, false)}>Keep theirs</Button>
    </div>
  );
}

function WorkspaceInner() {
  const store = useStore();
  const ui = useUi();
  useEffect(() => {
    store.statusChanged = (_from, to) => ui.toast('info', `Catalog status changed to "${to.replace(/_/g, ' ')}"`);
  }, [store, ui]);
  useEffect(() => {
    if (store.recovered) {
      ui.toast('info', `Recovered ${store.recovered} unsaved change${store.recovered === 1 ? '' : 's'} from your last session — saving now.`);
      store.recovered = 0;
    }
  }, [store.loaded]); // eslint-disable-line react-hooks/exhaustive-deps

  if (store.loadError)
    return (
      <div className="h-full flex flex-col items-center justify-center gap-3">
        <div className="text-danger">{store.loadError}</div>
        <Link to="/" className="text-accent">Back to projects</Link>
      </div>
    );
  if (!store.loaded)
    return (
      <div className="h-full flex items-center justify-center">
        <Spinner className="size-5" />
      </div>
    );
  const p = store.project;
  const { completion } = store.validation();
  const openComments = store.commentIndex.reduce((n, e) => n + e.open, 0);
  const tabs = [
    { to: 'products', label: 'Products', count: store.products.size },
    { to: 'variations', label: 'Variations', count: store.variations.size },
    { to: 'images', label: 'Images', count: store.media.size },
    { to: 'attributes', label: 'Attributes' },
    { to: 'categories', label: 'Categories' },
    { to: 'organize', label: 'Organize' },
    { to: 'completion', label: 'Completion' },
    { to: 'review', label: 'Review', count: openComments || undefined },
    { to: 'export', label: 'Export' },
    { to: 'history', label: 'History' },
    { to: 'settings', label: 'Settings' },
  ];
  return (
    <div className="h-full flex flex-col">
      <header className="flex flex-wrap items-center gap-x-3 gap-y-1.5 px-4 py-2 border-b border-line shrink-0">
        <Link to="/" className="text-fg-subtle hover:text-fg" aria-label="Back to projects">
          <ArrowLeft className="size-4" />
        </Link>
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <h1 className="font-semibold truncate max-w-[40vw]">{p.name}</h1>
            <StatusBadge status={p.status} />
          </div>
          <div className="text-xs text-fg-subtle truncate">
            {p.orgName}
            {p.templateName && ` · ${p.templateName}`}
          </div>
        </div>
        <NavLink to={`/projects/${p.id}/completion`} className="flex items-center gap-2 rounded-md border border-line px-2 h-7 hover:bg-hover" title="Completion">
          <div className="w-16 h-1.5 rounded-full bg-muted overflow-hidden">
            <div className={cx('h-full', completion.summary.score >= 100 ? 'bg-ok' : 'bg-accent')} style={{ width: `${completion.summary.score}%` }} />
          </div>
          <span className="text-xs tabular-nums font-medium">{completion.summary.score}%</span>
          {completion.summary.errorCount > 0 && <span className="text-xs text-danger tabular-nums">{completion.summary.errorCount.toLocaleString()} errors</span>}
        </NavLink>
        <div className="flex-1" />
        <SaveIndicator />
        <div className="flex items-center">
          <IconButton label={store.canUndo ? `Undo ${store.undoLabel()} (Ctrl+Z)` : 'Undo'} disabled={!store.canUndo || !store.canEdit} onClick={() => store.undo()}>
            <Undo2 className="size-4" />
          </IconButton>
          <IconButton label="Redo (Ctrl+Y)" disabled={!store.canRedo || !store.canEdit} onClick={() => store.redo()}>
            <Redo2 className="size-4" />
          </IconButton>
        </div>
        <WorkflowActions />
      </header>
      {p.permissions.editLockedReason && !p.permissions.edit && (
        <div className="flex items-center gap-2 px-4 py-1.5 bg-subtle border-b border-line text-xs text-fg-muted">
          <Lock className="size-3.5" /> {p.permissions.editLockedReason}. You can still review data, comments and history.
        </div>
      )}
      {store.saveState === 'error' && store.lastError && (
        <div className="flex items-center gap-3 px-4 py-1.5 bg-danger-soft border-b border-danger/20 text-xs">
          <AlertTriangle className="size-3.5 text-danger" />
          <span className="flex-1">{store.lastError}</span>
          {store.pendingCount > 0 && (
            <Button
              size="xs"
              variant="ghost"
              icon={<RotateCcw className="size-3" />}
              onClick={async () => {
                if (await ui.confirm({ title: 'Discard unsaved changes?', message: `${store.pendingCount} change(s) could not be saved and will be discarded. The latest server data will be loaded.`, danger: true, confirmLabel: 'Discard' })) store.discardPending();
              }}
            >
              Discard unsaved
            </Button>
          )}
        </div>
      )}
      <ConflictBanner />
      <nav className="flex items-center gap-0.5 px-3 border-b border-line overflow-x-auto shrink-0 scrollbar-thin" aria-label="Project views">
        {tabs.map((t) => (
          <NavLink
            key={t.to}
            to={`/projects/${p.id}/${t.to}`}
            className={({ isActive }) => cx('h-9 px-2.5 -mb-px border-b-2 text-[13px] whitespace-nowrap flex items-center gap-1.5', isActive ? 'border-accent text-fg font-medium' : 'border-transparent text-fg-muted hover:text-fg')}
          >
            {t.label}
            {t.count !== undefined && <span className="text-[11px] text-fg-subtle tabular-nums">{t.count.toLocaleString()}</span>}
          </NavLink>
        ))}
      </nav>
      <div className="flex-1 min-h-0">
        <Suspense
          fallback={
            <div className="h-full flex items-center justify-center">
              <Spinner />
            </div>
          }
        >
          <Routes>
            <Route index element={<Navigate to={`/projects/${p.id}/products`} replace />} />
            <Route path="products" element={<ProductsView />} />
            <Route path="variations" element={<VariationsView />} />
            <Route path="images" element={<ImagesView />} />
            <Route path="attributes" element={<AttributesView />} />
            <Route path="categories" element={<CategoriesView />} />
            <Route path="organize" element={<OrganizeView />} />
            <Route path="completion" element={<CompletionView />} />
            <Route path="review" element={<ReviewView />} />
            <Route path="export" element={<ExportView />} />
            <Route path="history" element={<HistoryView />} />
            <Route path="settings" element={<SettingsView />} />
            <Route path="*" element={<Navigate to={`/projects/${p.id}/products`} replace />} />
          </Routes>
        </Suspense>
      </div>
    </div>
  );
}
