// WooCommerce built-in Product CSV Importer format
// (WooCommerce → Products → Import). Variations reference the parent by SKU.

import { cfValue } from './helpers';
import type { ColumnSpec, Exporter, ExportRow } from './types';

const BASE: [string, string][] = [
  ['id', 'ID'], ['type', 'Type'], ['sku', 'SKU'], ['name', 'Name'], ['published', 'Published'], ['featured', 'Is featured?'],
  ['visibility', 'Visibility in catalog'], ['short_description', 'Short description'], ['description', 'Description'],
  ['sale_start', 'Date sale price starts'], ['sale_end', 'Date sale price ends'], ['tax_status', 'Tax status'], ['tax_class', 'Tax class'],
  ['in_stock', 'In stock?'], ['stock', 'Stock'], ['low_stock', 'Low stock amount'], ['backorders', 'Backorders allowed?'],
  ['sold_individually', 'Sold individually?'], ['weight', 'Weight (kg)'], ['length', 'Length (cm)'], ['width', 'Width (cm)'],
  ['height', 'Height (cm)'], ['reviews', 'Allow customer reviews?'], ['purchase_note', 'Purchase note'], ['sale_price', 'Sale price'],
  ['regular_price', 'Regular price'], ['categories', 'Categories'], ['tags', 'Tags'], ['shipping_class', 'Shipping class'],
  ['images', 'Images'], ['download_limit', 'Download limit'], ['download_expiry', 'Download expiry days'], ['parent', 'Parent'],
  ['grouped', 'Grouped products'], ['upsells', 'Upsells'], ['cross_sells', 'Cross-sells'], ['external_url', 'External URL'],
  ['button_text', 'Button text'], ['position', 'Position'], ['brands', 'Brands'], ['download1_name', 'Download 1 name'],
  ['download1_url', 'Download 1 URL'],
];

const PUBLISHED: Record<string, string> = { published: '1', private: '0', draft: '-1', pending: '-1' };
const VIS: Record<string, string> = { visible: 'visible', catalog: 'catalog', search: 'search', hidden: 'hidden' };

/** WooCommerce list cells use ", " as separator; literal commas are escaped with a backslash. */
const esc = (s: string) => s.replace(/,/g, '\\,');

