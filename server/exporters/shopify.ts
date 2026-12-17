// Shopify product CSV (classic product import format, accepted by
// Admin → Products → Import). One row per variant; extra images on extra rows.

import { handleFor, metafieldKey, cfValue, convertWeight } from './helpers';
import type { ColumnSpec, Exporter, ExportRow } from './types';

const BASE: ColumnSpec[] = [
  ['handle', 'Handle'], ['title', 'Title'], ['body', 'Body (HTML)'], ['vendor', 'Vendor'], ['product_category', 'Product Category'],
  ['type', 'Type'], ['tags', 'Tags'], ['published', 'Published'], ['opt1_name', 'Option1 Name'], ['opt1_value', 'Option1 Value'],
  ['opt2_name', 'Option2 Name'], ['opt2_value', 'Option2 Value'], ['opt3_name', 'Option3 Name'], ['opt3_value', 'Option3 Value'],
  ['variant_sku', 'Variant SKU'], ['variant_grams', 'Variant Grams'], ['inventory_tracker', 'Variant Inventory Tracker'],
  ['inventory_qty', 'Variant Inventory Qty'], ['inventory_policy', 'Variant Inventory Policy'], ['fulfillment', 'Variant Fulfillment Service'],
  ['price', 'Variant Price'], ['compare_at', 'Variant Compare At Price'], ['requires_shipping', 'Variant Requires Shipping'],
  ['taxable', 'Variant Taxable'], ['barcode', 'Variant Barcode'], ['image_src', 'Image Src'], ['image_position', 'Image Position'],
  ['image_alt', 'Image Alt Text'], ['gift_card', 'Gift Card'], ['seo_title', 'SEO Title'], ['seo_description', 'SEO Description'],
  ['variant_image', 'Variant Image'], ['weight_unit', 'Variant Weight Unit'], ['cost', 'Cost per item'], ['status', 'Status'],
].map(([id, header]) => ({ id, header }));

const STATUS: Record<string, string> = { published: 'active', draft: 'draft', pending: 'draft', private: 'archived' };

