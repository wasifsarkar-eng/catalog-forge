// Real-time validation and completion scoring. Pure functions so the browser
// can validate on every keystroke and the server can run the identical checks
// for submission and export readiness.

import {
  PRODUCT_FIELD_MAP,
  VARIATION_FIELD_MAP,
  customFieldDef,
  getProductValue,
  getVariationValue,
  isEmptyValue,
  type FieldDef,
} from './fields';
import { comboKey } from './attributes';
import type {
  Attribute,
  Category,
  CompletionConfig,
  CompletionSummary,
  CustomFieldDef,
  CustomRule,
  Issue,
  ProductRow,
  VariationRow,
} from './types';

export const DEFAULT_COMPLETION: CompletionConfig = {
  requiredFields: ['name', 'sku', 'regular_price', 'description', 'category', 'featured_image'],
  variationRequiredFields: ['sku', 'regular_price'],
  requiredAttributes: [],
  weights: {},
  countErrorsAsIncomplete: true,
  includeVariations: true,
};

export function resolveCompletionConfig(...layers: (Partial<CompletionConfig> | undefined | null)[]): CompletionConfig {
  const out: CompletionConfig = { ...DEFAULT_COMPLETION, weights: {} };
  for (const l of layers) {
    if (!l) continue;
    for (const [k, v] of Object.entries(l)) if (v !== undefined) (out as unknown as Record<string, unknown>)[k] = v;
  }
  if (!out.requiredFields.includes('name')) out.requiredFields = ['name', ...out.requiredFields];
  return out;
}

export interface CatalogForValidation {
  products: ProductRow[];
  variations: VariationRow[];
  categories: Category[];
  attributes: Attribute[];
  customFields: CustomFieldDef[];
  /** media ids that exist (any status except failed) */
  mediaIds: Set<string>;
}

export interface ValidationOptions {
  completion: CompletionConfig;
  rules: CustomRule[];
}

export interface ValidationResult {
  issues: Issue[];
  byEntity: Map<string, Issue[]>;
  byCell: Map<string, Issue[]>;
  errorCount: number;
  warningCount: number;
}

export const ISSUE_LABELS: Record<string, string> = {
  required: 'Missing required field',
  invalid_value: 'Invalid values',
  duplicate_sku: 'Duplicate SKUs',
  duplicate_barcode: 'Duplicate barcodes',
  negative_value: 'Negative values',
  sale_gte_regular: 'Sale price not below regular price',
  invalid_gtin: 'Invalid barcode check digit',
  invalid_currency: 'Invalid currency codes',
  invalid_slug: 'Slug formatting',
  seo_length: 'SEO text too long',
  missing_variation_attrs: 'Variable products without variation attributes',
  no_variations: 'Variable products without variations',
  variation_missing_attr: 'Variations missing attribute values',
  variation_invalid_value: 'Variation values not defined on parent',
  duplicate_combination: 'Duplicate variation combinations',
  orphan_variation: 'Incorrect parent-child relationships',
  missing_required_attribute: 'Missing required attributes',
  grouped_no_children: 'Grouped products without children',
  grouped_unknown_child: 'Unknown grouped product SKUs',
  grouped_invalid_child: 'Invalid grouped product children',
  missing_media: 'Image references missing',
  subcategory_without_category: 'Subcategory without category',
  custom_rule: 'Custom rule violations',
  attribute_format: 'Attribute formatting',
};

export function fieldLabel(key: string, customFields: CustomFieldDef[] = [], variation = false): string {
  if (key.startsWith('cf:')) return customFields.find((c) => `cf:${c.id}` === key)?.name ?? key;
  if (key === 'category_id') return 'Category';
  const def = (variation ? VARIATION_FIELD_MAP.get(key) : undefined) ?? PRODUCT_FIELD_MAP.get(key) ?? VARIATION_FIELD_MAP.get(key);
  return def?.label ?? key;
}

function fieldDefFor(key: string, customFields: CustomFieldDef[], variation: boolean): FieldDef | undefined {
  if (key.startsWith('cf:')) {
    const cf = customFields.find((c) => `cf:${c.id}` === key);
    return cf ? customFieldDef(cf) : undefined;
  }
  return variation ? VARIATION_FIELD_MAP.get(key) : PRODUCT_FIELD_MAP.get(key);
}

