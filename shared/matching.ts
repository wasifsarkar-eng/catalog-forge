// Intelligent image-to-product matching.
// Rules (in priority order): exact SKU, filename patterns, barcode, folder name,
// configurable naming conventions. Anything unmatched falls back to manual.

import type { ImageMatchingConfig, ProductRow, VariationRow } from './types';

export const DEFAULT_IMAGE_MATCHING: ImageMatchingConfig = {
  patterns: ['{sku}', '{sku}-{n}', '{sku}_{n}', '{sku} ({n})', '{sku}.{n}', '{sku} {n}', '{sku}-{any}', '{sku}_{any}', '{barcode}', '{barcode}-{n}', '{barcode}_{n}'],
  caseSensitive: false,
  matchBarcode: true,
  matchVariations: true,
  matchFolders: true,
  firstAsFeatured: true,
};

export type MatchRule = 'exact_sku' | 'variation_sku' | 'pattern' | 'barcode' | 'folder';

export interface MatchProposal {
  mediaId: string;
  filename: string;
  productId: string;
  variationId: string | null;
  sku: string;
  role: 'featured' | 'gallery' | 'variation';
  rule: MatchRule;
  pattern: string | null;
  index: number | null;
  position: number;
}

export interface MatchUnmatched {
  mediaId: string;
  filename: string;
  reason: string;
}

export interface MatchInput {
  media: { id: string; filename: string; originalPath?: string }[];
  products: ProductRow[];
  variations: VariationRow[];
  config?: Partial<ImageMatchingConfig>;
}

interface Target {
  productId: string;
  variationId: string | null;
  sku: string;
}

interface CompiledPattern {
  source: string;
  idType: 'sku' | 'barcode';
  prefix: string;
  suffix: RegExp;
}

function escapeRe(s: string) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function compilePattern(p: string, caseSensitive: boolean): CompiledPattern | null {
  const m = p.match(/\{(sku|barcode)\}/);
  if (!m || m.index === undefined) return null;
  const prefix = p.slice(0, m.index);
  const rest = p.slice(m.index + m[0].length);
  if (/\{(sku|barcode)\}/.test(rest)) return null;
  let re = '';
  let i = 0;
  while (i < rest.length) {
    if (rest.startsWith('{n}', i)) {
      re += '(?<n>\\d+)';
      i += 3;
    } else if (rest.startsWith('{any}', i)) {
      re += '(?<any>.+)';
      i += 5;
    } else {
      re += escapeRe(rest[i]);
      i++;
    }
  }
  return { source: p, idType: m[1] as 'sku' | 'barcode', prefix, suffix: new RegExp(`^${re}$`, caseSensitive ? '' : 'i') };
}

export function stripExtension(filename: string): string {
  const base = filename.split(/[\\/]/).pop() ?? filename;
  const dot = base.lastIndexOf('.');
  return dot > 0 ? base.slice(0, dot) : base;
}

