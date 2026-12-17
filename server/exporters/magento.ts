// Magento 2 / Adobe Commerce product import CSV (System → Data Transfer → Import).
// Variations are exported as simple products (Not Visible Individually) that
// precede their configurable parent, which lists them in configurable_variations.

import { slugify } from '../../shared/fields';
import { cfValue, handleFor } from './helpers';
import type { ColumnSpec, Exporter, ExportRow } from './types';

const BASE: [string, string][] = [
  ['sku', 'sku'], ['store_view_code', 'store_view_code'], ['attribute_set_code', 'attribute_set_code'], ['product_type', 'product_type'],
  ['categories', 'categories'], ['product_websites', 'product_websites'], ['name', 'name'], ['description', 'description'],
  ['short_description', 'short_description'], ['weight', 'weight'], ['product_online', 'product_online'], ['tax_class_name', 'tax_class_name'],
  ['visibility', 'visibility'], ['price', 'price'], ['special_price', 'special_price'], ['cost', 'cost'], ['url_key', 'url_key'],
  ['meta_title', 'meta_title'], ['meta_description', 'meta_description'], ['base_image', 'base_image'], ['base_image_label', 'base_image_label'],
  ['small_image', 'small_image'], ['thumbnail_image', 'thumbnail_image'], ['additional_images', 'additional_images'],
  ['qty', 'qty'], ['is_in_stock', 'is_in_stock'], ['manage_stock', 'manage_stock'], ['use_config_manage_stock', 'use_config_manage_stock'],
  ['allow_backorders', 'allow_backorders'], ['use_config_backorders', 'use_config_backorders'], ['additional_attributes', 'additional_attributes'],
  ['configurable_variations', 'configurable_variations'], ['configurable_variation_labels', 'configurable_variation_labels'],
  ['associated_skus', 'associated_skus'], ['brand', 'manufacturer'],
];

const VIS: Record<string, string> = { visible: 'Catalog, Search', catalog: 'Catalog', search: 'Search', hidden: 'Not Visible Individually' };
const code = (name: string) => slugify(name).replace(/-/g, '_') || 'attribute';
const addl = (pairs: [string, string][]) => pairs.filter(([, v]) => v !== '').map(([k, v]) => `${k}=${v.replace(/[,=|]/g, ' ')}`).join(',');

