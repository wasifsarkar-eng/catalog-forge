import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, CheckSquare, Copy, ImageIcon, Link2, Search, Trash2, Upload, Wand2, X } from 'lucide-react';
import { useStore } from '../../store/useStore';
import { post, upload, errorMessage } from '../../lib/api';
import { Badge, Button, Checkbox, Input, Modal, Progress, Select, Spinner, Stat, Textarea, cx, useUi } from '../../components/ui';
import { bytes } from '../../lib/format';
import { DEFAULT_IMAGE_MATCHING, type MatchProposal, type MatchUnmatched } from '@shared/matching';
import type { MediaAsset } from '../../store/types';
import { useSaveSettings } from './useProjectSettings';

type Filter = 'all' | 'assigned' | 'unassigned' | 'duplicates' | 'failed' | 'processing';

export default function ImagesView() {
  const store = useStore();
  const ui = useUi();
  const canEdit = store.canEdit;
  const vs = store.getView('images', { filter: 'all' as Filter, search: '' });
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [uploading, setUploading] = useState<{ done: number; total: number; pct: number; label: string } | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const [matchOpen, setMatchOpen] = useState(false);
  const [assignOpen, setAssignOpen] = useState(false);
  const [preview, setPreview] = useState<MediaAsset | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const usage = store.mediaUsage();

  const all = useMemo(() => [...store.media.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt) || a.filename.localeCompare(b.filename)), [store.dataVersion]); // eslint-disable-line react-hooks/exhaustive-deps
  const stats = useMemo(() => {
    let assigned = 0, unassigned = 0, duplicates = 0, failed = 0, processing = 0, size = 0;
    for (const m of all) {
      size += m.size;
      if (m.status === 'failed') failed++;
      else if (usage.has(m.id)) assigned++;
      else unassigned++;
      if (m.duplicateOf) duplicates++;
      if (m.status === 'pending' || m.status === 'processing') processing++;
    }
    const missing = [...store.products.values()].filter((p) => !p.featured_image).length;
    return { total: all.length, assigned, unassigned, duplicates, failed, processing, size, missing };
  }, [all, usage, store.products]);

  const list = useMemo(() => {
    let l = all;
    const f = vs.filter as Filter;
    if (f === 'assigned') l = l.filter((m) => usage.has(m.id));
    else if (f === 'unassigned') l = l.filter((m) => !usage.has(m.id) && m.status !== 'failed');
    else if (f === 'duplicates') l = l.filter((m) => m.duplicateOf);
    else if (f === 'failed') l = l.filter((m) => m.status === 'failed');
    else if (f === 'processing') l = l.filter((m) => m.status === 'pending' || m.status === 'processing');
    if (vs.search) {
      const q = vs.search.toLowerCase();
      l = l.filter((m) => m.filename.toLowerCase().includes(q) || (usage.get(m.id) ?? []).some((u) => store.products.get(u.productId)?.sku.toLowerCase().includes(q)));
    }
    return l;
  }, [all, vs.filter, vs.search, usage, store.products]);

  // Keep polling while images are processing
  useEffect(() => {
    if (!stats.processing) return;
    const t = setInterval(() => store.pollNow(), 2000);
    return () => clearInterval(t);
  }, [stats.processing, store]);

  const doUpload = async (files: File[]) => {
    if (!files.length) return;
    const zips = files.filter((f) => /\.zip$/i.test(f.name));
    const images = files.filter((f) => !/\.zip$/i.test(f.name));
    const batches: File[][] = [];
    let cur: File[] = [];
    let curSize = 0;
    for (const f of images) {
      if (cur.length >= 25 || curSize + f.size > 80 * 1024 * 1024) {
        batches.push(cur);
        cur = [];
        curSize = 0;
      }
      cur.push(f);
      curSize += f.size;
    }
    if (cur.length) batches.push(cur);
    for (const z of zips) batches.push([z]);
    const totalBytes = files.reduce((n, f) => n + f.size, 0);
    let sent = 0;
    let failed = 0;
    let dups = 0;
    let zipCount = 0;
    setUploading({ done: 0, total: files.length, pct: 0, label: 'Uploading' });
    let done = 0;
    for (const b of batches) {
      const fd = new FormData();
      for (const f of b) fd.append('files', f, f.name);
      const base = sent;
      try {
        const r = await upload<{ media: MediaAsset[]; zipJobs: number[] }>(`/projects/${store.projectId}/media`, fd, (l) => setUploading({ done, total: files.length, pct: ((base + l) / totalBytes) * 100, label: b.length === 1 && /\.zip$/i.test(b[0].name) ? `Uploading ${b[0].name}` : 'Uploading' })).promise;
        store.addMedia(r.media);
        failed += r.media.filter((m) => m.status === 'failed').length;
        dups += r.media.filter((m) => m.duplicateOf).length;
        zipCount += r.zipJobs.length;
      } catch (e) {
        failed += b.length;
        ui.toast('error', `Upload failed: ${errorMessage(e)}`);
      }
      sent += b.reduce((n, f) => n + f.size, 0);
      done += b.length;
      setUploading({ done, total: files.length, pct: (sent / totalBytes) * 100, label: 'Uploading' });
    }
    setUploading(null);
    ui.toast(
      failed ? 'warning' : 'success',
      `${images.length - failed} image${images.length - failed === 1 ? '' : 's'} uploaded${zipCount ? `, ${zipCount} ZIP archive${zipCount === 1 ? '' : 's'} extracting in the background` : ''}${dups ? ` · ${dups} duplicate${dups === 1 ? '' : 's'} detected` : ''}${failed ? ` · ${failed} failed` : ''}.`,
      { label: 'Auto-match', onClick: () => setMatchOpen(true) },
    );
    setTimeout(() => store.pollNow(), 1500);
  };

  const toggle = (id: string) => {
    const s = new Set(selected);
    s.has(id) ? s.delete(id) : s.add(id);
    setSelected(s);
  };

  const deleteSelected = async (ids: string[]) => {
    if (!ids.length) return;
    const inUse = ids.filter((id) => usage.has(id)).length;
    if (!(await ui.confirm({ title: `Delete ${ids.length} image${ids.length === 1 ? '' : 's'}?`, message: inUse ? `${inUse} of them are assigned to products and will be removed from those products (recorded in history).` : 'They will be removed from the library.', danger: true, confirmLabel: 'Delete' }))) return;
    try {
      await store.deleteMedia(ids);
      setSelected(new Set());
    } catch (e) {
      ui.toast('error', errorMessage(e));
    }
  };

  return (
    <div
      className="h-full flex flex-col"
      onDragOver={(e) => {
        if (!canEdit || !e.dataTransfer.types.includes('Files')) return;
        e.preventDefault();
        setDragOver(true);
      }}
      onDragLeave={(e) => e.currentTarget === e.target && setDragOver(false)}
      onDrop={(e) => {
        if (!canEdit || !e.dataTransfer.files.length) return;
        e.preventDefault();
        setDragOver(false);
        doUpload([...e.dataTransfer.files]);
      }}
    >
      <div className="px-4 pt-3 pb-2 border-b border-line shrink-0 space-y-3">
        <div className="grid grid-cols-3 md:grid-cols-7 gap-2">
          <Stat label="Total images" value={stats.total.toLocaleString()} hint={bytes(stats.size)} onClick={() => store.setView('images', { filter: 'all' })} />
          <Stat label="Assigned" value={stats.assigned.toLocaleString()} tone="ok" onClick={() => store.setView('images', { filter: 'assigned' })} />
          <Stat label="Unassigned" value={stats.unassigned.toLocaleString()} tone={stats.unassigned ? 'warn' : undefined} onClick={() => store.setView('images', { filter: 'unassigned' })} />
          <Stat label="Duplicates" value={stats.duplicates.toLocaleString()} onClick={() => store.setView('images', { filter: 'duplicates' })} />
          <Stat label="Failed uploads" value={stats.failed.toLocaleString()} tone={stats.failed ? 'danger' : undefined} onClick={() => store.setView('images', { filter: 'failed' })} />
          <Stat label="Processing" value={stats.processing.toLocaleString()} onClick={() => store.setView('images', { filter: 'processing' })} />
          <Stat label="Products without image" value={stats.missing.toLocaleString()} tone={stats.missing ? 'danger' : 'ok'} />
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative">
            <Search className="size-3.5 absolute left-2 top-2 text-fg-subtle" />
            <Input value={vs.search} onChange={(e) => store.setView('images', { search: e.target.value })} placeholder="Filename or SKU" className="h-7 pl-7 w-52" />
          </div>
          <Select value={vs.filter} onChange={(e) => store.setView('images', { filter: e.target.value })} className="h-7">
            <option value="all">All images</option>
            <option value="assigned">Assigned</option>
            <option value="unassigned">Unassigned</option>
            <option value="duplicates">Duplicates</option>
            <option value="failed">Failed uploads</option>
            <option value="processing">Processing</option>
          </Select>
          <span className="text-xs text-fg-subtle">{list.length.toLocaleString()} shown</span>
          {selected.size > 0 && (
            <>
              <span className="text-xs font-medium">{selected.size} selected</span>
              <Button size="sm" variant="ghost" icon={<X className="size-3.5" />} onClick={() => setSelected(new Set())}>Clear</Button>
              {canEdit && <Button size="sm" icon={<Link2 className="size-3.5" />} onClick={() => setAssignOpen(true)}>Assign to product</Button>}
              {canEdit && <Button size="sm" icon={<Trash2 className="size-3.5" />} onClick={() => deleteSelected([...selected])}>Delete</Button>}
            </>
          )}
          {selected.size === 0 && list.length > 0 && (
            <Button size="sm" variant="ghost" icon={<CheckSquare className="size-3.5" />} onClick={() => setSelected(new Set(list.slice(0, 5000).map((m) => m.id)))}>Select shown</Button>
          )}
          <div className="flex-1" />
          {canEdit && stats.duplicates > 0 && (
            <Button size="sm" icon={<Copy className="size-3.5" />} onClick={() => deleteSelected(all.filter((m) => m.duplicateOf && !usage.has(m.id)).map((m) => m.id))}>
              Delete unused duplicates
            </Button>
          )}
          {canEdit && (
            <>
              <Button size="sm" icon={<Wand2 className="size-3.5" />} onClick={() => setMatchOpen(true)} disabled={!stats.unassigned}>Auto-match by SKU</Button>
              <Button size="sm" variant="primary" icon={<Upload className="size-3.5" />} onClick={() => fileRef.current?.click()}>Upload</Button>
              <input ref={fileRef} type="file" multiple accept=".jpg,.jpeg,.png,.webp,.zip,image/jpeg,image/png,image/webp,application/zip" className="hidden" onChange={(e) => (doUpload([...(e.target.files ?? [])]), (e.target.value = ''))} />
            </>
          )}
        </div>
        {uploading && (
          <div className="flex items-center gap-3 text-xs">
            <Spinner />
            <span>{uploading.label} {uploading.done}/{uploading.total} files</span>
            <Progress value={uploading.pct} className="max-w-sm" tone="accent" />
          </div>
        )}
      </div>
      <div className="flex-1 min-h-0 relative">
        {dragOver && (
          <div className="absolute inset-2 z-10 rounded-lg border-2 border-dashed border-accent bg-accent-soft/80 flex items-center justify-center text-accent font-medium pointer-events-none">
            Drop JPG, PNG, WebP files or ZIP archives to upload
          </div>
        )}
        {list.length === 0 ? (
          <div className="h-full flex items-center justify-center p-6">
            <div className="text-center max-w-md">
              <ImageIcon className="size-8 mx-auto text-fg-subtle" />
              <div className="font-medium mt-2">{all.length ? 'No images match' : 'Upload product images'}</div>
              {!all.length && (
                <p className="text-[13px] text-fg-muted mt-1">
                  Drag & drop images or ZIP archives anywhere on this page. Name files after SKUs (e.g. <code>SHIRT-001-1.jpg</code>, <code>SHIRT-001-2.jpg</code>) and they will be matched automatically — the first becomes the featured image.
                </p>
              )}
              {canEdit && !all.length && <Button className="mt-4" variant="primary" icon={<Upload className="size-3.5" />} onClick={() => fileRef.current?.click()}>Choose files</Button>}
            </div>
          </div>
        ) : (
          <MediaGrid items={list} selected={selected} onToggle={toggle} onOpen={setPreview} usageLabel={(m) => usageLabel(store, usage.get(m.id))} />
        )}
      </div>
      {matchOpen && <MatchDialog onClose={() => setMatchOpen(false)} />}
      {assignOpen && <AssignDialog mediaIds={[...selected]} onClose={() => (setAssignOpen(false), setSelected(new Set()))} />}
      {preview && <PreviewDialog media={preview} onClose={() => setPreview(null)} />}
    </div>
  );
}

