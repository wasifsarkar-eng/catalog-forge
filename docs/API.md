# REST API

Base path `/api`. JSON in/out. Authentication is a session cookie (`cf_sid`) set by
`/auth/login` or `/auth/register`.

**Every non-GET request must include the header `X-Requested-With: CatalogForge`**
(CSRF protection). Errors return `{ "error": string, "code": string, "details"?: any }`
with an appropriate HTTP status. Projects the caller cannot access return `404`.

## Auth

| Method | Path | Body / notes |
| --- | --- | --- |
| POST | `/auth/register` | `{ name, email, password, organizationName }` — creates a client org (owner) and signs in |
| POST | `/auth/login` | `{ email, password }` (throttled after 8 failures) |
| POST | `/auth/logout` | |
| GET | `/auth/me` | `{ user: { id, email, name, role, memberships[], emailNotifications } \| null }` |
| PATCH | `/auth/me` | `{ name?, emailNotifications?, currentPassword?, newPassword? }` |

## Organizations

| Method | Path | Notes |
| --- | --- | --- |
| GET | `/orgs/:orgId/members` | members of an org you belong to |
| POST | `/orgs/:orgId/members` | owner only. `{ email, name, role: owner\|member\|viewer, canExport, password? }` |
| PATCH | `/orgs/:orgId/members/:userId` | `{ role?, canExport? }` |
| DELETE | `/orgs/:orgId/members/:userId` | the last owner cannot be removed |
| PATCH | `/orgs/:orgId` | `{ name }` |

## Projects

| Method | Path | Notes |
| --- | --- | --- |
| GET | `/dashboard` | aggregate stats + recent activity for visible projects |
| GET | `/projects?status=a,b&q=&orgId=&assigned=me&archived=true` | list |
| POST | `/projects` | `{ orgId, name, description?, templateId? }` |
| GET | `/projects/:id` | `{ project }` incl. `permissions` (view/edit/review/export/manage, editLockedReason) |
| PATCH | `/projects/:id` | `{ name?, description?, settings? }` — `settings.completion` and `settings.rules` are staff-only |
| POST | `/projects/:id/duplicate` | `{ name, includeProducts }` |
| DELETE | `/projects/:id` | archive (owner/staff) |
| POST | `/projects/:id/unarchive` | |
| GET / PUT | `/projects/:id/prefs` | per-user view preferences |
| PUT | `/projects/:id/assignees` | super admin. `{ userIds }` |
| GET | `/projects/:id/activity?before=` | activity log |
| POST | `/projects/:id/save-as-template` | `{ name, description, global }` |

### Settings object

```jsonc
{
  "columns": { "products": [{ "key": "name", "label": "Title", "hidden": false }] },
  "completion": { "requiredFields": ["name", "sku"], "variationRequiredFields": ["sku"], "requiredAttributes": ["Size"],
                  "weights": { "regular_price": 2 }, "countErrorsAsIncomplete": true, "includeVariations": true },
  "rules": [{ "id": "r1", "appliesTo": "product", "field": "name", "op": "maxLength", "value": 120, "severity": "warning" }],
  "imageMatching": { "patterns": ["{sku}", "{sku}-{n}"], "matchBarcode": true, "matchVariations": true, "matchFolders": true, "firstAsFeatured": true, "caseSensitive": false },
  "weightUnit": "kg", "dimensionUnit": "cm", "defaultCurrency": "USD",
  "exportOrdering": "sheet|manual|name|sku|price|created", "defaultProductType": "simple"
}
```

## Catalog data

| Method | Path | Notes |
| --- | --- | --- |
| GET | `/projects/:id/catalog` | everything the spreadsheet needs: project, products, variations, categories, attributes, customFields, collections, media, commentIndex, cursor |
| POST | `/projects/:id/ops` | **all catalog writes** — see below |
| GET | `/projects/:id/changes?since=<cursor>&clientId=` | entities changed by others since the cursor (`{ cursor, entities, project, commentIndex }` or `{ reload: true }`) |
| GET | `/projects/:id/validation` | server-side validation & completion summary |
| POST | `/projects/:id/recalculate` | recompute stored completion stats now |

