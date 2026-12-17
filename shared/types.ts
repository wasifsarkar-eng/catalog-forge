// Shared domain types used by both the API server and the web client.
// The internal product model is CMS-agnostic; exporters translate it.

export type GlobalRole = 'super_admin' | 'admin' | 'client';
export type OrgRole = 'owner' | 'member' | 'viewer';

export type ProductType = 'simple' | 'variable' | 'grouped' | 'digital' | 'downloadable';

export interface ProductAttr {
  attributeId: string;
  name: string;
  values: string[];
  variation: boolean;
  visible: boolean;
}

export interface ProductRow {
  id: string;
  version: number;
  sheetPosition: number;
  manualPosition: number;
  product_type: ProductType | string;
  name: string;
  sku: string;
  short_description: string;
  description: string;
  brand: string;
  category_id: string | null;
  barcode: string;
  regular_price: number | null;
  sale_price: number | null;
  cost_price: number | null;
  currency: string;
  tax_status: string;
  stock_quantity: number | null;
  stock_status: string;
  manage_stock: boolean | null;
  allow_backorders: string;
  weight: number | null;
  length: number | null;
  width: number | null;
  height: number | null;
  shipping_class: string;
  image_alt: string;
  seo_title: string;
  seo_description: string;
  slug: string;
  status: string;
  visibility: string;
  published_at: string;
  download_url: string;
  tags: string[];
  featured_image: string | null;
  gallery_images: string[];
  attributes: ProductAttr[];
  grouped_children: string[];
  custom: Record<string, unknown>;
  /** Raw user input that could not be parsed into the typed column. Never discarded. */
  invalid: Record<string, string>;
  createdAt?: string;
  updatedAt?: string;
}

export interface VariationRow {
  id: string;
  productId: string;
  version: number;
  position: number;
  sku: string;
  enabled: boolean;
  regular_price: number | null;
  sale_price: number | null;
  stock_quantity: number | null;
  stock_status: string;
  image: string | null;
  weight: number | null;
  length: number | null;
  width: number | null;
  height: number | null;
  barcode: string;
  description: string;
  /** attributeId -> value */
  attrs: Record<string, string>;
  invalid: Record<string, string>;
}

export interface Category {
  id: string;
  parentId: string | null;
  name: string;
  slug: string;
  position: number;
}

export interface Attribute {
  id: string;
  name: string;
  slug: string;
  isGlobal: boolean;
  position: number;
  terms: string[];
}

export interface CustomFieldDef {
  id: string;
  name: string;
  fieldType: 'text' | 'longtext' | 'number' | 'integer' | 'boolean' | 'enum' | 'date' | 'url';
  options: string[];
  position: number;
}

export interface Collection {
  id: string;
  name: string;
  description: string;
  position: number;
  productIds: string[];
}

export type MediaStatus = 'pending' | 'processing' | 'ready' | 'failed';

export interface MediaAsset {
  id: string;
  filename: string;
  originalPath: string;
  mime: string;
  size: number;
  width: number | null;
  height: number | null;
  sha256: string | null;
  status: MediaStatus;
  error: string | null;
  duplicateOf: string | null;
  externalUrl: string | null;
  thumbUrl: string | null;
  previewUrl: string | null;
  publicUrl: string | null;
  createdAt: string;
}

export type IssueSeverity = 'error' | 'warning';

export interface Issue {
  entity: 'product' | 'variation';
  id: string;
  /** Field key, or '_row' for row-level issues */
  field: string;
  severity: IssueSeverity;
  code: string;
  message: string;
}

export interface CustomRule {
  id: string;
  appliesTo: 'product' | 'variation';
  field: string;
  op: 'required' | 'min' | 'max' | 'minLength' | 'maxLength' | 'pattern' | 'oneOf';
  value?: string | number | string[];
  severity: IssueSeverity;
  message?: string;
  /** Optional: restrict rule to these product types */
  productTypes?: string[];
}

export interface CompletionConfig {
  requiredFields: string[];
  variationRequiredFields: string[];
  requiredAttributes: string[];
  weights: Record<string, number>;
  countErrorsAsIncomplete: boolean;
  includeVariations: boolean;
}

export interface ImageMatchingConfig {
  patterns: string[];
  caseSensitive: boolean;
  matchBarcode: boolean;
  matchVariations: boolean;
  matchFolders: boolean;
  firstAsFeatured: boolean;
}

export interface ColumnLayoutEntry {
  key: string;
  label?: string;
  hidden?: boolean;
}

export interface ProjectSettings {
  columns?: Record<string, ColumnLayoutEntry[]>; // per view key
  completion?: Partial<CompletionConfig>;
  rules?: CustomRule[];
  imageMatching?: Partial<ImageMatchingConfig>;
  weightUnit?: 'kg' | 'g' | 'lb' | 'oz';
  dimensionUnit?: 'cm' | 'mm' | 'in' | 'm';
  defaultCurrency?: string;
  exportOrdering?: 'sheet' | 'manual' | 'name' | 'sku' | 'price' | 'created';
  defaultProductType?: string;
}

export interface CatalogPayload {
  project: ProjectInfo;
  products: ProductRow[];
  variations: VariationRow[];
  categories: Category[];
  attributes: Attribute[];
  customFields: CustomFieldDef[];
  collections: Collection[];
  media: MediaAsset[];
  commentIndex: CommentIndexEntry[];
  cursor: number;
}

export interface CommentIndexEntry {
  productId: string | null;
  variationId: string | null;
  field: string | null;
  open: number;
  total: number;
}

export interface ProjectPermissions {
  view: boolean;
  edit: boolean;
  review: boolean;
  export: boolean;
  manage: boolean;
  isStaff: boolean;
  editLockedReason: string | null;
}

export interface ProjectInfo {
  id: string;
  orgId: string;
  orgName: string;
  name: string;
  description: string;
  status: string;
  exportStatus: string;
  templateId: string | null;
  templateName: string | null;
  settings: ProjectSettings;
  completionScore: number;
  completion: CompletionSummary | Record<string, never>;
  productCount: number;
  variationCount: number;
  imageCount: number;
  createdAt: string;
  updatedAt: string;
  lastActivityAt: string;
  assignees: { id: string; name: string; email: string }[];
  permissions: ProjectPermissions;
}

export interface CompletionSummary {
  score: number;
  totalProducts: number;
  completeProducts: number;
  incompleteProducts: number;
  totalVariations: number;
  errorCount: number;
  warningCount: number;
  productsWithErrors: number;
  missing: { field: string; label: string; count: number }[];
  issuesByCode: { code: string; label: string; count: number; severity: IssueSeverity }[];
}
