// Built-in product templates (seeded as global templates).

import type { CustomRule } from './types';

export interface TemplateConfig {
  defaultProductType: string;
  /** Visible product columns in order (field keys, custom fields referenced as "cf:<Name>") */
  columns: string[];
  requiredFields: string[];
  variationRequiredFields: string[];
  requiredAttributes: string[];
  attributes: { name: string; values: string[]; variation: boolean }[];
  customFields: { name: string; fieldType: 'text' | 'longtext' | 'number' | 'integer' | 'boolean' | 'enum' | 'date' | 'url'; options?: string[] }[];
  rules: CustomRule[];
  weights?: Record<string, number>;
}

const BASE_COLUMNS = [
  'name', 'sku', 'product_type', 'regular_price', 'sale_price', 'stock_quantity', 'stock_status', 'category', 'subcategory',
  'brand', 'tags', 'featured_image', 'gallery_images', 'short_description', 'description', 'attributes', 'barcode',
  'cost_price', 'currency', 'tax_status', 'manage_stock', 'allow_backorders', 'weight', 'length', 'width', 'height',
  'shipping_class', 'image_alt', 'seo_title', 'seo_description', 'slug', 'status', 'visibility', 'published_at',
  'download_url', 'grouped_children',
];

const withCustom = (names: string[]) => {
  const idx = BASE_COLUMNS.indexOf('attributes') + 1;
  return [...BASE_COLUMNS.slice(0, idx), ...names.map((n) => `cf:${n}`), ...BASE_COLUMNS.slice(idx)];
};

let ruleSeq = 0;
const rule = (r: Omit<CustomRule, 'id'>): CustomRule => ({ id: `sys-${++ruleSeq}`, ...r });