### `POST /projects/:id/ops`

```json
{ "clientId": "tab-uuid", "ops": [ { "op": "product.update", "id": "…", "changes": { "regular_price": { "value": "19.99", "prev": "n:24.9" } } } ] }
```

Response: `{ batchId, results: [{ ok, error?, conflicts?: [{ field, serverKey }], data? }], entities, cursor }`.
The whole batch runs in one transaction; each op is isolated with a savepoint so one failing op does
not roll back the others. Consecutive creates/updates are applied in bulk statements.

Field values are parsed on the server (`shared/fields.ts`); unparseable input is stored in `invalid`
and reported by validation. `prev` (optional) is the compare-and-swap key of the value the client
last saw (`casKey()` in `shared/fields.ts`); omit it or pass `force: true` to overwrite.

| op | Fields |
| --- | --- |
| `product.create` | `id` (client UUID — makes retries idempotent), `values`, `sheetPosition?`, `manualPosition?` |
| `product.update` | `id`, `changes: { field: { value, prev? } }`, `force?` |
| `product.delete` / `product.restore` | `ids` (soft delete) |
| `product.move` | `moves: [{ id, sheetPosition?, manualPosition? }]` |
| `variation.create` | `id`, `productId`, `values` (use `attr:<attributeId>` for attribute values), `position?` |
| `variation.update` | `id`, `changes`, `force?` |
| `variation.delete` / `variation.restore` | `ids` |
| `variation.generate` | `productId`, `removeObsolete?` — creates every missing combination of the product's variation attributes |
| `category.upsert` / `category.delete` | `id`, `name?`, `parentId?`, `position?` — deleting moves products to the parent |
| `attribute.upsert` | `id`, `name?`, `isGlobal?`, `position?`, `terms?` (adds/reorders, never removes) |
| `attribute.renameTerm` | `id`, `from`, `to` (merges into an existing value) |
| `attribute.removeTerm` / `attribute.delete` | |
| `media.addExternal` | `id`, `url`, `filename?` |
| `media.delete` | `ids` — detaches from products (recorded in history) |
| `collection.upsert` / `collection.delete` / `collection.setProducts` | `setProducts`: `{ id, productIds, mode: add\|remove\|replace }` |
| `customField.upsert` / `customField.delete` | `{ id, name?, fieldType?, options? }` — deleting keeps stored values |

Product field keys: `name, sku, product_type, short_description, description, brand, category, subcategory,
category_id, tags, barcode, regular_price, sale_price, cost_price, currency, tax_status, stock_quantity,
stock_status, manage_stock, allow_backorders, weight, length, width, height, shipping_class,
featured_image, gallery_images, image_alt, attributes, seo_title, seo_description, slug, status,
visibility, published_at, download_url, grouped_children, cf:<customFieldId>`.

Relational inputs are resolved for you: `category` accepts `"Tops > T-Shirts"`; images accept media
ids, filenames or URLs; `attributes` accepts `"Size: S, M; Color: Black"` or a structured list; `tags`
accept comma-separated text.

### History & versions

| Method | Path | Notes |
| --- | --- | --- |
| GET | `/projects/:id/revisions?entityId=&before=&limit=&batches=true` | field-level history (or grouped per save) |
| POST | `/projects/:id/revisions/revert` | `{ batchId }` or `{ revisionIds }` |
| GET | `/projects/:id/deleted` | soft-deleted products |
| GET / POST | `/projects/:id/snapshots` | list / create (`{ label }`) |
| GET | `/snapshots/:id` | snapshot catalog + diff vs current |
| POST | `/snapshots/:id/restore` | background job (`{ jobId }`); creates a pre-restore snapshot first |
| GET | `/jobs/:jobId` | job status/result |

## Media

