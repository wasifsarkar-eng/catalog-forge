// BigCommerce "Bulk Edit" product import CSV (Products → Import).
// Product rows (Item Type = Product) followed by SKU rows for each variant.
// NOTE: BigCommerce also offers a newer v3 template; column names here follow
// the Bulk Edit template. Verify against a sample export from your store.

import { cfValue, handleFor } from './helpers';
import type { ColumnSpec, Exporter, ExportRow } from './types';

const BASE: [string, string][] = [
  ['item_type', 'Item Type'], ['product_id', 'Product ID'], ['name', 'Product Name'], ['type', 'Product Type'], ['sku', 'Product Code/SKU'],
  ['brand', 'Brand Name'], ['description', 'Product Description'], ['price', 'Price'], ['cost', 'Cost Price'], ['retail', 'Retail Price'],
  ['sale', 'Sale Price'], ['free_shipping', 'Free Shipping'], ['weight', 'Product Weight'], ['width', 'Product Width'], ['height', 'Product Height'],
  ['depth', 'Product Depth'], ['allow_purchases', 'Allow Purchases?'], ['visible', 'Product Visible?'], ['track_inventory', 'Track Inventory'],
  ['stock', 'Current Stock Level'], ['low_stock', 'Low Stock Level'], ['category', 'Category'], ['page_title', 'Page Title'],
  ['meta_description', 'Meta Description'], ['search_keywords', 'Search Keywords'], ['condition', 'Product Condition'],
  ['sort_order', 'Sort Order'], ['upc', 'Product UPC/EAN'], ['gtin', 'GPS Global Trade Item Number'], ['url', 'Product URL'],
  ['custom_fields', 'Product Custom Fields'],
];

export const bigcommerceExporter: Exporter = {
  id: 'bigcommerce',
  label: 'BigCommerce CSV',
  format: 'csv',
  description: 'BigCommerce Bulk Edit import CSV with product rows and variant SKU rows.',
  defaults: { targetWeightUnit: 'kg', targetDimensionUnit: 'cm' },
  baseColumns: BASE.map(([id, header]) => ({ id, header })),
  supportsMapping: true,
  build(cat, opt, h) {
    const rows: ExportRow[] = [];
    const issues: ReturnType<Exporter['build']>['issues'] = [];
    const failed: ReturnType<Exporter['build']>['failed'] = [];
    const columns: ColumnSpec[] = BASE.map(([id, header]) => ({ id, header }));
    const maxImages = Math.min(20, Math.max(0, ...cat.products.map((p) => h.imagesOf(p).length)));
    for (let i = 1; i <= maxImages; i++)
      columns.push(
        { id: `img${i}_url`, header: `Product Image URL - ${i}` },
        { id: `img${i}_desc`, header: `Product Image Description - ${i}` },
        { id: `img${i}_thumb`, header: `Product Image Is Thumbnail - ${i}` },
        { id: `img${i}_sort`, header: `Product Image Sort - ${i}` },
      );
    const Y = (v: boolean) => h.bool(v, ['Y', 'N']);
    cat.products.forEach((p, index) => {
      if (!p.name) {
        failed.push({ productId: p.id, sku: p.sku, name: p.name, reason: 'Product Name is required by BigCommerce' });
        return;
      }
      if (p.name.length > 250) issues.push({ severity: 'error', productId: p.id, sku: p.sku, message: 'BigCommerce product names are limited to 250 characters' });
      if (p.product_type === 'grouped') issues.push({ severity: 'warning', productId: p.id, sku: p.sku, message: 'BigCommerce has no grouped products; exported as a regular product' });
      const variations = p.product_type === 'variable' ? h.variationsOf(p) : [];
      const varAttrs = p.attributes.filter((a) => a.variation);
      const digital = p.product_type === 'digital' || p.product_type === 'downloadable';
      const track = variations.length ? 'by option' : p.manage_stock === false ? 'none' : p.stock_quantity !== null || p.manage_stock ? 'by product' : 'none';
      const custom = [
        ...p.attributes.filter((a) => !a.variation || p.product_type !== 'variable').map((a) => `${h.attrName(a.name)}=${a.values.join(', ')}`),
        ...(opt.includeCustomFields ? cat.customFields.map((cf) => [cf.name, cfValue(p, cf.id, opt)] as const).filter(([, v]) => v).map(([k, v]) => `${k}=${v}`) : []),
      ].join(';');
      const r: ExportRow = {
        __p: p.id,
        __v: null,
        __kind: 'product',
        item_type: 'Product',
        product_id: '',
        name: p.name,
        type: digital ? 'D' : 'P',
        sku: p.sku,
        brand: p.brand,
        description: h.html(p.description || p.short_description),
        price: h.money(p.regular_price ?? variations[0]?.regular_price ?? null),
        cost: h.money(p.cost_price),
        retail: '',
        sale: h.money(p.sale_price),
        free_shipping: Y(false),
        weight: digital ? '' : h.weight(p.weight),
        width: h.dimension(p.width),
        height: h.dimension(p.height),
        depth: h.dimension(p.length),
        allow_purchases: Y(true),
        visible: Y(p.status ? p.status === 'published' : opt.defaultStatus === 'published'),
        track_inventory: track,
        stock: track === 'by product' ? (p.stock_quantity ?? 0) : '',
        low_stock: '',
        category: h.categoryPath(p.category_id).join('/'),
        page_title: p.seo_title,
        meta_description: p.seo_description,
        search_keywords: p.tags.join(','),
        condition: 'New',
        sort_order: index,
        upc: p.barcode,
        gtin: p.barcode,
        url: `/${handleFor(p)}/`,
        custom_fields: custom,
      };
      h.imagesOf(p)
        .slice(0, 20)
        .forEach((img, i) => {
          r[`img${i + 1}_url`] = img.url;
          r[`img${i + 1}_desc`] = img.alt;
          r[`img${i + 1}_thumb`] = Y(i === 0);
          r[`img${i + 1}_sort`] = i;
        });
      rows.push(r);
      for (const v of variations) {
        const label = varAttrs.map((a) => `[RB]${h.attrName(a.name)}=${h.attrValue(v, a.attributeId)}`).join(',');
        rows.push({
          __p: p.id,
          __v: v.id,
          __kind: 'variation',
          item_type: 'SKU',
          name: label,
          sku: v.sku,
          price: h.money(v.regular_price),
          sale: h.money(v.sale_price),
          weight: h.weight(v.weight),
          stock: v.stock_quantity ?? 0,
          upc: v.barcode,
          gtin: v.barcode,
          img1_url: v.image ? h.imageUrl(v.image) : '',
        });
        if (!v.sku) issues.push({ severity: 'error', productId: p.id, variationId: v.id, message: 'BigCommerce variant rows need a SKU' });
      }
    });
    return { rows, columns, issues, failed };
  },
};