export const SYSTEM_TEMPLATES: { name: string; description: string; category: string; config: TemplateConfig }[] = [
  {
    name: 'General Products',
    description: 'A flexible starting point for any kind of catalog.',
    category: 'general',
    config: {
      defaultProductType: 'simple',
      columns: BASE_COLUMNS,
      requiredFields: ['name', 'sku', 'regular_price', 'description', 'category', 'featured_image'],
      variationRequiredFields: ['sku', 'regular_price'],
      requiredAttributes: [],
      attributes: [],
      customFields: [],
      rules: [],
    },
  },
  {
    name: 'Clothing',
    description: 'Apparel with size and color variations.',
    category: 'clothing',
    config: {
      defaultProductType: 'variable',
      columns: withCustom(['Material', 'Care Instructions', 'Gender', 'Fit']),
      requiredFields: ['name', 'sku', 'brand', 'description', 'category', 'featured_image', 'cf:Material'],
      variationRequiredFields: ['sku', 'regular_price', 'stock_quantity'],
      requiredAttributes: ['Size', 'Color'],
      attributes: [
        { name: 'Size', values: ['XS', 'S', 'M', 'L', 'XL', 'XXL'], variation: true },
        { name: 'Color', values: ['Black', 'White', 'Red', 'Blue', 'Green', 'Grey'], variation: true },
      ],
      customFields: [
        { name: 'Material', fieldType: 'text' },
        { name: 'Care Instructions', fieldType: 'longtext' },
        { name: 'Gender', fieldType: 'enum', options: ['Men', 'Women', 'Unisex', 'Kids'] },
        { name: 'Fit', fieldType: 'enum', options: ['Slim', 'Regular', 'Relaxed', 'Oversized'] },
      ],
      rules: [],
    },
  },
  {
    name: 'Electronics',
    description: 'Devices and accessories with model numbers, warranty and GTINs.',
    category: 'electronics',
    config: {
      defaultProductType: 'simple',
      columns: withCustom(['Model Number', 'Warranty', 'Power Source', 'Connectivity']),
      requiredFields: ['name', 'sku', 'brand', 'regular_price', 'description', 'category', 'featured_image', 'barcode', 'weight', 'cf:Model Number'],
      variationRequiredFields: ['sku', 'regular_price'],
      requiredAttributes: [],
      attributes: [
        { name: 'Color', values: ['Black', 'White', 'Silver'], variation: true },
        { name: 'Storage', values: ['64GB', '128GB', '256GB', '512GB'], variation: true },
      ],
      customFields: [
        { name: 'Model Number', fieldType: 'text' },
        { name: 'Warranty', fieldType: 'text' },
        { name: 'Power Source', fieldType: 'enum', options: ['Battery', 'Mains', 'USB', 'Solar'] },
        { name: 'Connectivity', fieldType: 'text' },
      ],
      rules: [rule({ appliesTo: 'product', field: 'barcode', op: 'pattern', value: '^\\d{8,14}$', severity: 'error', message: 'Electronics require a numeric GTIN/UPC/EAN' })],
    },
  },
  {
    name: 'Furniture',
    description: 'Large items that need full dimensions and shipping classes.',
    category: 'furniture',
    config: {
      defaultProductType: 'simple',
      columns: withCustom(['Assembly Required', 'Room', 'Max Load (kg)']),
      requiredFields: ['name', 'sku', 'regular_price', 'description', 'category', 'featured_image', 'weight', 'length', 'width', 'height', 'shipping_class'],
      variationRequiredFields: ['sku', 'regular_price'],
      requiredAttributes: ['Material'],
      attributes: [
        { name: 'Material', values: ['Oak', 'Walnut', 'Pine', 'Metal', 'Fabric', 'Leather'], variation: false },
        { name: 'Finish', values: ['Natural', 'Black', 'White'], variation: true },
      ],
      customFields: [
        { name: 'Assembly Required', fieldType: 'boolean' },
        { name: 'Room', fieldType: 'enum', options: ['Living Room', 'Bedroom', 'Dining', 'Office', 'Outdoor'] },
        { name: 'Max Load (kg)', fieldType: 'number' },
      ],
      rules: [rule({ appliesTo: 'product', field: 'weight', op: 'min', value: 0.1, severity: 'warning', message: 'Furniture weight looks too low' })],
    },
  },
  {
    name: 'Beauty Products',
    description: 'Cosmetics and skincare with ingredients and volumes.',
    category: 'beauty',
    config: {
      defaultProductType: 'simple',
      columns: withCustom(['Ingredients', 'Skin Type', 'Volume', 'Cruelty Free']),
      requiredFields: ['name', 'sku', 'brand', 'regular_price', 'description', 'category', 'featured_image', 'cf:Ingredients'],
      variationRequiredFields: ['sku', 'regular_price'],
      requiredAttributes: [],
      attributes: [
        { name: 'Size', values: ['30ml', '50ml', '100ml'], variation: true },
        { name: 'Shade', values: [], variation: true },
      ],
      customFields: [
        { name: 'Ingredients', fieldType: 'longtext' },
        { name: 'Skin Type', fieldType: 'enum', options: ['All', 'Dry', 'Oily', 'Combination', 'Sensitive'] },
        { name: 'Volume', fieldType: 'text' },
        { name: 'Cruelty Free', fieldType: 'boolean' },
      ],
      rules: [],
    },
  },
  {
    name: 'Jewelry',
    description: 'Rings, necklaces and watches with metal, stone and certification.',
    category: 'jewelry',
    config: {
      defaultProductType: 'variable',
      columns: withCustom(['Metal Purity', 'Carat Weight', 'Certification']),
      requiredFields: ['name', 'sku', 'description', 'category', 'featured_image', 'cf:Metal Purity'],
      variationRequiredFields: ['sku', 'regular_price', 'stock_quantity'],
      requiredAttributes: ['Metal'],
      attributes: [
        { name: 'Metal', values: ['Gold', 'White Gold', 'Rose Gold', 'Silver', 'Platinum'], variation: true },
        { name: 'Ring Size', values: ['5', '6', '7', '8', '9'], variation: true },
        { name: 'Stone', values: ['Diamond', 'Sapphire', 'Ruby', 'Emerald', 'None'], variation: false },
      ],
      customFields: [
        { name: 'Metal Purity', fieldType: 'text' },
        { name: 'Carat Weight', fieldType: 'number' },
        { name: 'Certification', fieldType: 'text' },
      ],
      rules: [],
    },
  },
  {
    name: 'Food Products',
    description: 'Groceries with ingredients, allergens and shelf life.',
    category: 'food',
    config: {
      defaultProductType: 'simple',
      columns: withCustom(['Ingredients', 'Allergens', 'Nutrition Facts', 'Shelf Life (days)', 'Storage', 'Net Weight']),
      requiredFields: ['name', 'sku', 'regular_price', 'description', 'category', 'featured_image', 'weight', 'cf:Ingredients', 'cf:Allergens'],
      variationRequiredFields: ['sku', 'regular_price'],
      requiredAttributes: [],
      attributes: [{ name: 'Pack Size', values: ['Single', '6-Pack', '12-Pack'], variation: true }],
      customFields: [
        { name: 'Ingredients', fieldType: 'longtext' },
        { name: 'Allergens', fieldType: 'text' },
        { name: 'Nutrition Facts', fieldType: 'longtext' },
        { name: 'Shelf Life (days)', fieldType: 'integer' },
        { name: 'Storage', fieldType: 'enum', options: ['Ambient', 'Chilled', 'Frozen'] },
        { name: 'Net Weight', fieldType: 'text' },
      ],
      rules: [],
    },
  },
];