export function normSku(s: string | null | undefined): string {
  return (s ?? '').trim().toLowerCase();
}

export function isValidGtin(code: string): boolean {
  if (!/^\d{8}$|^\d{12,14}$/.test(code)) return false;
  const digits = code.split('').map(Number);
  const check = digits.pop()!;
  let sum = 0;
  digits.reverse().forEach((d, i) => (sum += d * (i % 2 === 0 ? 3 : 1)));
  return (10 - (sum % 10)) % 10 === check;
}

/** Whether a required product field has a value. */
export function productFieldFilled(p: ProductRow, key: string, categories: Map<string, Category>): boolean {
  if (p.invalid?.[key]) return false;
  switch (key) {
    case 'category':
    case 'category_id':
      return !!p.category_id && categories.has(p.category_id);
    case 'subcategory': {
      const c = p.category_id ? categories.get(p.category_id) : undefined;
      return !!c?.parentId;
    }
    case 'attributes':
      return p.attributes.length > 0;
    case 'featured_image':
      return !!p.featured_image;
    default:
      return !isEmptyValue(getProductValue(p, key));
  }
}

export function validateCatalog(data: CatalogForValidation, opts: ValidationOptions): ValidationResult {
  const issues: Issue[] = [];
  const push = (i: Issue) => issues.push(i);
  const categories = new Map(data.categories.map((c) => [c.id, c]));
  const attrById = new Map(data.attributes.map((a) => [a.id, a]));
  const productsById = new Map(data.products.map((p) => [p.id, p]));
  const cfg = opts.completion;

  // --- Global uniqueness maps (SKU across products + variations; barcodes) ---
  const skuCount = new Map<string, number>();
  const barcodeCount = new Map<string, number>();
  const bump = (m: Map<string, number>, k: string) => {
    if (!k) return;
    m.set(k, (m.get(k) ?? 0) + 1);
  };
  for (const p of data.products) {
    bump(skuCount, normSku(p.sku));
    bump(barcodeCount, (p.barcode ?? '').trim());
  }
  const variationsByProduct = new Map<string, VariationRow[]>();
  for (const v of data.variations) {
    bump(skuCount, normSku(v.sku));
    bump(barcodeCount, (v.barcode ?? '').trim());
    const arr = variationsByProduct.get(v.productId);
    if (arr) arr.push(v);
    else variationsByProduct.set(v.productId, [v]);
  }
  const skuToProduct = new Map<string, ProductRow>();
  for (const p of data.products) if (p.sku) skuToProduct.set(normSku(p.sku), p);

  const requiredAttrLower = cfg.requiredAttributes.map((a) => a.toLowerCase());

  for (const p of data.products) {
    const P = (field: string, severity: Issue['severity'], code: string, message: string) =>
      push({ entity: 'product', id: p.id, field, severity, code, message });

    // Invalid raw values (never discarded; always reported)
    for (const [field, raw] of Object.entries(p.invalid ?? {})) {
      const def = fieldDefFor(field, data.customFields, false);
      const what =
        def?.type === 'enum'
          ? `one of: ${(def.options ?? []).map((o) => o.label).join(', ')}`
          : def?.type === 'integer'
            ? 'a whole number'
            : def && ['number', 'money'].includes(def.type)
              ? 'a number'
              : def?.type === 'boolean'
                ? 'yes / no'
                : def?.type === 'date'
                  ? 'a date (YYYY-MM-DD)'
                  : def?.type === 'url'
                    ? 'a URL starting with http(s)://'
                    : def?.type === 'image'
                      ? 'an uploaded image filename or image URL'
                      : 'a valid value';
      P(field, 'error', field === 'attributes' ? 'attribute_format' : 'invalid_value', `"${raw}" is not valid — expected ${what}`);
    }

    // Required fields (template/project configured). Optional fields are never errors.
    for (const key of cfg.requiredFields) {
      if (p.invalid?.[key]) continue; // already reported as invalid
      if (key === 'regular_price' && (p.product_type === 'variable' || p.product_type === 'grouped')) continue;
      if (['weight', 'length', 'width', 'height', 'shipping_class'].includes(key) && (p.product_type === 'digital' || p.product_type === 'downloadable')) continue;
      if (!productFieldFilled(p, key, categories)) P(key === 'category_id' ? 'category' : key, 'error', 'required', `${fieldLabel(key, data.customFields)} is required`);
    }

    // Numeric sanity
    for (const key of ['regular_price', 'sale_price', 'cost_price', 'stock_quantity', 'weight', 'length', 'width', 'height'] as const) {
      const v = p[key];
      if (typeof v === 'number' && v < 0 && !(key === 'stock_quantity' && p.allow_backorders && p.allow_backorders !== 'no'))
        P(key, 'error', 'negative_value', `${fieldLabel(key)} cannot be negative`);
    }
    if (typeof p.sale_price === 'number' && typeof p.regular_price === 'number' && p.sale_price >= p.regular_price)
      P('sale_price', 'warning', 'sale_gte_regular', 'Sale price should be lower than the regular price');

    // Uniqueness
    if (p.sku && (skuCount.get(normSku(p.sku)) ?? 0) > 1) P('sku', 'error', 'duplicate_sku', `SKU "${p.sku}" is used more than once`);
    const bc = (p.barcode ?? '').trim();
    if (bc) {
      if ((barcodeCount.get(bc) ?? 0) > 1) P('barcode', 'error', 'duplicate_barcode', `Barcode "${bc}" is used more than once`);
      else if (/^\d+$/.test(bc) && !isValidGtin(bc)) P('barcode', 'warning', 'invalid_gtin', 'Barcode is not a valid GTIN/UPC/EAN (check digit or length)');
    }

    // Formatting
    if (p.currency && !/^[A-Z]{3}$/.test(p.currency.trim())) P('currency', 'warning', 'invalid_currency', 'Currency should be a 3-letter ISO code (e.g. USD)');
    if (p.slug && !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(p.slug)) P('slug', 'warning', 'invalid_slug', 'Slug should contain lowercase letters, numbers and hyphens only');
    if (p.seo_title && p.seo_title.length > 70) P('seo_title', 'warning', 'seo_length', 'SEO title is longer than 70 characters');
    if (p.seo_description && p.seo_description.length > 320) P('seo_description', 'warning', 'seo_length', 'SEO description is longer than 320 characters');

    // Media references
    if (p.featured_image && !data.mediaIds.has(p.featured_image)) P('featured_image', 'error', 'missing_media', 'Featured image no longer exists');
    if (p.gallery_images.some((m) => !data.mediaIds.has(m))) P('gallery_images', 'warning', 'missing_media', 'Some gallery images no longer exist');

    // Category hierarchy
    const cat = p.category_id ? categories.get(p.category_id) : undefined;
    if (p.category_id && !cat) P('category', 'error', 'invalid_value', 'Assigned category no longer exists');

    // Required attributes from template
    if (requiredAttrLower.length) {
      const have = new Set(p.attributes.filter((a) => a.values.length).map((a) => a.name.toLowerCase()));
      const missing = cfg.requiredAttributes.filter((a) => !have.has(a.toLowerCase()));
      if (missing.length) P('attributes', 'error', 'missing_required_attribute', `Missing required attribute(s): ${missing.join(', ')}`);
    }

    const vars = variationsByProduct.get(p.id) ?? [];
    if (p.product_type === 'variable') {
      const varAttrs = p.attributes.filter((a) => a.variation && a.values.length);
      if (varAttrs.length === 0) P('attributes', 'error', 'missing_variation_attrs', 'Variable product needs at least one attribute used for variations');
      const enabled = vars.filter((v) => v.enabled);
      if (enabled.length === 0) P('_row', 'error', 'no_variations', 'Variable product has no enabled variations');
      const allowed = new Map(varAttrs.map((a) => [a.attributeId, new Set(a.values.map((x) => x.toLowerCase()))]));
      const seenCombos = new Map<string, string>();
      for (const v of vars) {
        const V = (field: string, severity: Issue['severity'], code: string, message: string) =>
          push({ entity: 'variation', id: v.id, field, severity, code, message });
        for (const a of varAttrs) {
          const val = (v.attrs[a.attributeId] ?? '').trim();
          if (!val) V(`attr:${a.attributeId}`, 'error', 'variation_missing_attr', `${a.name} value is missing`);
          else if (!allowed.get(a.attributeId)!.has(val.toLowerCase()))
            V(`attr:${a.attributeId}`, 'error', 'variation_invalid_value', `"${val}" is not a ${a.name} value of the parent product`);
        }
        for (const attrId of Object.keys(v.attrs)) {
          if (!allowed.has(attrId) && v.attrs[attrId]) {
            const an = attrById.get(attrId)?.name ?? 'Attribute';
            V(`attr:${attrId}`, 'error', 'variation_invalid_value', `${an} is not a variation attribute of the parent product`);
          }
        }
        if (v.enabled && varAttrs.length) {
          const key = comboKey(v.attrs, varAttrs.map((a) => a.attributeId));
          if (seenCombos.has(key)) V('_row', 'error', 'duplicate_combination', 'Duplicate attribute combination');
          else seenCombos.set(key, v.id);
        }
      }
    } else if (vars.length > 0) {
      for (const v of vars)
        push({ entity: 'variation', id: v.id, field: '_row', severity: 'error', code: 'orphan_variation', message: `Parent product is "${p.product_type}", not variable — variation will not be exported as a variation` });
    }

    if (p.product_type === 'grouped') {
      if (p.grouped_children.length === 0) P('grouped_children', 'warning', 'grouped_no_children', 'Grouped product has no child products');
      for (const sku of p.grouped_children) {
        const child = skuToProduct.get(normSku(sku));
        if (!child) P('grouped_children', 'error', 'grouped_unknown_child', `No product with SKU "${sku}"`);
        else if (child.id === p.id || child.product_type === 'grouped')
          P('grouped_children', 'error', 'grouped_invalid_child', `"${sku}" cannot be a child of a grouped product`);
      }
    } else if (p.grouped_children.length > 0) {
      P('grouped_children', 'warning', 'grouped_invalid_child', 'Only grouped products can have grouped children');
    }

    // Custom rules (product)
    for (const r of opts.rules) {
      if (r.appliesTo !== 'product') continue;
      if (r.productTypes?.length && !r.productTypes.includes(p.product_type)) continue;
      const msg = checkRule(r, getProductValue(p, r.field === 'category' ? 'category_id' : r.field));
      if (msg) P(r.field, r.severity, 'custom_rule', r.message || `${fieldLabel(r.field, data.customFields)} ${msg}`);
    }
  }

  // Variation-level checks
  for (const v of data.variations) {
    const V = (field: string, severity: Issue['severity'], code: string, message: string) =>
      push({ entity: 'variation', id: v.id, field, severity, code, message });
    const parent = productsById.get(v.productId);
    if (!parent) {
      V('_row', 'error', 'orphan_variation', 'Parent product does not exist');
      continue;
    }
    for (const [field, raw] of Object.entries(v.invalid ?? {})) V(field, 'error', 'invalid_value', `"${raw}" is not a valid ${fieldLabel(field, [], true)}`);
    if (v.enabled && parent.product_type === 'variable') {
      for (const key of cfg.variationRequiredFields) {
        if (v.invalid?.[key]) continue;
        let val = getVariationValue(v, key);
        // inherit from parent where platforms do
        if (isEmptyValue(val) && ['weight', 'length', 'width', 'height', 'description'].includes(key)) val = getProductValue(parent, key);
        if (key === 'image' && isEmptyValue(val)) val = parent.featured_image;
        if (isEmptyValue(val)) V(key, 'error', 'required', `${fieldLabel(key, [], true)} is required`);
      }
    }
    for (const key of ['regular_price', 'sale_price', 'stock_quantity', 'weight'] as const) {
      const n = v[key];
      if (typeof n === 'number' && n < 0) V(key, 'error', 'negative_value', `${fieldLabel(key, [], true)} cannot be negative`);
    }
    if (typeof v.sale_price === 'number' && typeof v.regular_price === 'number' && v.sale_price >= v.regular_price)
      V('sale_price', 'warning', 'sale_gte_regular', 'Sale price should be lower than the regular price');
    if (v.sku && (skuCount.get(normSku(v.sku)) ?? 0) > 1) V('sku', 'error', 'duplicate_sku', `SKU "${v.sku}" is used more than once`);
    const bc = (v.barcode ?? '').trim();
    if (bc && (barcodeCount.get(bc) ?? 0) > 1) V('barcode', 'error', 'duplicate_barcode', `Barcode "${bc}" is used more than once`);
    if (v.image && !data.mediaIds.has(v.image)) V('image', 'error', 'missing_media', 'Variation image no longer exists');
    for (const r of opts.rules) {
      if (r.appliesTo !== 'variation') continue;
      const msg = checkRule(r, getVariationValue(v, r.field));
      if (msg) V(r.field, r.severity, 'custom_rule', r.message || `${fieldLabel(r.field, [], true)} ${msg}`);
    }
  }

  const byEntity = new Map<string, Issue[]>();
  const byCell = new Map<string, Issue[]>();
  let errorCount = 0;
  let warningCount = 0;
  for (const i of issues) {
    if (i.severity === 'error') errorCount++;
    else warningCount++;
    const e = byEntity.get(i.id);
    if (e) e.push(i);
    else byEntity.set(i.id, [i]);
    const ck = `${i.id}|${i.field}`;
    const c = byCell.get(ck);
    if (c) c.push(i);
    else byCell.set(ck, [i]);
  }
  return { issues, byEntity, byCell, errorCount, warningCount };
}