| Method | Path | Notes |
| --- | --- | --- |
| POST | `/projects/:id/media` | multipart, field `files` (many). JPG/JPEG/PNG/WebP and ZIP. Returns `{ media, zipJobs }`. Unsupported files are recorded as failed uploads; identical content is flagged `duplicateOf` |
| GET | `/projects/:id/media/stats` | totals, assigned, unassigned, duplicates, failed, processing, products without images |
| POST | `/projects/:id/media/match` | `{ mediaIds?, onlyUnassigned?, config? }` → `{ proposals, unmatched }` (preview; apply with `product.update`) |
| GET | `/media/:mediaId/thumb\|preview\|original` | authenticated |
| GET | `/files/:token/:filename` | public original (unguessable token) — used in export files |

## Workflow & comments

| Method | Path | Notes |
| --- | --- | --- |
| POST | `/projects/:id/workflow` | `{ action: submit\|withdraw\|start_review\|request_changes\|reject\|approve\|reopen, note? }` |
| GET | `/projects/:id/review` | submissions (with snapshot ids) + approval history |
| GET | `/projects/:id/comments?productId=&variationId=&field=&open=true&kind=` | internal notes only for staff |
| POST | `/projects/:id/comments` | `{ body, productId?, variationId?, field?, parentId?, kind: comment\|correction\|note, isInternal? }` |
| PATCH | `/comments/:id` | `{ body?, resolved? }` |
| DELETE | `/comments/:id` | author only |
| GET | `/notifications` · POST `/notifications/read` `{ ids? , all? }` | in-app notifications |

## Templates & export profiles

| Method | Path | Notes |
| --- | --- | --- |
| GET / POST | `/templates` | `orgId: null` = global (staff only) |
| PATCH / DELETE | `/templates/:id` | built-in templates: super admin only, not deletable |
| GET | `/exporters` | available adapters, base columns, default options, mappable source fields |
| GET / POST | `/export-profiles` | `{ name, platform, orgId \| null, config: { options, columns } }` |
| PATCH / DELETE | `/export-profiles/:id` | |
| POST | `/projects/:id/exports/preview` | `{ platform, profileId?, config? }` → first rows, issues, failed records |
| POST | `/projects/:id/exports` | starts a background export (requires export permission: staff, or approved catalog + member with export right) |
| GET | `/projects/:id/exports` · `/exports/:id` · `/exports/:id/download` · `/exports/:id/report.csv` | |

Profile `columns`: `[{ source, header, include }]` where `source` is an adapter column id,
`field:<productField>`, `cf:<customFieldId>` or `const:<text>`. Adapter columns not listed in the
profile are appended, never dropped.

## Imports

| Method | Path | Notes |
| --- | --- | --- |
| POST | `/projects/:id/imports` | multipart `file` (CSV/TSV/XLSX) → headers, sample rows, suggested mapping, targets |
| POST | `/imports/:id/start` | `{ mapping: { header: target }, options: { mode: upsert\|append, skipEmpty } }` |
| GET | `/imports/:id` | status, progress, report |

Mapping targets: any product field key, `cf:<id>`, `__new_cf` (create a custom column), `parent_sku`
(row becomes a variation), `vattr:<Attribute name>`, `attrname:N` / `attrvalues:N` (WooCommerce/Shopify-style attribute columns), `__ignore`.

## Admin

| Method | Path | Access |
| --- | --- | --- |
| GET | `/admin/overview` | staff |
| GET / POST / PATCH | `/admin/orgs`, `/admin/orgs/:id` | list: staff; write: super admin |
| GET / POST / PATCH | `/admin/users`, `/admin/users/:id` | list: staff; write: super admin |
| GET | `/admin/staff` | staff |
| GET | `/admin/jobs` · POST `/admin/jobs/:id/retry` · POST `/admin/jobs/cleanup` | staff / super admin |
| GET | `/admin/activity?orgId=&projectId=&userId=&action=&before=` | staff (scoped to visible projects) |
| GET | `/admin/outbox` · GET/PUT `/admin/settings` | super admin |