export const shopifyExporter: Exporter = {
  id: 'shopify',
  label: 'Shopify CSV',
  format: 'csv',
  description: 'Shopify Admin product import CSV. Variants use Option1–3; sale prices become Compare At prices.',
  defaults: { targetWeightUnit: 'kg', booleanFormat: 'platform' },
  baseColumns: BASE,
  supportsMapping: true,
  build(cat, opt, h) {
    const rows: ExportRow[] = [];
    const issues: ReturnType<Exporter['build']>['issues'] = [];
    const failed: ReturnType<Exporter['build']>['failed'] = [];
    const handles = new Map<string, number>();
    const columns = [...BASE];
    const cfCols = opt.includeCustomFields ? cat.customFields.map((cf) => ({ id: `cf_${cf.id}`, header: `${cf.name} (product.metafields.custom.${metafieldKey(cf.name)})`, cf })) : [];
    columns.push(...cfCols.map(({ id, header }) => ({ id, header })));
    const B = (v: boolean) => h.bool(v, ['TRUE', 'FALSE']);
    const gramsOf = (n: number | null) => (n === null || n === undefined ? '' : String(Math.round(convertWeight(n, cat.weightUnit, 'g'))));

    for (const p of cat.products) {
      let handle = handleFor(p);
      const n = handles.get(handle) ?? 0;
      handles.set(handle, n + 1);
      if (n > 0) {
        issues.push({ severity: 'warning', productId: p.id, sku: p.sku, message: `Handle "${handle}" is used by more than one product; exported as "${handle}-${n + 1}"` });
        handle = `${handle}-${n + 1}`;
      }
      const varAttrs = p.product_type === 'variable' ? p.attributes.filter((a) => a.variation && a.values.length) : [];
      const variations = p.product_type === 'variable' ? h.variationsOf(p) : [];
      if (p.product_type === 'variable' && varAttrs.length > 3) {
        failed.push({ productId: p.id, sku: p.sku, name: p.name, reason: `Shopify supports at most 3 options; this product has ${varAttrs.length} (${varAttrs.map((a) => a.name).join(', ')})` });
        continue;
      }
      if (p.product_type === 'variable' && variations.length === 0) {
        failed.push({ productId: p.id, sku: p.sku, name: p.name, reason: 'Variable product has no enabled variations' });
        continue;
      }
      if (variations.length > 2000) issues.push({ severity: 'warning', productId: p.id, sku: p.sku, message: 'Shopify allows up to 2,000 variants per product' });
      if (p.product_type === 'grouped') issues.push({ severity: 'warning', productId: p.id, sku: p.sku, message: 'Shopify has no grouped products; exported as a simple product' });
      if (!p.name) issues.push({ severity: 'error', productId: p.id, sku: p.sku, message: 'Title is required by Shopify' });

      const shippable = p.product_type !== 'digital' && p.product_type !== 'downloadable';
      const status = STATUS[p.status] ?? (opt.defaultStatus === 'published' ? 'active' : 'draft');
      const tags = [...p.tags];
      const path = h.categoryPath(p.category_id);
      const productFields: Record<string, unknown> = {
        title: p.name,
        body: h.html(p.description || p.short_description),
        vendor: p.brand,
        product_category: '',
        type: path[path.length - 1] ?? '',
        tags: tags.join(', '),
        published: B(p.status ? p.status === 'published' : opt.defaultStatus === 'published'),
        gift_card: B(false),
        seo_title: p.seo_title,
        seo_description: p.seo_description,
        status,
      };
      for (const c of cfCols) productFields[c.id] = cfValue(p, c.cf.id, opt);

      const variantFields = (src: { sku: string; regular_price: number | null; sale_price: number | null; stock_quantity: number | null; barcode: string; weight: number | null }, img: string) => {
        const onSale = src.sale_price !== null && src.regular_price !== null && src.sale_price < src.regular_price;
        const track = p.manage_stock === true || (p.manage_stock === null && src.stock_quantity !== null);
        return {
          variant_sku: src.sku,
          variant_grams: gramsOf(src.weight ?? p.weight),
          inventory_tracker: track ? 'shopify' : '',
          inventory_qty: src.stock_quantity ?? (track ? 0 : ''),
          inventory_policy: p.allow_backorders === 'yes' || p.allow_backorders === 'notify' ? 'continue' : 'deny',
          fulfillment: 'manual',
          price: h.money(onSale ? src.sale_price : (src.regular_price ?? src.sale_price)),
          compare_at: onSale ? h.money(src.regular_price) : '',
          requires_shipping: B(shippable),
          taxable: B(p.tax_status !== 'none'),
          barcode: src.barcode,
          variant_image: img,
          weight_unit: opt.targetWeightUnit,
          cost: h.money(p.cost_price),
        };
      };

      const productRows: ExportRow[] = [];
      if (p.product_type === 'variable') {
        variations.forEach((v, i) => {
          const r: ExportRow = { __p: p.id, __v: v.id, __kind: i === 0 ? 'product' : 'variation', handle };
          varAttrs.forEach((a, ai) => {
            if (i === 0) r[`opt${ai + 1}_name`] = h.attrName(a.name);
            r[`opt${ai + 1}_value`] = h.attrValue(v, a.attributeId);
            if (!h.attrValue(v, a.attributeId)) issues.push({ severity: 'error', productId: p.id, variationId: v.id, sku: v.sku, message: `Variant is missing a ${a.name} value` });
          });
          Object.assign(r, variantFields({ ...v, weight: v.weight }, v.image ? h.imageUrl(v.image) : ''));
          if (i === 0) Object.assign(r, productFields);
          productRows.push(r);
        });
      } else {
        const r: ExportRow = { __p: p.id, __v: null, __kind: 'product', handle, opt1_name: 'Title', opt1_value: 'Default Title', ...productFields };
        Object.assign(r, variantFields(p, ''));
        productRows.push(r);
      }
      // Images: first on the product row, then on following rows / extra image rows
      const imgs = h.imagesOf(p);
      imgs.forEach((img, i) => {
        let row = productRows[i];
        if (!row) {
          row = { __p: p.id, __v: null, __kind: 'image', handle };
          productRows.push(row);
        }
        row.image_src = img.url;
        row.image_position = i + 1;
        row.image_alt = img.alt;
      });
      rows.push(...productRows);
    }
    return { rows, columns, issues, failed };
  },
};