function checkRule(r: CustomRule, value: unknown): string | null {
  const empty = isEmptyValue(value);
  switch (r.op) {
    case 'required':
      return empty ? 'is required' : null;
    case 'min':
      return !empty && typeof value === 'number' && value < Number(r.value) ? `must be at least ${r.value}` : null;
    case 'max':
      return !empty && typeof value === 'number' && value > Number(r.value) ? `must be at most ${r.value}` : null;
    case 'minLength':
      return !empty && String(value).length < Number(r.value) ? `must be at least ${r.value} characters` : null;
    case 'maxLength':
      return !empty && String(value).length > Number(r.value) ? `must be at most ${r.value} characters` : null;
    case 'pattern': {
      if (empty) return null;
      try {
        return new RegExp(String(r.value)).test(String(value)) ? null : 'has an invalid format';
      } catch {
        return null;
      }
    }
    case 'oneOf': {
      if (empty) return null;
      const list = Array.isArray(r.value) ? r.value : String(r.value ?? '').split(',').map((s) => s.trim());
      return list.map((x) => x.toLowerCase()).includes(String(value).toLowerCase()) ? null : `must be one of: ${list.join(', ')}`;
    }
  }
  return null;
}

// ---------------------------------------------------------------------------
// Completion score
// ---------------------------------------------------------------------------

