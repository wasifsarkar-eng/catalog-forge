// Field registry: the single source of truth for product / variation fields,
// how they are parsed from user input (typing, paste, import), formatted for
// display, and stored. Used by the grid, validation, import and the API.

import type { CustomFieldDef, ProductRow, VariationRow } from './types';

export type FieldType =
  | 'text'
  | 'longtext'
  | 'number'
  | 'integer'
  | 'money'
  | 'enum'
  | 'boolean'
  | 'date'
  | 'url'
  | 'tags'
  | 'category'
  | 'subcategory'
  | 'image'
  | 'images'
  | 'attributes'
  | 'skulist';

export interface FieldOption {
  value: string;
  label: string;
  aliases?: string[];
}

export interface FieldDef {
  key: string;
  label: string;
  group: string;
  type: FieldType;
  options?: FieldOption[];
  aliases?: string[];
  width: number;
  description?: string;
  /** Cannot be edited directly in the grid */
  readOnly?: boolean;
  /** Fields that are always required regardless of template */
  alwaysRequired?: boolean;
}

export const PRODUCT_TYPES: FieldOption[] = [
  { value: 'simple', label: 'Simple', aliases: ['standard', 'physical', 'single'] },
  { value: 'variable', label: 'Variable', aliases: ['variant', 'variants', 'configurable', 'with variations'] },
  { value: 'grouped', label: 'Grouped', aliases: ['group', 'bundle'] },
  { value: 'digital', label: 'Digital', aliases: ['virtual', 'service'] },
  { value: 'downloadable', label: 'Downloadable', aliases: ['download'] },
];

const STOCK_STATUS: FieldOption[] = [
  { value: 'instock', label: 'In stock', aliases: ['in stock', 'in_stock', 'available', 'yes', '1', 'true'] },
  { value: 'outofstock', label: 'Out of stock', aliases: ['out of stock', 'out_of_stock', 'sold out', 'no', '0', 'false'] },
  { value: 'onbackorder', label: 'On backorder', aliases: ['backorder', 'on backorder', 'on_backorder', 'preorder'] },
];

const TAX_STATUS: FieldOption[] = [
  { value: 'taxable', label: 'Taxable', aliases: ['yes', 'true', '1', 'tax'] },
  { value: 'shipping', label: 'Shipping only', aliases: ['shipping only'] },
  { value: 'none', label: 'None', aliases: ['no', 'false', '0', 'exempt', 'non-taxable'] },
];

const BACKORDERS: FieldOption[] = [
  { value: 'no', label: 'Do not allow', aliases: ['false', '0', 'deny', 'no'] },
  { value: 'notify', label: 'Allow, notify customer', aliases: ['notify'] },
  { value: 'yes', label: 'Allow', aliases: ['true', '1', 'continue', 'allow', 'yes'] },
];

const STATUS: FieldOption[] = [
  { value: 'draft', label: 'Draft' },
  { value: 'published', label: 'Published', aliases: ['active', 'publish', 'live', 'enabled'] },
  { value: 'pending', label: 'Pending review', aliases: ['pending'] },
  { value: 'private', label: 'Private', aliases: ['archived', 'hidden', 'disabled'] },
];

const VISIBILITY: FieldOption[] = [
  { value: 'visible', label: 'Catalog & search', aliases: ['catalog & search', 'catalog and search', 'public', 'shop and search'] },
  { value: 'catalog', label: 'Catalog only', aliases: ['shop only', 'catalog only'] },
  { value: 'search', label: 'Search only', aliases: ['search only'] },
  { value: 'hidden', label: 'Hidden', aliases: ['not visible', 'none'] },
];

