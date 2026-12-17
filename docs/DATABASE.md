# Database structure

PostgreSQL (14+ or the embedded PGlite engine). Schema: `server/db/migrations/*.sql`, applied
automatically at startup (`schema_migrations` tracks versions). The catalog is fully relational —
there is no "catalog JSON document". JSON columns are used only for configuration, preserved invalid
input, and custom-field values.

## Tenancy and access

```
organizations ─┬─ organization_memberships ── users
               ├─ projects ── project_assignees ── users (staff)
               ├─ product_templates (org_id NULL = global)
               └─ export_profiles   (org_id NULL = global)
```

Every catalog table carries `project_id`; every project belongs to exactly one organization.
All project routes resolve access through `server/lib/access.ts` before touching data.

## Catalog

| Table | Purpose |
| --- | --- |
| `products` | One row per product. Typed columns for standard fields (prices `numeric`, stock `integer`, flags `boolean`…), `sheet_position` (spreadsheet order), `manual_position` (Organize order), `custom_values jsonb` (custom field id → value), `raw_invalid jsonb` (field → text the user typed that could not be parsed — never discarded), `version`, soft-delete `deleted_at` |
| `product_variations` | Variations of variable products: SKU, enabled flag, prices, stock, `image_id`, weight/dimensions, barcode, `raw_invalid`, soft delete |
| `variation_attribute_values` | (variation, attribute) → attribute term |
| `attributes` / `attribute_terms` | Project-level attributes (`is_global` = shared taxonomy on export) and their ordered values |
| `product_attributes` / `product_attribute_terms` | Which attributes a product has, which values, `used_for_variations`, `visible` |
| `categories` | Category tree (`parent_id`), unique name per level |
| `tags` / `product_tags` | Tags and assignments |
| `product_links` | Grouped-product children by SKU (`kind = 'grouped'`) |
| `custom_field_definitions` | Custom columns (type, options) |
| `collections` / `collection_products` | Manual product groupings |
| `media_assets` | Uploaded/external images: storage keys (original, preview, thumb), size, dimensions, `sha256` (duplicate detection → `duplicate_of`), processing `status`/`error`, `public_token` for export URLs, original ZIP path |
| `product_images` | Product ↔ media with `role` featured/gallery and gallery `position` (one featured per product enforced by a partial unique index) |

## History, sync, workflow

| Table | Purpose |
| --- | --- |
| `revisions` | Append-only field-level change log (old/new value, user, batch id). Powers history view and batch revert |
| `change_log` | Entity-level change feed (bigserial cursor) for live multi-user sync; pruned after 14 days |
| `project_snapshots` | Full catalog snapshots stored gzipped in object storage (`storage_key`); kinds: submission, approval, manual, pre_restore |
| `submissions` | Each submit/resubmit, numbered, with completion stats and snapshot |
| `approval_records` | Every workflow transition with note, actor, from/to status |
| `comments` | Project, product, variation or cell (`field`) comments; threads via `parent_id`; `kind` comment/correction/note; `is_internal` (staff only); resolution |
| `notifications` | In-app notifications per user |
| `email_outbox` | Queued emails (sent via SMTP job or recorded) |

## Import / export / jobs

| Table | Purpose |
| --- | --- |
| `export_profiles` | Saved platform mappings: `config = { options, columns }` |
| `export_jobs` | Each export run: platform, config snapshot, status, file key, report (stats, failed records, issues) |
| `import_jobs` | Uploaded spreadsheet, header mapping, options, report |
| `jobs` | Durable background queue: type, payload, status, attempts/backoff (`run_at`), `dedupe_key` (unique while queued), progress, result |
| `activity_logs` | Audit trail (user, org, project, action, details, IP) |
| `sessions` | Session tokens (SHA-256 only), expiry, IP, user agent |
| `user_project_prefs` | Per-user view state (filters, widths, frozen columns) |
| `system_settings` | Key/value platform settings |

## Project statuses

`draft → in_progress → ready_for_review → submitted → under_review → changes_requested → resubmitted → approved → exported`
(`draft/in_progress/ready_for_review` are set automatically from completion; clients can edit only in
draft, in_progress, ready_for_review and changes_requested.)