export interface ProductCompletion {
  score: number;
  missing: string[];
  errors: number;
  warnings: number;
  complete: boolean;
}

export interface CompletionResult {
  summary: CompletionSummary;
  perProduct: Map<string, ProductCompletion>;
}

export function computeCompletion(
  data: CatalogForValidation,
  cfg: CompletionConfig,
  validation: ValidationResult,
): CompletionResult {
  const categories = new Map(data.categories.map((c) => [c.id, c]));
  const varsByProduct = new Map<string, VariationRow[]>();
  for (const v of data.variations) {
    const a = varsByProduct.get(v.productId);
    if (a) a.push(v);
    else varsByProduct.set(v.productId, [v]);
  }
  const perProduct = new Map<string, ProductCompletion>();
  const missingCounts = new Map<string, number>();
  let sumScore = 0;
  let complete = 0;
  let productsWithErrors = 0;

  for (const p of data.products) {
    let total = 0;
    let filled = 0;
    const missing: string[] = [];
    for (const key of cfg.requiredFields) {
      if (key === 'regular_price' && (p.product_type === 'variable' || p.product_type === 'grouped')) continue;
      if (['weight', 'length', 'width', 'height', 'shipping_class'].includes(key) && (p.product_type === 'digital' || p.product_type === 'downloadable')) continue;
      const w = cfg.weights[key] ?? 1;
      total += w;
      if (productFieldFilled(p, key, categories)) filled += w;
      else {
        missing.push(key);
        missingCounts.set(key, (missingCounts.get(key) ?? 0) + 1);
      }
    }
    if (cfg.requiredAttributes.length) {
      const have = new Set(p.attributes.filter((a) => a.values.length).map((a) => a.name.toLowerCase()));
      for (const a of cfg.requiredAttributes) {
        total += 1;
        if (have.has(a.toLowerCase())) filled += 1;
        else {
          const k = `attribute:${a}`;
          missing.push(k);
          missingCounts.set(k, (missingCounts.get(k) ?? 0) + 1);
        }
      }
    }
    if (cfg.includeVariations && p.product_type === 'variable') {
      const vars = (varsByProduct.get(p.id) ?? []).filter((v) => v.enabled);
      total += 1; // has at least one variation
      if (vars.length) filled += 1;
      else {
        missing.push('variations');
        missingCounts.set('variations', (missingCounts.get('variations') ?? 0) + 1);
      }
      if (vars.length && cfg.variationRequiredFields.length) {
        // Variation completeness contributes one unit, proportional to filled variation fields
        let vt = 0;
        let vf = 0;
        for (const v of vars)
          for (const key of cfg.variationRequiredFields) {
            vt++;
            let val = getVariationValue(v, key);
            if (isEmptyValue(val) && ['weight', 'length', 'width', 'height', 'description'].includes(key)) val = getProductValue(p, key);
            if (key === 'image' && isEmptyValue(val)) val = p.featured_image;
            if (!isEmptyValue(val) && !v.invalid?.[key]) vf++;
          }
        total += 1;
        filled += vt ? vf / vt : 1;
        if (vf < vt) {
          missing.push('variation_fields');
          missingCounts.set('variation_fields', (missingCounts.get('variation_fields') ?? 0) + 1);
        }
      }
    }
    const issues = validation.byEntity.get(p.id) ?? [];
    let errors = issues.filter((i) => i.severity === 'error').length;
    const warnings = issues.length - errors;
    for (const v of varsByProduct.get(p.id) ?? []) errors += (validation.byEntity.get(v.id) ?? []).filter((i) => i.severity === 'error').length;
    const score = total ? filled / total : 1;
    const isComplete = missing.length === 0 && (!cfg.countErrorsAsIncomplete || errors === 0);
    if (errors > 0) productsWithErrors++;
    if (isComplete) complete++;
    // An otherwise-complete product that has errors is capped below 100%
    const effective = cfg.countErrorsAsIncomplete && errors > 0 ? Math.min(score, 0.99) : score;
    sumScore += effective;
    perProduct.set(p.id, { score: effective, missing, errors, warnings, complete: isComplete });
  }

  const n = data.products.length;
  const missing = [...missingCounts.entries()]
    .map(([field, count]) => ({ field, count, label: missingLabel(field, data.customFields) }))
    .sort((a, b) => b.count - a.count);
  const codeCounts = new Map<string, { count: number; severity: 'error' | 'warning' }>();
  for (const i of validation.issues) {
    if (i.code === 'required') continue;
    const c = codeCounts.get(i.code);
    if (c) c.count++;
    else codeCounts.set(i.code, { count: 1, severity: i.severity });
  }
  const issuesByCode = [...codeCounts.entries()]
    .map(([code, v]) => ({ code, label: ISSUE_LABELS[code] ?? code, count: v.count, severity: v.severity }))
    .sort((a, b) => (a.severity === b.severity ? b.count - a.count : a.severity === 'error' ? -1 : 1));

  return {
    perProduct,
    summary: {
      score: n ? Math.round((sumScore / n) * 1000) / 10 : 0,
      totalProducts: n,
      completeProducts: complete,
      incompleteProducts: n - complete,
      totalVariations: data.variations.length,
      errorCount: validation.errorCount,
      warningCount: validation.warningCount,
      productsWithErrors,
      missing,
      issuesByCode,
    },
  };
}

export function missingLabel(field: string, customFields: CustomFieldDef[] = []): string {
  if (field === 'variations') return 'Missing variations';
  if (field === 'variation_fields') return 'Incomplete variations';
  if (field.startsWith('attribute:')) return `Missing ${field.slice(10)} attribute`;
  const label = fieldLabel(field, customFields);
  const plural: Record<string, string> = {
    featured_image: 'Missing Images',
    regular_price: 'Missing Prices',
    description: 'Missing Descriptions',
    sku: 'Missing SKUs',
    name: 'Missing Product Names',
    category: 'Missing Categories',
  };
  return plural[field] ?? `Missing ${label}`;
}