export const PRODUCT_FIELDS: FieldDef[] = [
  // Basic information
  { key: 'name', label: 'Product Name', group: 'Basic Information', type: 'text', width: 220, aliases: ['title', 'product title', 'name', 'product'], alwaysRequired: true },
  { key: 'sku', label: 'SKU', group: 'Basic Information', type: 'text', width: 130, aliases: ['sku', 'item number', 'product code', 'variant sku', 'article number', 'item code'] },
  { key: 'product_type', label: 'Product Type', group: 'Basic Information', type: 'enum', options: PRODUCT_TYPES, width: 110, aliases: ['type'] },
  { key: 'short_description', label: 'Short Description', group: 'Basic Information', type: 'longtext', width: 220, aliases: ['summary', 'excerpt', 'short desc'] },
  { key: 'description', label: 'Full Description', group: 'Basic Information', type: 'longtext', width: 260, aliases: ['description', 'body', 'body (html)', 'long description', 'details'] },
  { key: 'brand', label: 'Brand', group: 'Basic Information', type: 'text', width: 120, aliases: ['vendor', 'manufacturer', 'brand name'] },
  { key: 'category', label: 'Category', group: 'Basic Information', type: 'category', width: 150, aliases: ['categories', 'department', 'product category'] },
  { key: 'subcategory', label: 'Subcategory', group: 'Basic Information', type: 'subcategory', width: 150, aliases: ['sub category', 'sub-category'] },
  { key: 'tags', label: 'Tags', group: 'Basic Information', type: 'tags', width: 160, aliases: ['keywords', 'labels'] },
  { key: 'barcode', label: 'Barcode / GTIN', group: 'Basic Information', type: 'text', width: 140, aliases: ['gtin', 'upc', 'ean', 'isbn', 'barcode', 'gtin/upc/ean'] },
  // Pricing
  { key: 'regular_price', label: 'Regular Price', group: 'Pricing', type: 'money', width: 110, aliases: ['price', 'regular price', 'list price', 'msrp', 'retail price'] },
  { key: 'sale_price', label: 'Sale Price', group: 'Pricing', type: 'money', width: 100, aliases: ['sale', 'special price', 'discount price', 'offer price'] },
  { key: 'cost_price', label: 'Cost Price', group: 'Pricing', type: 'money', width: 100, aliases: ['cost', 'cost per item', 'unit cost', 'purchase price'] },
  { key: 'currency', label: 'Currency', group: 'Pricing', type: 'text', width: 80, aliases: ['currency code'] },
  { key: 'tax_status', label: 'Tax Status', group: 'Pricing', type: 'enum', options: TAX_STATUS, width: 110, aliases: ['taxable', 'tax'] },
  // Inventory
  { key: 'stock_quantity', label: 'Stock Quantity', group: 'Inventory', type: 'integer', width: 110, aliases: ['stock', 'qty', 'quantity', 'inventory', 'inventory qty', 'on hand'] },
  { key: 'stock_status', label: 'Stock Status', group: 'Inventory', type: 'enum', options: STOCK_STATUS, width: 120, aliases: ['in stock?', 'availability'] },
  { key: 'manage_stock', label: 'Manage Stock', group: 'Inventory', type: 'boolean', width: 100, aliases: ['track inventory', 'manage inventory', 'track stock'] },
  { key: 'allow_backorders', label: 'Allow Backorders', group: 'Inventory', type: 'enum', options: BACKORDERS, width: 130, aliases: ['backorders', 'backorders allowed?'] },
  // Shipping
  { key: 'weight', label: 'Weight', group: 'Shipping', type: 'number', width: 80, aliases: ['weight', 'weight (kg)', 'shipping weight'] },
  { key: 'length', label: 'Length', group: 'Shipping', type: 'number', width: 80, aliases: ['length (cm)', 'depth'] },
  { key: 'width', label: 'Width', group: 'Shipping', type: 'number', width: 80, aliases: ['width (cm)'] },
  { key: 'height', label: 'Height', group: 'Shipping', type: 'number', width: 80, aliases: ['height (cm)'] },
  { key: 'shipping_class', label: 'Shipping Class', group: 'Shipping', type: 'text', width: 120, aliases: ['shipping profile'] },
  // Images
  { key: 'featured_image', label: 'Featured Image', group: 'Images', type: 'image', width: 120, aliases: ['image', 'main image', 'image src', 'image url', 'featured image', 'base image', 'thumbnail'] },
  { key: 'gallery_images', label: 'Gallery Images', group: 'Images', type: 'images', width: 160, aliases: ['images', 'gallery', 'additional images', 'more images'] },
  { key: 'image_alt', label: 'Image Alt Text', group: 'Images', type: 'text', width: 150, aliases: ['alt text', 'image alt', 'image alt text'] },
  // Attributes
  { key: 'attributes', label: 'Attributes', group: 'Attributes', type: 'attributes', width: 240, aliases: ['attributes', 'options', 'specs'], description: 'Format: Size: S, M, L; Color: Black, White' },
  // SEO
  { key: 'seo_title', label: 'SEO Title', group: 'SEO', type: 'text', width: 180, aliases: ['meta title', 'page title', 'seo title'] },
  { key: 'seo_description', label: 'SEO Description', group: 'SEO', type: 'longtext', width: 220, aliases: ['meta description', 'seo description'] },
  { key: 'slug', label: 'URL Slug', group: 'SEO', type: 'text', width: 160, aliases: ['handle', 'url key', 'permalink', 'url_key', 'slug'] },
  // Additional
  { key: 'status', label: 'Product Status', group: 'Additional', type: 'enum', options: STATUS, width: 110, aliases: ['status', 'published'] },
  { key: 'visibility', label: 'Visibility', group: 'Additional', type: 'enum', options: VISIBILITY, width: 130, aliases: ['catalog visibility', 'visibility in catalog'] },
  { key: 'published_at', label: 'Published Date', group: 'Additional', type: 'date', width: 120, aliases: ['publish date', 'published on', 'date'] },
  { key: 'download_url', label: 'Download URL', group: 'Additional', type: 'url', width: 180, aliases: ['download', 'file url', 'download 1 url'] },
  { key: 'grouped_children', label: 'Grouped Products (SKUs)', group: 'Additional', type: 'skulist', width: 180, aliases: ['grouped products', 'children', 'bundle items'] },
];