export const magentoExporter: Exporter = {
  id: 'magento',
  label: 'Magento 2 CSV',
  format: 'csv',
  description: 'Magento 2 / Adobe Commerce import CSV with configurable products, simple children and additional_attributes.',
  defaults: { targetWeightUnit: 'kg' },
  baseColumns: BASE.map(([id, header]) => ({ id, header })),
  supportsMapping: true,
  build(cat, opt, h) {
    const rows: ExportRow[] = [];
    const issues: ReturnType<Exporter['build']>['issues'] = [];
    const failed: ReturnType<Exporter['build']>['failed'] = [];
    const columns: ColumnSpec[] = BASE.map(([id, header]) => ({ id, header }));
    const B = (v: boolean) => h.bool(v, ['1', '0']);
    const urlKeys = new Map<string, number>();
    const uniqueKey = (k: string) => {
      const n = urlKeys.get(k) ?? 0;
      urlKeys.set(k, n + 1);
      return n ? `${k}-${n + 1}` : k;
    };
    const catPath = (id: string | null) => {
      const p = h.categoryPath(id);
      return p.length ? ['Default Category', ...p.map((s) => s.replace(/\//g, '-'))].join('/') : '';
    };
    const images = (list: { url: string; alt: string }[]) => ({
      base_image: list[0]?.url ?? '',
      base_image_label: list[0]?.alt ?? '',
      small_image: list[0]?.url ?? '',
      thumbnail_image: list[0]?.url ?? '',
      additional_images: list.slice(1).map((i) => i.url).join(','),
    });
    const productType = (t: string) => (t === 'variable' ? 'configurable' : t === 'grouped' ? 'grouped' : t === 'digital' ? 'virtual' : t === 'downloadable' ? 'downloadable' : 'simple');

    for (const p of cat.products) {
      if (!p.sku) {
        failed.push({ productId: p.id, sku: '', name: p.name, reason: 'Magento requires a SKU for every product' });
        continue;
      }
      const variations = p.product_type === 'variable' ? h.variationsOf(p) : [];
      const varAttrs = p.attributes.filter((a) => a.variation);
      const nonVarAttrs = p.attributes.filter((a) => !a.variation || p.product_type !== 'variable');
      const cfPairs: [string, string][] = opt.includeCustomFields ? cat.customFields.map((cf) => [code(cf.name), cfValue(p, cf.id, opt)]) : [];
      const common = {
        store_view_code: '',
        attribute_set_code: 'Default',
        categories: catPath(p.category_id),
        product_websites: 'base',
        tax_class_name: p.tax_status === 'none' ? 'None' : 'Taxable Goods',
        product_online: p.status === 'published' || (!p.status && opt.defaultStatus === 'published') ? '1' : '2',
        manage_stock: p.manage_stock === false ? '0' : '1',
        use_config_manage_stock: p.manage_stock === null ? '1' : '0',
        allow_backorders: p.allow_backorders === 'yes' || p.allow_backorders === 'notify' ? '1' : '0',
        use_config_backorders: p.allow_backorders ? '0' : '1',
        brand: p.brand,
      };
      if (p.product_type === 'variable') {
        if (!variations.length) {
          failed.push({ productId: p.id, sku: p.sku, name: p.name, reason: 'Configurable product has no enabled variations' });
          continue;
        }
        for (const v of variations) {
          if (!v.sku) {
            issues.push({ severity: 'error', productId: p.id, variationId: v.id, message: 'Variation without SKU skipped (Magento requires SKUs)' });
            failed.push({ productId: p.id, variationId: v.id, sku: '', name: p.name, reason: 'Variation has no SKU' });
            continue;
          }
          const label = varAttrs.map((a) => h.attrValue(v, a.attributeId)).filter(Boolean).join(' ');
          rows.push({
            __p: p.id,
            __v: v.id,
            __kind: 'variation',
            ...common,
            sku: v.sku,
            product_type: 'simple',
            name: `${p.name} ${label}`.trim(),
            weight: h.weight(v.weight ?? p.weight),
            visibility: 'Not Visible Individually',
            price: h.money(v.regular_price ?? p.regular_price),
            special_price: h.money(v.sale_price),
            url_key: uniqueKey(`${handleFor(p)}-${slugify(label)}`),
            qty: v.stock_quantity ?? '',
            is_in_stock: v.stock_status === 'outofstock' ? '0' : '1',
            additional_attributes: addl(varAttrs.map((a) => [code(h.attrName(a.name)), h.attrValue(v, a.attributeId)])),
            ...images(v.image ? [{ url: h.imageUrl(v.image), alt: p.image_alt || p.name }] : []),
          });
        }
      }
      const imgs = h.imagesOf(p);
      const configurable =
        p.product_type === 'variable'
          ? variations
              .filter((v) => v.sku)
              .map((v) => [`sku=${v.sku}`, ...varAttrs.map((a) => `${code(h.attrName(a.name))}=${h.attrValue(v, a.attributeId)}`)].join(','))
              .join('|')
          : '';
      rows.push({
        __p: p.id,
        __v: null,
        __kind: 'product',
        ...common,
        sku: p.sku,
        product_type: productType(p.product_type),
        name: p.name,
        description: h.html(p.description),
        short_description: h.html(p.short_description),
        weight: p.product_type === 'digital' || p.product_type === 'downloadable' ? '' : h.weight(p.weight),
        visibility: VIS[p.visibility] ?? 'Catalog, Search',
        price: p.product_type === 'variable' || p.product_type === 'grouped' ? '' : h.money(p.regular_price),
        special_price: p.product_type === 'variable' ? '' : h.money(p.sale_price),
        cost: h.money(p.cost_price),
        url_key: uniqueKey(handleFor(p)),
        meta_title: p.seo_title,
        meta_description: p.seo_description,
        ...images(imgs),
        qty: p.product_type === 'variable' ? '' : (p.stock_quantity ?? ''),
        is_in_stock: p.stock_status === 'outofstock' ? '0' : '1',
        additional_attributes: addl([...nonVarAttrs.map((a): [string, string] => [code(h.attrName(a.name)), a.values.join(' ')]), ...cfPairs]),
        configurable_variations: configurable,
        configurable_variation_labels: p.product_type === 'variable' ? varAttrs.map((a) => `${code(h.attrName(a.name))}=${h.attrName(a.name)}`).join(',') : '',
        associated_skus: p.product_type === 'grouped' ? p.grouped_children.join(',') : '',
      });
      if (p.product_type === 'variable')
        issues.push({ severity: 'warning', productId: p.id, sku: p.sku, message: `Attributes ${varAttrs.map((a) => code(a.name)).join(', ')} must exist in Magento as global dropdown attributes in the "Default" attribute set` });
    }
    // Collapse the repetitive Magento attribute warning into one line
    const attrWarnings = issues.filter((i) => i.message.includes('must exist in Magento'));
    const rest = issues.filter((i) => !i.message.includes('must exist in Magento'));
    if (attrWarnings.length) rest.push({ severity: 'warning', message: `${attrWarnings.length} configurable product(s): variation attributes must exist in Magento as global dropdown attributes (attribute set "Default").` });
    return { rows, columns, issues: rest, failed };
  },
};