export function matchImages(input: MatchInput): { proposals: MatchProposal[]; unmatched: MatchUnmatched[] } {
  const cfg: ImageMatchingConfig = { ...DEFAULT_IMAGE_MATCHING, ...(input.config ?? {}) };
  const norm = (s: string) => (cfg.caseSensitive ? s.trim() : s.trim().toLowerCase());

  const skuMap = new Map<string, Target>();
  const barcodeMap = new Map<string, Target>();
  const ambiguous = new Set<string>();
  const add = (map: Map<string, Target>, key: string, t: Target) => {
    if (!key) return;
    if (map.has(key)) ambiguous.add(key);
    else map.set(key, t);
  };
  const productById = new Map(input.products.map((p) => [p.id, p]));
  for (const p of input.products) {
    add(skuMap, norm(p.sku ?? ''), { productId: p.id, variationId: null, sku: p.sku });
    if (cfg.matchBarcode) add(barcodeMap, norm(p.barcode ?? ''), { productId: p.id, variationId: null, sku: p.sku });
  }
  if (cfg.matchVariations) {
    for (const v of input.variations) {
      if (!productById.has(v.productId)) continue;
      add(skuMap, norm(v.sku ?? ''), { productId: v.productId, variationId: v.id, sku: v.sku });
      if (cfg.matchBarcode) add(barcodeMap, norm(v.barcode ?? ''), { productId: v.productId, variationId: v.id, sku: v.sku });
    }
  }

  const patterns = cfg.patterns.map((p) => compilePattern(p, cfg.caseSensitive)).filter((p): p is CompiledPattern => !!p);

  interface Hit extends Target {
    mediaId: string;
    filename: string;
    rule: MatchRule;
    pattern: string | null;
    index: number | null;
  }
  const hits: Hit[] = [];
  const unmatched: MatchUnmatched[] = [];

  for (const m of input.media) {
    const base = stripExtension(m.filename);
    const nb = norm(base);
    let hit: Hit | null = null;

    // 1. Exact SKU
    if (skuMap.has(nb) && !ambiguous.has(nb)) {
      const t = skuMap.get(nb)!;
      hit = { ...t, mediaId: m.id, filename: m.filename, rule: t.variationId ? 'variation_sku' : 'exact_sku', pattern: '{sku}', index: null };
    }

    // 2./3./4. Patterns (SKU first, then barcode); longest identifier wins.
    if (!hit) {
      for (const idType of ['sku', 'barcode'] as const) {
        if (idType === 'barcode' && !cfg.matchBarcode) continue;
        const map = idType === 'sku' ? skuMap : barcodeMap;
        let best: { t: Target; len: number; pat: CompiledPattern; n: number | null } | null = null;
        for (const pat of patterns) {
          if (pat.idType !== idType) continue;
          if (!norm(base).startsWith(norm(pat.prefix))) continue;
          const rest = base.slice(pat.prefix.length);
          for (let i = rest.length; i >= 1; i--) {
            const id = norm(rest.slice(0, i));
            if (!map.has(id) || ambiguous.has(id)) continue;
            const sm = rest.slice(i).match(pat.suffix);
            if (!sm) continue;
            if (!best || i > best.len) best = { t: map.get(id)!, len: i, pat, n: sm.groups?.n ? Number(sm.groups.n) : null };
            break;
          }
        }
        if (best) {
          const rule: MatchRule = idType === 'barcode' ? 'barcode' : best.t.variationId ? 'variation_sku' : best.pat.source === '{sku}' ? 'exact_sku' : 'pattern';
          hit = { ...best.t, mediaId: m.id, filename: m.filename, rule, pattern: best.pat.source, index: best.n };
          break;
        }
      }
    }

    // 5. Folder named after the SKU (e.g. from ZIP archives: SHIRT-001/front.jpg)
    if (!hit && cfg.matchFolders && m.originalPath) {
      const parts = m.originalPath.split(/[\\/]/).filter(Boolean);
      for (let i = parts.length - 2; i >= 0; i--) {
        const id = norm(parts[i]);
        if (skuMap.has(id) && !ambiguous.has(id)) {
          const t = skuMap.get(id)!;
          const num = base.match(/(\d+)$/);
          hit = { ...t, mediaId: m.id, filename: m.filename, rule: 'folder', pattern: '{folder}', index: num ? Number(num[1]) : null };
          break;
        }
      }
    }

    if (hit) hits.push(hit);
    else {
      const looksAmbiguous = [...ambiguous].some((a) => nb.startsWith(a));
      unmatched.push({ mediaId: m.id, filename: m.filename, reason: looksAmbiguous ? 'SKU is used by more than one product' : 'No SKU or barcode found in filename' });
    }
  }

  // Order images per target and assign roles
  const byProduct = new Map<string, Hit[]>();
  for (const h of hits) {
    const arr = byProduct.get(h.productId);
    if (arr) arr.push(h);
    else byProduct.set(h.productId, [h]);
  }
  const proposals: MatchProposal[] = [];
  const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
  for (const [productId, list] of byProduct) {
    const product = productById.get(productId)!;
    list.sort((a, b) => {
      const ai = a.index ?? (a.rule === 'exact_sku' || a.rule === 'variation_sku' ? -1 : Number.MAX_SAFE_INTEGER);
      const bi = b.index ?? (b.rule === 'exact_sku' || b.rule === 'variation_sku' ? -1 : Number.MAX_SAFE_INTEGER);
      return ai - bi || collator.compare(a.filename, b.filename);
    });
    let hasFeatured = !!product.featured_image;
    let galleryPos = product.gallery_images.length;
    const variationHasImage = new Set(input.variations.filter((v) => v.productId === productId && v.image).map((v) => v.id));
    for (const h of list) {
      let role: MatchProposal['role'];
      if (h.variationId && !variationHasImage.has(h.variationId)) {
        role = 'variation';
        variationHasImage.add(h.variationId);
      } else if (!hasFeatured && cfg.firstAsFeatured) {
        role = 'featured';
        hasFeatured = true;
      } else role = 'gallery';
      proposals.push({
        mediaId: h.mediaId,
        filename: h.filename,
        productId,
        variationId: role === 'variation' ? h.variationId : null,
        sku: h.sku,
        role,
        rule: h.rule,
        pattern: h.pattern,
        index: h.index,
        position: role === 'gallery' ? galleryPos++ : 0,
      });
    }
  }
  return { proposals, unmatched };
}