export const VARIATION_FIELDS: FieldDef[] = [
  { key: 'parent_sku', label: 'Parent SKU', group: 'Variation', type: 'text', width: 130, readOnly: true },
  { key: 'parent_name', label: 'Parent Product', group: 'Variation', type: 'text', width: 200, readOnly: true },
  { key: 'enabled', label: 'Enabled', group: 'Variation', type: 'boolean', width: 80 },
  { key: 'sku', label: 'Variation SKU', group: 'Variation', type: 'text', width: 160, aliases: ['variant sku', 'variation sku', 'sku'] },
  { key: 'regular_price', label: 'Regular Price', group: 'Pricing', type: 'money', width: 110, aliases: ['price', 'variant price'] },
  { key: 'sale_price', label: 'Sale Price', group: 'Pricing', type: 'money', width: 100 },
  { key: 'stock_quantity', label: 'Stock', group: 'Inventory', type: 'integer', width: 90, aliases: ['qty', 'quantity'] },
  { key: 'stock_status', label: 'Stock Status', group: 'Inventory', type: 'enum', options: STOCK_STATUS, width: 120 },
  { key: 'image', label: 'Variation Image', group: 'Images', type: 'image', width: 120, aliases: ['variant image', 'image'] },
  { key: 'weight', label: 'Weight', group: 'Shipping', type: 'number', width: 80 },
  { key: 'length', label: 'Length', group: 'Shipping', type: 'number', width: 80 },
  { key: 'width', label: 'Width', group: 'Shipping', type: 'number', width: 80 },
  { key: 'height', label: 'Height', group: 'Shipping', type: 'number', width: 80 },
  { key: 'barcode', label: 'Barcode', group: 'Basic Information', type: 'text', width: 140, aliases: ['gtin', 'upc', 'ean'] },
  { key: 'description', label: 'Description', group: 'Basic Information', type: 'longtext', width: 200 },
];

export const PRODUCT_FIELD_MAP = new Map(PRODUCT_FIELDS.map((f) => [f.key, f]));
export const VARIATION_FIELD_MAP = new Map(VARIATION_FIELDS.map((f) => [f.key, f]));