function usageLabel(store: ReturnType<typeof useStore>, uses: { productId: string; variationId?: string; role: string }[] | undefined) {
  if (!uses?.length) return null;
  const u = uses[0];
  const p = store.products.get(u.productId);
  const v = u.variationId ? store.variations.get(u.variationId) : undefined;
  return `${v?.sku || p?.sku || p?.name || 'product'} · ${u.role}${uses.length > 1 ? ` +${uses.length - 1}` : ''}`;
}

function MediaGrid({ items, selected, onToggle, onOpen, usageLabel }: { items: MediaAsset[]; selected: Set<string>; onToggle: (id: string) => void; onOpen: (m: MediaAsset) => void; usageLabel: (m: MediaAsset) => string | null }) {
  const ref = useRef<HTMLDivElement>(null);
  const [w, setW] = useState(800);
  const [h, setH] = useState(600);
  const [top, setTop] = useState(0);
  useLayoutEffect(() => {
    const el = ref.current!;
    const ro = new ResizeObserver(() => (setW(el.clientWidth), setH(el.clientHeight)));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const CARD_W = 164;
  const CARD_H = 200;
  const cols = Math.max(1, Math.floor((w - 24) / CARD_W));
  const rows = Math.ceil(items.length / cols);
  const r0 = Math.max(0, Math.floor(top / CARD_H) - 2);
  const r1 = Math.min(rows - 1, Math.ceil((top + h) / CARD_H) + 2);
  const cells = [];
  for (let r = r0; r <= r1; r++)
    for (let c = 0; c < cols; c++) {
      const m = items[r * cols + c];
      if (!m) break;
      const label = usageLabel(m);
      cells.push(
        <div key={m.id} className="absolute p-1.5" style={{ top: r * CARD_H + 12, left: c * CARD_W + 12, width: CARD_W, height: CARD_H }}>
          <div className={cx('h-full rounded-md border bg-bg flex flex-col overflow-hidden group', selected.has(m.id) ? 'border-accent ring-2 ring-accent/30' : 'border-line hover:border-line-strong')}>
            <button className="relative flex-1 min-h-0 bg-muted" onClick={() => onOpen(m)}>
              {m.thumbUrl ? (
                <img src={m.thumbUrl} alt={m.filename} loading="lazy" className="w-full h-full object-contain" />
              ) : m.status === 'failed' ? (
                <div className="h-full flex flex-col items-center justify-center text-danger gap-1 p-2 text-[11px] text-center">
                  <AlertTriangle className="size-5" />
                  {m.error}
                </div>
              ) : (
                <div className="h-full flex items-center justify-center"><Spinner /></div>
              )}
            </button>
            <div className="px-2 py-1.5 border-t border-line">
              <div className="flex items-center gap-1">
                <input type="checkbox" checked={selected.has(m.id)} onChange={() => onToggle(m.id)} className="accent-[var(--accent)] size-3.5 shrink-0" aria-label={`Select ${m.filename}`} />
                <span className="text-[11px] truncate font-medium" title={m.filename}>{m.filename}</span>
              </div>
              <div className="flex items-center gap-1 mt-0.5 min-h-5">
                {label ? <Badge tone="green" className="truncate max-w-full">{label}</Badge> : m.status !== 'failed' ? <Badge tone="amber">Unassigned</Badge> : <Badge tone="red">Failed</Badge>}
                {m.duplicateOf && <Badge>Dup</Badge>}
              </div>
            </div>
          </div>
        </div>,
      );
    }
  return (
    <div ref={ref} className="h-full overflow-y-auto scrollbar-thin" onScroll={(e) => setTop(e.currentTarget.scrollTop)}>
      <div className="relative" style={{ height: rows * CARD_H + 24 }}>{cells}</div>
    </div>
  );
}

function PreviewDialog({ media, onClose }: { media: MediaAsset; onClose: () => void }) {
  const store = useStore();
  const uses = store.mediaUsage().get(media.id) ?? [];
  const m = store.media.get(media.id) ?? media;
  return (
    <Modal open onClose={onClose} title={m.filename} width={900}>
      <div className="grid grid-cols-1 md:grid-cols-[1fr_260px] gap-4">
        <div className="bg-muted rounded-md flex items-center justify-center min-h-64">
          {m.previewUrl ? <img src={m.previewUrl} alt={m.filename} className="max-h-[60vh] object-contain" /> : <span className="text-fg-subtle text-[13px] p-6">{m.status === 'failed' ? m.error : 'Processing…'}</span>}
        </div>
        <div className="text-[13px] space-y-2">
          <div><span className="text-fg-muted">Size:</span> {bytes(m.size)}{m.width ? ` · ${m.width}×${m.height}px` : ''}</div>
          <div><span className="text-fg-muted">Type:</span> {m.mime || '—'}</div>
          {m.originalPath && m.originalPath !== m.filename && <div className="break-all"><span className="text-fg-muted">From:</span> {m.originalPath}</div>}
          {m.duplicateOf && <div className="text-warn">Same content as {store.media.get(m.duplicateOf)?.filename ?? 'another image'}</div>}
          {m.publicUrl && (
            <div>
              <a href={m.externalUrl ?? `/api/media/${m.id}/original`} target="_blank" rel="noreferrer" className="text-accent hover:underline">Open original</a>
            </div>
          )}
          <div className="pt-2 border-t border-line">
            <div className="text-xs font-medium text-fg-muted mb-1">Used by</div>
            {uses.length ? (
              uses.map((u, i) => {
                const p = store.products.get(u.productId);
                const v = u.variationId ? store.variations.get(u.variationId) : undefined;
                return (
                  <div key={i} className="flex items-center justify-between gap-2 py-0.5">
                    <span className="truncate">{v?.sku || p?.sku || p?.name} <span className="text-fg-subtle">({u.role})</span></span>
                    {store.canEdit && (
                      <button
                        className="text-xs text-danger"
                        onClick={() => {
                          if (u.role === 'variation' && v) store.editVariations([{ id: v.id, field: 'image', value: null }], 'Unassign image');
                          else if (p) store.editProducts([u.role === 'featured' ? { id: p.id, field: 'featured_image', value: null } : { id: p.id, field: 'gallery_images', value: p.gallery_images.filter((g) => g !== m.id) }], 'Unassign image');
                        }}
                      >
                        Remove
                      </button>
                    )}
                  </div>
                );
              })
            ) : (
              <div className="text-fg-subtle">Not assigned</div>
            )}
          </div>
        </div>
      </div>
    </Modal>
  );
}

function AssignDialog({ mediaIds, onClose }: { mediaIds: string[]; onClose: () => void }) {
  const store = useStore();
  const [q, setQ] = useState('');
  const [productId, setProductId] = useState('');
  const [role, setRole] = useState<'auto' | 'gallery'>('auto');
  const matches = useMemo(() => {
    const t = q.toLowerCase();
    return store.sheetOrder().map((id) => store.products.get(id)!).filter((p) => !t || p.sku.toLowerCase().includes(t) || p.name.toLowerCase().includes(t)).slice(0, 50);
  }, [q, store.dataVersion]); // eslint-disable-line react-hooks/exhaustive-deps
  const apply = () => {
    const p = store.products.get(productId);
    if (!p) return;
    const ids = mediaIds.filter((m) => m !== p.featured_image);
    let featured = p.featured_image;
    let gallery = [...p.gallery_images];
    for (const m of ids) {
      if (role === 'auto' && !featured) featured = m;
      else if (!gallery.includes(m)) gallery.push(m);
    }
    store.editProducts([{ id: p.id, field: 'featured_image', value: featured }, { id: p.id, field: 'gallery_images', value: gallery }], 'Assign images');
    onClose();
  };
  return (
    <Modal open onClose={onClose} title={`Assign ${mediaIds.length} image${mediaIds.length === 1 ? '' : 's'} to a product`} footer={<><Button variant="ghost" onClick={onClose}>Cancel</Button><Button variant="primary" disabled={!productId} onClick={apply}>Assign</Button></>}>
      <div className="space-y-3">
        <Input autoFocus placeholder="Search SKU or name" value={q} onChange={(e) => setQ(e.target.value)} />
        <div className="max-h-64 overflow-y-auto border border-line rounded-md divide-y divide-line">
          {matches.map((p) => (
            <button key={p.id} onClick={() => setProductId(p.id)} className={cx('w-full text-left px-3 py-1.5 text-[13px] flex justify-between', productId === p.id ? 'bg-accent-soft' : 'hover:bg-hover')}>
              <span className="truncate">{p.name || 'Untitled'}</span>
              <span className="text-fg-subtle">{p.sku}</span>
            </button>
          ))}
        </div>
        <Select value={role} onChange={(e) => setRole(e.target.value as any)} className="w-full">
          <option value="auto">First image becomes featured (if none), the rest go to the gallery</option>
          <option value="gallery">Add all to the gallery</option>
        </Select>
      </div>
    </Modal>
  );
}

function MatchDialog({ onClose }: { onClose: () => void }) {
  const store = useStore();
  const ui = useUi();
  const saveSettings = useSaveSettings();
  const cfg = { ...DEFAULT_IMAGE_MATCHING, ...(store.project.settings.imageMatching ?? {}) };
  const [patterns, setPatterns] = useState(cfg.patterns.join('\n'));
  const [opts, setOpts] = useState({ matchBarcode: cfg.matchBarcode, matchVariations: cfg.matchVariations, matchFolders: cfg.matchFolders, firstAsFeatured: cfg.firstAsFeatured, caseSensitive: cfg.caseSensitive });
  const [result, setResult] = useState<{ proposals: MatchProposal[]; unmatched: MatchUnmatched[]; considered: number } | null>(null);
  const [chosen, setChosen] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const run = async () => {
    setBusy(true);
    try {
      const r = await post<any>(`/projects/${store.projectId}/media/match`, { onlyUnassigned: true, config: { ...opts, patterns: patterns.split('\n').map((s) => s.trim()).filter(Boolean) } });
      setResult(r);
      setChosen(new Set(r.proposals.map((p: MatchProposal) => p.mediaId)));
    } catch (e) {
      ui.toast('error', errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  useEffect(() => {
    run();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const apply = () => {
    if (!result) return;
    const byProduct = new Map<string, MatchProposal[]>();
    const varEdits: { id: string; field: string; value: unknown }[] = [];
    for (const p of result.proposals) {
      if (!chosen.has(p.mediaId)) continue;
      if (p.role === 'variation' && p.variationId) varEdits.push({ id: p.variationId, field: 'image', value: p.mediaId });
      else byProduct.set(p.productId, [...(byProduct.get(p.productId) ?? []), p]);
    }
    const edits: { id: string; field: string; value: unknown }[] = [];
    for (const [pid, props] of byProduct) {
      const prod = store.products.get(pid);
      if (!prod) continue;
      const feat = props.find((x) => x.role === 'featured');
      const gallery = [...prod.gallery_images, ...props.filter((x) => x.role === 'gallery').sort((a, b) => a.position - b.position).map((x) => x.mediaId)];
      if (feat) edits.push({ id: pid, field: 'featured_image', value: feat.mediaId });
      edits.push({ id: pid, field: 'gallery_images', value: [...new Set(gallery)] });
    }
    store.editProducts(edits, 'Auto-match images');
    if (varEdits.length) store.editVariations(varEdits, 'Auto-match variation images');
    saveSettings({ imageMatching: { ...opts, patterns: patterns.split('\n').map((s) => s.trim()).filter(Boolean) } });
    ui.toast('success', `Assigned ${chosen.size} image${chosen.size === 1 ? '' : 's'} to ${byProduct.size + new Set(varEdits.map((v) => v.id)).size} products/variations`);
    onClose();
  };
  const ruleLabel: Record<string, string> = { exact_sku: 'Exact SKU', variation_sku: 'Variation SKU', pattern: 'Filename pattern', barcode: 'Barcode', folder: 'Folder name' };
  return (
    <Modal
      open
      onClose={onClose}
      width={980}
      title="Match images to products"
      footer={
        <>
          <span className="text-xs text-fg-subtle mr-auto">{result ? `${result.considered} unassigned images checked · ${result.proposals.length} matched · ${result.unmatched.length} need manual assignment` : ''}</span>
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button variant="primary" onClick={apply} disabled={!chosen.size}>Apply {chosen.size} assignment{chosen.size === 1 ? '' : 's'}</Button>
        </>
      }
    >
      <div className="grid grid-cols-1 lg:grid-cols-[260px_1fr] gap-4">
        <div className="space-y-3 text-[13px]">
          <div>
            <div className="text-xs font-medium text-fg-muted mb-1">Naming conventions (one per line)</div>
            <Textarea rows={8} value={patterns} onChange={(e) => setPatterns(e.target.value)} className="font-mono text-xs" />
            <p className="text-[11px] text-fg-subtle mt-1">{'{sku}'} product/variation SKU · {'{barcode}'} GTIN · {'{n}'} image number · {'{any}'} any text. Longest SKU wins.</p>
          </div>
          <Checkbox checked={opts.matchVariations} onChange={(v) => setOpts({ ...opts, matchVariations: v })} label="Match variation SKUs" />
          <Checkbox checked={opts.matchBarcode} onChange={(v) => setOpts({ ...opts, matchBarcode: v })} label="Match barcodes" />
          <Checkbox checked={opts.matchFolders} onChange={(v) => setOpts({ ...opts, matchFolders: v })} label="Match ZIP folder names" />
          <Checkbox checked={opts.firstAsFeatured} onChange={(v) => setOpts({ ...opts, firstAsFeatured: v })} label="First image = featured" />
          <Checkbox checked={opts.caseSensitive} onChange={(v) => setOpts({ ...opts, caseSensitive: v })} label="Case sensitive" />
          <Button onClick={run} loading={busy} className="w-full">Re-run matching</Button>
        </div>
        <div className="min-w-0">
          {!result ? (
            <div className="py-12 flex justify-center"><Spinner /></div>
          ) : (
            <>
              <div className="flex items-center gap-2 mb-2">
                <Checkbox checked={chosen.size === result.proposals.length && result.proposals.length > 0} indeterminate={chosen.size > 0 && chosen.size < result.proposals.length} onChange={(v) => setChosen(new Set(v ? result.proposals.map((p) => p.mediaId) : []))} label={<span className="text-xs font-medium">Proposed assignments</span>} />
              </div>
              <div className="border border-line rounded-md max-h-[380px] overflow-y-auto">
                <table className="w-full text-[13px]">
                  <tbody>
                    {result.proposals.map((p) => {
                      const m = store.media.get(p.mediaId);
                      const prod = store.products.get(p.productId);
                      return (
                        <tr key={p.mediaId} className="border-b border-line last:border-0">
                          <td className="px-2 py-1 w-6">
                            <input type="checkbox" className="accent-[var(--accent)]" checked={chosen.has(p.mediaId)} onChange={() => { const s = new Set(chosen); s.has(p.mediaId) ? s.delete(p.mediaId) : s.add(p.mediaId); setChosen(s); }} />
                          </td>
                          <td className="px-1 py-1 w-10">{m?.thumbUrl ? <img src={m.thumbUrl} className="size-8 rounded object-cover" alt="" /> : <div className="size-8 rounded bg-muted" />}</td>
                          <td className="px-2 py-1 truncate max-w-0 w-1/3">{p.filename}</td>
                          <td className="px-2 py-1 truncate max-w-0">→ <strong>{p.sku}</strong> <span className="text-fg-subtle">{prod?.name}</span></td>
                          <td className="px-2 py-1"><Badge tone={p.role === 'featured' ? 'violet' : p.role === 'variation' ? 'blue' : 'gray'}>{p.role}{p.role === 'gallery' ? ` #${p.position + 1}` : ''}</Badge></td>
                          <td className="px-2 py-1 text-xs text-fg-subtle whitespace-nowrap">{ruleLabel[p.rule]}</td>
                        </tr>
                      );
                    })}
                    {!result.proposals.length && <tr><td className="p-6 text-center text-fg-subtle">No automatic matches. Check the naming conventions, or assign manually.</td></tr>}
                  </tbody>
                </table>
              </div>
              {result.unmatched.length > 0 && (
                <details className="mt-3">
                  <summary className="text-xs font-medium text-fg-muted cursor-pointer">{result.unmatched.length} unmatched image{result.unmatched.length === 1 ? '' : 's'} (assign manually from the library)</summary>
                  <div className="mt-2 max-h-40 overflow-y-auto text-xs space-y-0.5">
                    {result.unmatched.slice(0, 500).map((u) => (
                      <div key={u.mediaId} className="flex justify-between gap-2"><span className="truncate">{u.filename}</span><span className="text-fg-subtle shrink-0">{u.reason}</span></div>
                    ))}
                  </div>
                </details>
              )}
            </>
          )}
        </div>
      </div>
    </Modal>
  );
}
