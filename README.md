# Catalog Forge — Product Data Management & Bulk Import Platform

Clients enter or paste hundreds or thousands of products into an Excel-like
spreadsheet, upload images in bulk (with automatic SKU matching), manage
attributes and variations, see completion scores and validation errors,
submit the catalog for review, and — once approved — export it to Shopify,
WooCommerce, Magento, BigCommerce, generic CSV, Excel or JSON.

The internal product model is CMS-independent; each platform is a pluggable
export adapter.

## Quick start

```bash
npm install
npm run build        # builds the web app into dist/web
npm start            # API + web app + background worker on http://localhost:4000
npm run seed         # (in a second terminal) demo users, project, images
```

Development with hot reload: `npm run dev` (API on :4000, Vite on :5173 → open http://localhost:5173).

Demo accounts created by `npm run seed`:

| Role | Email | Password |
| --- | --- | --- |
| Super admin | admin@example.com | admin12345 |
| Admin / product manager | pm@example.com | manager12345 |
| Client (org owner) | client@example.com | client12345 |

The bootstrap super admin comes from `ADMIN_EMAIL` / `ADMIN_PASSWORD` (defaults above) — **change it in production**.

## Running without installing PostgreSQL

With no `DATABASE_URL`, the server runs a real PostgreSQL engine **embedded in
the Node process** (PGlite, data in `./data/pgdata`). That is ideal for local
use and demos. For production, point `DATABASE_URL` at a PostgreSQL 14+ server;
the same SQL and migrations are used.

## Configuration (`.env` or environment)

| Variable | Default | Purpose |
| --- | --- | --- |
| `PORT` | 4000 | HTTP port |
| `DATABASE_URL` | — | `postgres://…`; when absent the embedded database is used |
| `DATA_DIR` | `./data` | Embedded DB + local file storage |
| `STORAGE_DRIVER` | `local` (or `s3` if `S3_BUCKET` set) | Object storage for images, exports, snapshots |
| `S3_BUCKET`, `S3_REGION`, `S3_ENDPOINT`, `S3_PUBLIC_BASE_URL` | — | Any S3-compatible service (AWS, R2, MinIO, Spaces) |
| `PUBLIC_BASE_URL` | `http://localhost:4000` | Base of image URLs written into CMS export files — must be reachable by the store importing them |
| `APP_BASE_URL` | `http://localhost:5173` | Links in notification emails |
| `SMTP_URL`, `MAIL_FROM` | — | Email delivery (`smtp://user:pass@host:587`). Without it emails are recorded in the outbox (Admin → System) |
| `INLINE_WORKER` | `true` | Run background jobs inside the API process. Set `false` and run `npm run worker` (one or more) with a real PostgreSQL |
| `WORKER_CONCURRENCY` | 3 | Parallel jobs per worker |
| `ADMIN_EMAIL`, `ADMIN_PASSWORD` | see above | Bootstrap super admin (created only if none exists) |
| `ALLOW_REGISTRATION` | `true` | Initial value of client self-registration (also switchable in Admin → System) |
| `MAX_UPLOAD_MB`, `MAX_ZIP_MB` | 50, 2048 | Upload limits |

## Architecture

```
web/      React 19 + TypeScript + Tailwind 4 (Vite) — SPA
server/   Fastify + TypeScript — REST API, auth, services, export adapters, job worker
shared/   Code used by both: field registry, parsing, validation, completion, image matching, workflow
tests/    node:test integration tests (in-memory PostgreSQL) + unit tests
scripts/  seed data, acceptance/load test
docs/     API.md, DATABASE.md
```

Key design decisions:

* **One client-side store per project** (`web/src/store/projectStore.ts`). Every view — Products,
  Variations, Images, Attributes, Categories, Organize — reads and writes the same in-memory
  records, so changes appear everywhere immediately and nothing is duplicated.
* **Autosave via small batched ops** (`POST /projects/:id/ops`) after a 0.7 s debounce. The unsent
  queue is persisted to `localStorage`, retried with backoff when offline, replayed after a crash or
  reload, and flushed with `keepalive` on page close. Every op is idempotent (client-generated UUIDs),
  so replays never duplicate rows.
* **Per-field conflict detection.** Each change carries the value the editor last saw; the server
  applies it only if the field still has that value (compare-and-swap). Two people editing different
  cells of one product never conflict; the same cell is reported to the second editor, who can keep
  either value.
* **Nothing is silently discarded.** Values that cannot be parsed (e.g. `12,99` in a price) are stored
  as typed in `raw_invalid`, flagged as errors, and included as typed in exports.
* **History**: every field change is written to `revisions` (batch revert), deletes are soft, and full
  project snapshots are stored on submission/approval/on demand. Restoring a snapshot first snapshots
  the current state.
* **Live sync** between users through a `change_log` feed polled every 4 s.
* **Background jobs** run on a PostgreSQL queue (`FOR UPDATE SKIP LOCKED`, retries with backoff):
  image optimisation (WebP preview + thumbnail via sharp), ZIP extraction, imports, exports,
  completion statistics, email. No Redis needed; multiple workers can consume the same queue.
* **Validation & completion** run in the browser on every change and on the server (dashboard numbers,
  submission stats, export readiness) using the same `shared/validation.ts`.
* **Security**: scrypt password hashes; opaque session tokens in HttpOnly SameSite cookies (only
  their SHA-256 is stored); CSRF protection via a required custom header; organization isolation
  enforced on every project route (inaccessible projects return 404); login throttling; zod input
  validation; parameterised SQL.

### Roles

* **Super admin** — everything: organizations, users, global templates, export profiles, system settings, job retries.
* **Admin / product manager** — projects assigned to them: review, comment, internal notes, request changes, approve, edit, export.
* **Client** (organization owner / member / viewer) — only their organization's projects. Members edit and submit;
  owners also manage the team; viewers are read-only. Exports are available after approval if the member has export permission.

### Adding a CMS exporter

Implement `Exporter` (`server/exporters/types.ts`) in a new file — produce rows keyed by column id —
and register it in `server/exporters/registry.ts`. Column mapping, saved profiles, readiness checks,
reports and background execution work automatically.

## Tests

```bash
npm test             # API integration tests + shared unit tests (in-memory PostgreSQL)
npm run typecheck
npm run loadtest     # acceptance test against a running server (see below)
```

`npm run loadtest` creates 5,000 products and 20,000 variations with 5 concurrent clients, uploads
images (default 5,000; `IMAGES=50000` for the full acceptance size), auto-matches them, runs the
review workflow and Shopify/WooCommerce/custom-profile exports, and checks the results.
Environment knobs: `PRODUCTS`, `VARIATIONS_PER_PRODUCT`, `IMAGES`, `CONCURRENT_CLIENTS`, `BASE_URL`.

## Platform export notes

The export formats follow each platform's documented import templates (Shopify product CSV,
WooCommerce product CSV importer, Magento 2 product import, BigCommerce Bulk Edit). They have been
verified structurally by the automated tests, **not by importing into live stores**. Before
going to production, import a small sample into a test store per platform. BigCommerce in particular
offers two templates (Bulk Edit and the newer v3); this adapter targets Bulk Edit.

Image URLs in exports point to `PUBLIC_BASE_URL/files/<unguessable token>/<filename>` (or your S3
public URL). The store importing the CSV must be able to reach them.