/** Scalar product fields stored directly as DB columns. */
export const PRODUCT_SCALAR_COLUMNS = [
  'product_type', 'name', 'sku', 'short_description', 'description', 'brand', 'category_id', 'barcode',
  'regular_price', 'sale_price', 'cost_price', 'currency', 'tax_status', 'stock_quantity', 'stock_status',
  'manage_stock', 'allow_backorders', 'weight', 'length', 'width', 'height', 'shipping_class', 'image_alt',
  'seo_title', 'seo_description', 'slug', 'status', 'visibility', 'published_at', 'download_url',
] as const;

export const VARIATION_SCALAR_COLUMNS = [
  'sku', 'enabled', 'regular_price', 'sale_price', 'stock_quantity', 'stock_status', 'image',
  'weight', 'length', 'width', 'height', 'barcode', 'description',
] as const;

export const NUMERIC_TYPES: FieldType[] = ['number', 'integer', 'money'];

export function customFieldDef(cf: CustomFieldDef): FieldDef {
  const typeMap: Record<CustomFieldDef['fieldType'], FieldType> = {
    text: 'text', longtext: 'longtext', number: 'number', integer: 'integer', boolean: 'boolean', enum: 'enum', date: 'date', url: 'url',
  };
  return {
    key: `cf:${cf.id}`,
    label: cf.name,
    group: 'Custom Fields',
    type: typeMap[cf.fieldType] ?? 'text',
    options: cf.fieldType === 'enum' ? cf.options.map((o) => ({ value: o, label: o })) : undefined,
    width: cf.fieldType === 'longtext' ? 220 : 140,
    aliases: [cf.name.toLowerCase()],
  };
}

// ---------------------------------------------------------------------------
// Parsing user input
// ---------------------------------------------------------------------------

export interface ParseResult {
  value: unknown;
  /** Present when the raw input could not be converted; preserved for the user. */
  invalid?: string;
}

const CURRENCY_CHARS = /[$€£¥₹₩₽₺₦₫₱฿]|\b(USD|EUR|GBP|CAD|AUD|PKR|INR|JPY)\b/gi;

export function parseNumber(raw: string, integer = false): ParseResult {
  let s = raw.trim();
  if (s === '') return { value: null };
  s = s.replace(CURRENCY_CHARS, '').replace(/\s+/g, '');
  // 1,299.99 → 1299.99 (only when commas are clearly thousands separators)
  if (/^-?\d{1,3}(,\d{3})+(\.\d+)?$/.test(s)) s = s.replace(/,/g, '');
  if (!/^-?(\d+\.?\d*|\.\d+)$/.test(s)) return { value: null, invalid: raw.trim() };
  const n = Number(s);
  if (!Number.isFinite(n)) return { value: null, invalid: raw.trim() };
  if (integer && !Number.isInteger(n)) return { value: null, invalid: raw.trim() };
  return { value: n };
}

const TRUE_WORDS = new Set(['true', 'yes', 'y', '1', 'on', 'x', '✓', 'enabled']);
const FALSE_WORDS = new Set(['false', 'no', 'n', '0', 'off', 'disabled']);

export function parseBoolean(raw: unknown): ParseResult {
  if (typeof raw === 'boolean') return { value: raw };
  if (raw === null || raw === undefined) return { value: null };
  const s = String(raw).trim().toLowerCase();
  if (s === '') return { value: null };
  if (TRUE_WORDS.has(s)) return { value: true };
  if (FALSE_WORDS.has(s)) return { value: false };
  return { value: null, invalid: String(raw).trim() };
}

export function parseEnum(raw: string, options: FieldOption[]): ParseResult {
  const s = raw.trim();
  if (s === '') return { value: '' };
  const lower = s.toLowerCase();
  for (const o of options) {
    if (o.value.toLowerCase() === lower || o.label.toLowerCase() === lower) return { value: o.value };
  }
  for (const o of options) {
    if (o.aliases?.some((a) => a.toLowerCase() === lower)) return { value: o.value };
  }
  return { value: '', invalid: s };
}

