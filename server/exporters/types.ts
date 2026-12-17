// Export adapter contract. Each CMS exporter is an independent module that
// turns the CMS-agnostic catalog into platform rows; the engine then applies
// the user's saved mapping (rename / reorder / exclude / custom columns).

import type { Attribute, Category, Collection, CustomFieldDef, MediaAsset, ProductRow, VariationRow } from '../../shared/types';

export interface ExportCatalog {
  projectName: string;
  products: ProductRow[];
  variationsByProduct: Map<string, VariationRow[]>;
  categories: Map<string, Category>;
  attributes: Map<string, Attribute>;
  customFields: CustomFieldDef[];
  media: Map<string, MediaAsset>;
  collections: Collection[];
  productBySku: Map<string, ProductRow>;
  weightUnit: 'kg' | 'g' | 'lb' | 'oz';
  dimensionUnit: 'cm' | 'mm' | 'in' | 'm';
  defaultCurrency: string;
}

export interface ExportOptions {
  ordering: 'sheet' | 'manual' | 'name' | 'sku' | 'price' | 'created';
  includeVariations: boolean;
  onlyEnabledVariations: boolean;
  statusFilter: string[];
  collectionId: string | null;
  productIds: string[] | null;
  imageUrlMode: 'absolute' | 'filename' | 'base';
  imageBaseUrl: string;
  booleanFormat: 'platform' | 'TRUE/FALSE' | '1/0' | 'yes/no';
  priceDecimals: number;
  delimiter: ',' | ';' | '\t';
  attributeNameMap: Record<string, string>;
  targetWeightUnit: 'kg' | 'g' | 'lb' | 'oz';
  targetDimensionUnit: 'cm' | 'mm' | 'in' | 'm';
  defaultStatus: 'draft' | 'published';
  seoPlugin: 'yoast' | 'rankmath' | 'none';
  htmlDescriptions: boolean;
  includeCustomFields: boolean;
  includeInvalidRaw: boolean;
}

export const DEFAULT_EXPORT_OPTIONS: ExportOptions = {
  ordering: 'sheet',
  includeVariations: true,
  onlyEnabledVariations: true,
  statusFilter: [],
  collectionId: null,
  productIds: null,
  imageUrlMode: 'absolute',
  imageBaseUrl: '',
  booleanFormat: 'platform',
  priceDecimals: 2,
  delimiter: ',',
  attributeNameMap: {},
  targetWeightUnit: 'kg',
  targetDimensionUnit: 'cm',
  defaultStatus: 'draft',
  seoPlugin: 'yoast',
  htmlDescriptions: true,
  includeCustomFields: true,
  includeInvalidRaw: true,
};

export interface ColumnSpec {
  id: string;
  header: string;
  description?: string;
}

export interface ProfileColumn {
  /** exporter column id, "field:<key>", "cf:<id>", or "const:<text>" */
  source: string;
  header: string;
  include: boolean;
}

export interface ExportIssue {
  severity: 'error' | 'warning';
  productId?: string;
  variationId?: string;
  sku?: string;
  message: string;
}

export interface FailedRecord {
  productId: string;
  variationId?: string;
  sku: string;
  name: string;
  reason: string;
}

/** A platform row. Keys are column ids. __p/__v/__kind give mapping context. */
export type ExportRow = Record<string, unknown> & { __p: string; __v: string | null; __kind: 'product' | 'variation' | 'image' | 'child' };

export interface ExportBuildResult {
  rows: ExportRow[];
  /** Columns generated dynamically for this catalog (e.g. Attribute 3 name) */
  columns: ColumnSpec[];
  issues: ExportIssue[];
  failed: FailedRecord[];
  /** JSON exporters return a document instead of rows */
  document?: unknown;
  extraSheets?: { name: string; headers: string[]; rows: Record<string, unknown>[] }[];
}

export interface Exporter {
  id: string;
  label: string;
  format: 'csv' | 'xlsx' | 'json';
  description: string;
  /** Option overrides that make sense for this platform */
  defaults: Partial<ExportOptions>;
  /** Base columns (dynamic ones are appended during build) */
  baseColumns: ColumnSpec[];
  supportsMapping: boolean;
  build(catalog: ExportCatalog, options: ExportOptions, helpers: ExportHelpers): ExportBuildResult;
}

export interface ExportHelpers {
  imageUrl(mediaId: string | null): string;
  imagesOf(p: ProductRow): { id: string; url: string; alt: string }[];
  categoryPath(id: string | null): string[];
  money(n: number | null | undefined): string;
  number(n: number | null | undefined): string;
  weight(n: number | null | undefined): string;
  dimension(n: number | null | undefined): string;
  bool(v: boolean, platform: [string, string]): string;
  html(text: string): string;
  attrName(name: string): string;
  variationsOf(p: ProductRow): VariationRow[];
  attrValue(v: VariationRow, attributeId: string): string;
}
