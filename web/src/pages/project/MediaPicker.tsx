import { useMemo, useState } from 'react';
import { GripVertical, ImageIcon, Search, Star, X } from 'lucide-react';
import { useStore } from '../../store/useStore';
import { Badge, Button, Input, Modal, Segmented, cx } from '../../components/ui';

/** Edit a product's featured + gallery images (or a variation image). */
export function ImageEditor({ target, onClose }: { target: { kind: 'product'; id: string } | { kind: 'variation'; id: string }; onClose: () => void }) {
  const store = useStore();
  const product = target.kind === 'product' ? store.products.get(target.id) : store.products.get(store.variations.get(target.id)?.productId ?? '');
  const variation = target.kind === 'variation' ? store.variations.get(target.id) : undefined;
  const [featured, setFeatured] = useState<string | null>(target.kind === 'product' ? (product?.featured_image ?? null) : (variation?.image ?? null));
  const [gallery, setGallery] = useState<string[]>(target.kind === 'product' ? (product?.gallery_images ?? []) : []);
  const [q, setQ] = useState('');
  const [filter, setFilter] = useState<'unassigned' | 'all' | 'suggested'>('suggested');
  const [dragIdx, setDragIdx] = useState<number | null>(null);
  const usage = store.mediaUsage();
  const sku = (variation?.sku || product?.sku || '').toLowerCase();
  const library = useMemo(() => {
    let list = [...store.media.values()].filter((m) => m.status !== 'failed');
    if (filter === 'unassigned') list = list.filter((m) => !usage.has(m.id));
    if (filter === 'suggested' && sku) {
      const s = list.filter((m) => m.filename.toLowerCase().includes(sku) || m.originalPath.toLowerCase().includes(sku));
      list = s.length ? s : list.filter((m) => !usage.has(m.id));
    }
    if (q) list = list.filter((m) => m.filename.toLowerCase().includes(q.toLowerCase()));
    return list.slice(0, 300);
  }, [store.dataVersion, q, filter, sku]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!product) return null;
  const save = () => {
    if (target.kind === 'product')
      store.editProducts(
        [
          { id: product.id, field: 'featured_image', value: featured },
          { id: product.id, field: 'gallery_images', value: gallery.filter((g) => g !== featured) },
        ],
        'Edit images',
      );
    else store.editVariations([{ id: target.id, field: 'image', value: featured }], 'Variation image');
    onClose();
  };
  const add = (id: string) => {
    if (target.kind === 'variation' || !featured) setFeatured(id);
    else if (id !== featured && !gallery.includes(id)) setGallery([...gallery, id]);
  };
  const thumb = (id: string, size = 88) => {
    const m = store.media.get(id);
    return m?.thumbUrl ? <img src={m.thumbUrl} alt={m.filename} className="object-cover rounded bg-muted" style={{ width: size, height: size }} /> : <div className="rounded bg-muted flex items-center justify-center text-fg-subtle" style={{ width: size, height: size }}><ImageIcon className="size-5" /></div>;
  };
  return (
    <Modal
      open
      onClose={onClose}
      width={880}
      title={`Images · ${variation ? variation.sku || 'variation' : product.sku || product.name || 'product'}`}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button variant="primary" onClick={save} disabled={!store.canEdit}>Save images</Button>
        </>
      }
    >
      <div className="grid grid-cols-1 md:grid-cols-[1fr_1.3fr] gap-5">
        <div>
          <div className="text-xs font-medium text-fg-muted mb-2">{target.kind === 'product' ? 'Featured image' : 'Variation image'}</div>
          <div className="flex items-start gap-3">
            {featured ? (
              <div className="relative">
                {thumb(featured, 140)}
                <button className="absolute -top-1.5 -right-1.5 rounded-full bg-bg border border-line p-0.5" onClick={() => setFeatured(null)} aria-label="Remove featured image">
                  <X className="size-3" />
                </button>
                <div className="text-xs text-fg-muted mt-1 max-w-[140px] truncate">{store.media.get(featured)?.filename}</div>
              </div>
            ) : (
              <div className="w-[140px] h-[140px] rounded border-2 border-dashed border-line flex items-center justify-center text-xs text-fg-subtle text-center p-2">Click an image in the library</div>
            )}
          </div>
          {target.kind === 'product' && (
            <>
              <div className="text-xs font-medium text-fg-muted mt-5 mb-2">Gallery ({gallery.length}) · drag to reorder</div>
              <div className="flex flex-wrap gap-2">
                {gallery.map((id, i) => (
                  <div
                    key={id}
                    draggable
                    onDragStart={() => setDragIdx(i)}
                    onDragOver={(e) => e.preventDefault()}
                    onDrop={() => {
                      if (dragIdx === null) return;
                      const next = [...gallery];
                      const [m] = next.splice(dragIdx, 1);
                      next.splice(i, 0, m);
                      setGallery(next);
                      setDragIdx(null);
                    }}
                    className="relative group cursor-grab"
                  >
                    {thumb(id, 72)}
                    <GripVertical className="absolute top-1 left-1 size-3 text-white drop-shadow opacity-0 group-hover:opacity-100" />
                    <div className="absolute inset-x-0 bottom-0 hidden group-hover:flex justify-between p-0.5">
                      <button
                        title="Make featured"
                        className="rounded bg-bg/90 p-0.5"
                        onClick={() => {
                          setGallery([...gallery.filter((g) => g !== id), ...(featured ? [featured] : [])]);
                          setFeatured(id);
                        }}
                      >
                        <Star className="size-3" />
                      </button>
                      <button title="Remove" className="rounded bg-bg/90 p-0.5" onClick={() => setGallery(gallery.filter((g) => g !== id))}>
                        <X className="size-3" />
                      </button>
                    </div>
                  </div>
                ))}
                {!gallery.length && <div className="text-xs text-fg-subtle">No gallery images.</div>}
              </div>
            </>
          )}
        </div>
        <div>
          <div className="flex items-center gap-2 mb-2">
            <div className="relative flex-1">
              <Search className="size-3.5 absolute left-2 top-2.5 text-fg-subtle" />
              <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search filenames" className="pl-7" />
            </div>
            <Segmented value={filter} onChange={setFilter} items={[{ value: 'suggested', label: 'Suggested' }, { value: 'unassigned', label: 'Unassigned' }, { value: 'all', label: 'All' }]} />
          </div>
          <div className="grid grid-cols-4 gap-2 max-h-[420px] overflow-y-auto pr-1">
            {library.map((m) => {
              const used = m.id === featured || gallery.includes(m.id);
              return (
                <button key={m.id} onClick={() => add(m.id)} className={cx('text-left rounded-md border p-1', used ? 'border-accent bg-accent-soft' : 'border-line hover:border-line-strong')} title={m.filename}>
                  {m.thumbUrl ? <img src={m.thumbUrl} alt="" loading="lazy" className="w-full aspect-square object-cover rounded bg-muted" /> : <div className="w-full aspect-square rounded bg-muted flex items-center justify-center text-fg-subtle text-[10px]">{m.status}</div>}
                  <div className="text-[11px] truncate mt-0.5">{m.filename}</div>
                  {usage.has(m.id) && !used && <Badge className="mt-0.5">in use</Badge>}
                </button>
              );
            })}
            {!library.length && <div className="col-span-4 text-[13px] text-fg-subtle py-6 text-center">No images. Upload them in the Images tab.</div>}
          </div>
        </div>
      </div>
    </Modal>
  );
}