export function parseDate(raw: string): ParseResult {
  const s = raw.trim();
  if (s === '') return { value: '' };
  // Excel serial dates (e.g. 45231)
  if (/^\d{5}(\.\d+)?$/.test(s)) {
    const d = new Date(Math.round((Number(s) - 25569) * 86400 * 1000));
    if (!Number.isNaN(d.getTime())) return { value: d.toISOString().slice(0, 10) };
  }
  let m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})(?:[T ](\d{1,2}):(\d{2})(?::(\d{2}))?)?/);
  if (m) {
    const [, y, mo, d] = m;
    const iso = `${y}-${mo.padStart(2, '0')}-${d.padStart(2, '0')}`;
    if (validYmd(+y, +mo, +d)) return { value: iso };
  }
  m = s.match(/^(\d{1,2})[/.](\d{1,2})[/.](\d{4})$/);
  if (m) {
    // Ambiguous d/m vs m/d: prefer day-first when first part > 12, otherwise month-first (Excel US default)
    let [, a, b, y] = m;
    let mo = +a, d = +b;
    if (+a > 12) { d = +a; mo = +b; }
    if (validYmd(+y, mo, d)) return { value: `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}` };
  }
  const t = Date.parse(s);
  if (!Number.isNaN(t)) return { value: new Date(t).toISOString().slice(0, 10) };
  return { value: '', invalid: s };
}

function validYmd(y: number, m: number, d: number) {
  if (m < 1 || m > 12 || d < 1 || d > 31 || y < 1900 || y > 2200) return false;
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

export function splitList(raw: string): string[] {
  // Accept comma, semicolon, pipe or newline separated lists.
  const sep = raw.includes('|') ? /\|/ : raw.includes(';') ? /;/ : raw.includes('\n') ? /\n/ : /,/;
  const out: string[] = [];
  const seen = new Set<string>();
  for (const part of raw.split(sep)) {
    const v = part.trim();
    if (!v) continue;
    const k = v.toLowerCase();
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(v);
  }
  return out;
}

/**
 * Parse a user-supplied value for a field. Relational field types (category,
 * image, attributes...) are passed through as normalized text/arrays and
 * resolved by the server.
 */
export function parseFieldInput(def: FieldDef, input: unknown): ParseResult {
  if (input === undefined) return { value: null };
  switch (def.type) {
    case 'number':
    case 'money':
    case 'integer': {
      if (typeof input === 'number') {
        if (!Number.isFinite(input)) return { value: null, invalid: String(input) };
        if (def.type === 'integer' && !Number.isInteger(input)) return { value: null, invalid: String(input) };
        return { value: input };
      }
      if (input === null) return { value: null };
      return parseNumber(String(input), def.type === 'integer');
    }
    case 'boolean':
      return parseBoolean(input);
    case 'enum':
      return parseEnum(input == null ? '' : String(input), def.options ?? []);
    case 'date':
      return parseDate(input == null ? '' : String(input));
    case 'tags':
    case 'images':
    case 'skulist': {
      if (Array.isArray(input)) return { value: input.map((x) => String(x).trim()).filter(Boolean) };
      return { value: input == null ? [] : splitList(String(input)) };
    }
    case 'image':
      if (input === null) return { value: null };
      return { value: String(input).trim() || null };
    case 'attributes':
      return { value: input };
    case 'url': {
      const s = input == null ? '' : String(input).trim();
      if (s && !/^https?:\/\/\S+$/i.test(s)) return { value: '', invalid: s };
      return { value: s };
    }
    default:
      return { value: input == null ? '' : String(input).replace(/\r\n/g, '\n') };
  }
}

// ---------------------------------------------------------------------------
// Value helpers
// ---------------------------------------------------------------------------

export function isEmptyValue(v: unknown): boolean {
  if (v === null || v === undefined) return true;
  if (typeof v === 'string') return v.trim() === '';
  if (Array.isArray(v)) return v.length === 0;
  return false;
}

export function optionLabel(def: FieldDef, value: unknown): string {
  if (value === null || value === undefined || value === '') return '';
  const o = def.options?.find((x) => x.value === value);
  return o ? o.label : String(value);
}

export function formatNumber(v: number | null | undefined, type: FieldType): string {
  if (v === null || v === undefined) return '';
  if (type === 'money') return v.toFixed(2);
  return String(v);
}

/** Read a product field value (canonical), including custom fields. */
export function getProductValue(p: ProductRow, key: string): unknown {
  if (key.startsWith('cf:')) return p.custom?.[key.slice(3)] ?? null;
  return (p as unknown as Record<string, unknown>)[key];
}

export function getVariationValue(v: VariationRow, key: string): unknown {
  if (key.startsWith('attr:')) return v.attrs?.[key.slice(5)] ?? '';
  return (v as unknown as Record<string, unknown>)[key];
}

/** Stable comparison key for compare-and-swap conflict detection. */
export function canonicalKey(value: unknown, invalid?: string): string {
  if (invalid !== undefined && invalid !== null && invalid !== '') return 'raw:' + invalid;
  if (value === null || value === undefined || value === '') return '∅';
  if (Array.isArray(value)) return value.length ? JSON.stringify(value) : '∅';
  if (typeof value === 'number') return 'n:' + Number(value);
  if (typeof value === 'object') return JSON.stringify(value);
  return 's:' + String(value);
}

/** Compare-and-swap key for a field (handles structured attribute lists). */
export function casKey(field: string, value: unknown, invalid?: string): string {
  if (field === 'attributes' && Array.isArray(value) && !invalid) {
    if (!value.length) return '∅';
    return JSON.stringify(
      (value as { attributeId: string; values: string[]; variation?: boolean; visible?: boolean }[]).map((a) => [
        a.attributeId,
        a.values,
        !!a.variation,
        a.visible !== false,
      ]),
    );
  }
  return canonicalKey(value, invalid);
}

export function slugify(s: string): string {
  return s
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 200);
}