export const wooExporter: Exporter = {
  id: 'woocommerce',
  label: 'WooCommerce CSV',
  format: 'csv',
  description: 'WooCommerce product CSV importer format (simple, variable, variation, grouped). Variations reference parents by SKU.',
  defaults: { targetWeightUnit: 'kg', targetDimensionUnit: 'cm', seoPlugin: 'yoast' },
  baseColumns: BASE.map(([id, header]) => ({ id, header })),
  supportsMapping: true,
  build(cat, opt, h) {
    const rows: ExportRow[] = [];
    const issues: ReturnType<Exporter['build']>['issues'] = [];
    const failed: ReturnType<Exporter['build']>['failed'] = [];
    const columns: ColumnSpec[] = BASE.map(([id, header]) => ({
      id,
      header: id === 'weight' ? `Weight (${opt.targetWeightUnit})` : ['length', 'width', 'height'].includes(id) ? `${header.split(' (')[0]} (${opt.targetDimensionUnit})` : header,
    }));
    const maxAttrs = Math.max(0, ...cat.products.map((p) => p.attributes.length));
    for (let i = 1; i <= maxAttrs; i++)
      columns.push(
        { id: `attr${i}_name`, header: `Attribute ${i} name` },
        { id: `attr${i}_values`, header: `Attribute ${i} value(s)` },
        { id: `attr${i}_visible`, header: `Attribute ${i} visible` },
        { id: `attr${i}_global`, header: `Attribute ${i} global` },
        { id: `attr${i}_default`, header: `Attribute ${i} default` },
      );
    const seoCols =
      opt.seoPlugin === 'yoast'
        ? [{ id: 'seo_title', header: 'Meta: _yoast_wpseo_title' }, { id: 'seo_desc', header: 'Meta: _yoast_wpseo_metadesc' }]
        : opt.seoPlugin === 'rankmath'
          ? [{ id: 'seo_title', header: 'Meta: rank_math_title' }, { id: 'seo_desc', header: 'Meta: rank_math_description' }]
          : [];
    columns.push(...seoCols);
    const cfCols = opt.includeCustomFields ? cat.customFields.map((cf) => ({ id: `cf_${cf.id}`, header: `Meta: ${cf.name.replace(/[^\w\- ]/g, '').trim().replace(/\s+/g, '_').toLowerCase()}`, cf })) : [];
    columns.push(...cfCols.map(({ id, header }) => ({ id, header })));
    const B = (v: boolean) => h.bool(v, ['1', '0']);

    const stockOf = (status: string, qty: number | null) =>
      status === 'outofstock' ? '0' : status === 'onbackorder' ? 'backorder' : status === 'instock' ? '1' : qty !== null ? (qty > 0 ? '1' : '0') : '1';

    cat.products.forEach((p, index) => {
      const type =
        p.product_type === 'digital'
          ? 'simple, virtual'
          : p.product_type === 'downloadable'
            ? 'simple, downloadable, virtual'
            : p.product_type === 'grouped'
              ? 'grouped'
              : p.product_type === 'variable'
                ? 'variable'
                : 'simple';
      const variations = p.product_type === 'variable' ? h.variationsOf(p) : [];
      if (p.product_type === 'variable' && !p.sku && variations.length) {
        failed.push({ productId: p.id, sku: p.sku, name: p.name, reason: 'Variable products need a SKU so variations can reference their parent' });
        return;
      }
      if (!p.name) issues.push({ severity: 'error', productId: p.id, sku: p.sku, message: 'Name is required by WooCommerce' });
      const cats = h.categoryPath(p.category_id).map(esc).join(' > ');
      const r: ExportRow = {
        __p: p.id,
        __v: null,
        __kind: 'product',
        id: '',
        type,
        sku: p.sku,
        name: p.name,
        published: PUBLISHED[p.status] ?? (opt.defaultStatus === 'published' ? '1' : '-1'),
        featured: B(false),
        visibility: VIS[p.visibility] ?? 'visible',
        short_description: h.html(p.short_description),
        description: h.html(p.description),
        tax_status: p.tax_status || 'taxable',
        in_stock: p.product_type === 'variable' || p.product_type === 'grouped' ? '' : stockOf(p.stock_status, p.stock_quantity),
        stock: p.stock_quantity ?? '',
        backorders: p.allow_backorders === 'yes' ? '1' : p.allow_backorders === 'notify' ? 'notify' : '0',
        sold_individually: B(false),
        weight: h.weight(p.weight),
        length: h.dimension(p.length),
        width: h.dimension(p.width),
        height: h.dimension(p.height),
        reviews: B(true),
        sale_price: p.product_type === 'variable' ? '' : h.money(p.sale_price),
        regular_price: p.product_type === 'variable' ? '' : h.money(p.regular_price),
        categories: cats,
        tags: p.tags.map(esc).join(', '),
        shipping_class: p.shipping_class,
        images: h.imagesOf(p).map((i) => i.url).join(', '),
        grouped: p.product_type === 'grouped' ? p.grouped_children.join(', ') : '',
        position: index,
        brands: p.brand,
        download1_name: p.product_type === 'downloadable' && p.download_url ? p.name || 'Download' : '',
        download1_url: p.product_type === 'downloadable' ? p.download_url : '',
        seo_title: p.seo_title,
        seo_desc: p.seo_description,
      };
      if (p.manage_stock === false) r.stock = '';
      p.attributes.forEach((a, i) => {
        const attr = cat.attributes.get(a.attributeId);
        r[`attr${i + 1}_name`] = h.attrName(a.name);
        r[`attr${i + 1}_values`] = a.values.map(esc).join(', ');
        r[`attr${i + 1}_visible`] = B(a.visible !== false);
        r[`attr${i + 1}_global`] = B(attr?.isGlobal !== false);
        if (a.variation && variations[0]) r[`attr${i + 1}_default`] = h.attrValue(variations[0], a.attributeId);
      });
      for (const c of cfCols) r[c.id] = cfValue(p, c.cf.id, opt);
      rows.push(r);

      variations.forEach((v, vi) => {
        const vr: ExportRow = {
          __p: p.id,
          __v: v.id,
          __kind: 'variation',
          id: '',
          type: 'variation',
          sku: v.sku,
          name: `${p.name} - ${p.attributes.filter((a) => a.variation).map((a) => h.attrValue(v, a.attributeId)).filter(Boolean).join(', ')}`,
          published: '1',
          tax_status: p.tax_status || 'taxable',
          tax_class: 'parent',
          in_stock: stockOf(v.stock_status, v.stock_quantity),
          stock: v.stock_quantity ?? '',
          backorders: p.allow_backorders === 'yes' ? '1' : p.allow_backorders === 'notify' ? 'notify' : '0',
          weight: h.weight(v.weight),
          length: h.dimension(v.length),
          width: h.dimension(v.width),
          height: h.dimension(v.height),
          sale_price: h.money(v.sale_price),
          regular_price: h.money(v.regular_price),
          shipping_class: p.shipping_class,
          images: v.image ? h.imageUrl(v.image) : '',
          parent: p.sku,
          position: vi + 1,
          description: v.description,
        };
        p.attributes.forEach((a, i) => {
          if (!a.variation) return;
          const attr = cat.attributes.get(a.attributeId);
          vr[`attr${i + 1}_name`] = h.attrName(a.name);
          vr[`attr${i + 1}_values`] = esc(h.attrValue(v, a.attributeId));
          vr[`attr${i + 1}_global`] = B(attr?.isGlobal !== false);
        });
        if (v.regular_price === null) issues.push({ severity: 'warning', productId: p.id, variationId: v.id, sku: v.sku, message: 'Variation has no regular price — WooCommerce will not show it as purchasable' });
        rows.push(vr);
      });
    });
    return { rows, columns, issues, failed };
  },
};
