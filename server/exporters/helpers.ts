import { slugify } from '../../shared/fields';
import type { ProductRow, VariationRow } from '../../shared/types';
import type { ExportCatalog, ExportHelpers, ExportOptions } from './types';

const WEIGHT_TO_KG: Record<string, number> = { kg: 1, g: 0.001, lb: 0.45359237, oz: 0.028349523125 };
const DIM_TO_CM: Record<string, number> = { cm: 1, mm: 0.1, m: 100, in: 2.54 };

export function convertWeight(n: number, from: string, to: string) {
  return (n * (WEIGHT_TO_KG[from] ?? 1)) / (WEIGHT_TO_KG[to] ?? 1);
}
export function convertDimension(n: number, from: string, to: string) {
  return (n * (DIM_TO_CM[from] ?? 1)) / (DIM_TO_CM[to] ?? 1);
}

function trimNum(n: number, maxDecimals = 4) {
  return String(Number(n.toFixed(maxDecimals)));
}

export function makeHelpers(cat: ExportCatalog, opt: ExportOptions): ExportHelpers {
  const decimalComma = opt.delimiter === ';';
  const fmt = (s: string) => (decimalComma ? s.replace('.', ',') : s);
  return {
    imageUrl(mediaId) {
      if (!mediaId) return '';
      const m = cat.media.get(mediaId);
      if (!m) return '';
      if (opt.imageUrlMode === 'filename' && !m.externalUrl) return m.filename;
      if (opt.imageUrlMode === 'base' && opt.imageBaseUrl && !m.externalUrl) return `${opt.imageBaseUrl.replace(/\/$/, '')}/${encodeURIComponent(m.filename)}`;
      return m.publicUrl ?? '';
    },
    imagesOf(p: ProductRow) {
      const ids = [p.featured_image, ...p.gallery_images].filter((x): x is string => !!x && cat.media.has(x) && cat.media.get(x)!.status !== 'failed');
      return [...new Set(ids)].map((id) => ({ id, url: this.imageUrl(id), alt: p.image_alt || p.name }));
    },
    categoryPath(id) {
      const out: string[] = [];
      let cur = id ? cat.categories.get(id) : undefined;
      let guard = 0;
      while (cur && guard++ < 20) {
        out.unshift(cur.name);
        cur = cur.parentId ? cat.categories.get(cur.parentId) : undefined;
      }
      return out;
    },
    money(n) {
      return n === null || n === undefined ? '' : fmt(n.toFixed(opt.priceDecimals));
    },
    number(n) {
      return n === null || n === undefined ? '' : fmt(trimNum(n));
    },
    weight(n) {
      return n === null || n === undefined ? '' : fmt(trimNum(convertWeight(n, cat.weightUnit, opt.targetWeightUnit), 3));
    },
    dimension(n) {
      return n === null || n === undefined ? '' : fmt(trimNum(convertDimension(n, cat.dimensionUnit, opt.targetDimensionUnit), 2));
    },
    bool(v, platform) {
      switch (opt.booleanFormat) {
        case 'TRUE/FALSE':
          return v ? 'TRUE' : 'FALSE';
        case '1/0':
          return v ? '1' : '0';
        case 'yes/no':
          return v ? 'yes' : 'no';
        default:
          return v ? platform[0] : platform[1];
      }
    },
    html(text) {
      if (!text) return '';
      if (!opt.htmlDescriptions || /<\/?[a-z][\s\S]*>/i.test(text)) return text;
      return text
        .split(/\n{2,}/)
        .map((para) => `<p>${escapeHtml(para).replace(/\n/g, '<br>')}</p>`)
        .join('');
    },
    attrName(name) {
      return opt.attributeNameMap[name] ?? name;
    },
    variationsOf(p) {
      if (!opt.includeVariations) return [];
      const vs = cat.variationsByProduct.get(p.id) ?? [];
      return opt.onlyEnabledVariations ? vs.filter((v) => v.enabled) : vs;
    },
    attrValue(v: VariationRow, attributeId: string) {
      return v.attrs[attributeId] ?? '';
    },
  };
}

export function escapeHtml(s: string) {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

export function handleFor(p: ProductRow) {
  return p.slug || slugify(p.name) || slugify(p.sku) || p.id.slice(0, 8);
}

export function metafieldKey(name: string) {
  return slugify(name).replace(/-/g, '_') || 'field';
}

export function cfValue(p: ProductRow, cfId: string, opt: ExportOptions): string {
  const raw = p.invalid?.[`cf:${cfId}`];
  if (raw && opt.includeInvalidRaw) return raw;
  const v = p.custom?.[cfId];
  if (v === null || v === undefined) return '';
  if (typeof v === 'boolean') return v ? 'true' : 'false';
  return String(v);
}