export function emptyProduct(id: string, overrides: Partial<ProductRow> = {}): ProductRow {
  return {
    id,
    version: 0,
    sheetPosition: 0,
    manualPosition: 0,
    product_type: 'simple',
    name: '',
    sku: '',
    short_description: '',
    description: '',
    brand: '',
    category_id: null,
    barcode: '',
    regular_price: null,
    sale_price: null,
    cost_price: null,
    currency: '',
    tax_status: '',
    stock_quantity: null,
    stock_status: '',
    manage_stock: null,
    allow_backorders: '',
    weight: null,
    length: null,
    width: null,
    height: null,
    shipping_class: '',
    image_alt: '',
    seo_title: '',
    seo_description: '',
    slug: '',
    status: '',
    visibility: '',
    published_at: '',
    download_url: '',
    tags: [],
    featured_image: null,
    gallery_images: [],
    attributes: [],
    grouped_children: [],
    custom: {},
    invalid: {},
    ...overrides,
  };
}

export function emptyVariation(id: string, productId: string, overrides: Partial<VariationRow> = {}): VariationRow {
  return {
    id,
    productId,
    version: 0,
    position: 0,
    sku: '',
    enabled: true,
    regular_price: null,
    sale_price: null,
    stock_quantity: null,
    stock_status: '',
    image: null,
    weight: null,
    length: null,
    width: null,
    height: null,
    barcode: '',
    description: '',
    attrs: {},
    invalid: {},
    ...overrides,
  };
}

/** Find the best-matching field key for an import header. */
export function matchHeaderToField(header: string, fields: FieldDef[]): string | null {
  const h = header.trim().toLowerCase().replace(/[_*]+/g, ' ').replace(/\s+/g, ' ');
  if (!h) return null;
  for (const f of fields) if (f.label.toLowerCase() === h || f.key === h.replace(/ /g, '_')) return f.key;
  for (const f of fields) if (f.aliases?.includes(h)) return f.key;
  return null;
}
