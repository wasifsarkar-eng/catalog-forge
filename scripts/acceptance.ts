// Acceptance / load test against a running server (npm start or npm run dev).
//
//   PRODUCTS=5000 VARIATIONS_PER_PRODUCT=4 IMAGES=5000 npm run loadtest
//
// Exercises: bulk creation (5,000 products / 20,000 variations), multiple
// concurrent clients, conflict detection, duplicate SKU detection, bulk image
// upload + auto-matching, completion accuracy, submission/approval workflow,
// Shopify & WooCommerce exports and a custom export profile. Prints timings
// and fails loudly on any incorrect result.

import crypto from 'node:crypto';
import sharp from 'sharp';
import Papa from 'papaparse';
import { Client, waitFor } from './lib/client';

const N = Number(process.env.PRODUCTS || 5000);
const VPP = Number(process.env.VARIATIONS_PER_PRODUCT || 4);
const IMAGES = Number(process.env.IMAGES || 5000);
const CLIENTS = Number(process.env.CONCURRENT_CLIENTS || 5);
const ADMIN = [process.env.ADMIN_EMAIL || 'admin@example.com', process.env.ADMIN_PASSWORD || 'admin12345'] as const;
const uid = () => crypto.randomUUID();
const results: { step: string; ms: number; note?: string }[] = [];
let failures = 0;

async function step<T>(name: string, fn: () => Promise<T>, note?: (r: T) => string): Promise<T> {
  const t0 = performance.now();
  const r = await fn();
  const ms = Math.round(performance.now() - t0);
  results.push({ step: name, ms, note: note?.(r) });
  console.log(`✓ ${name} — ${(ms / 1000).toFixed(2)}s${note ? ` (${note(r)})` : ''}`);
  return r;
}
function check(cond: unknown, msg: string) {
  if (!cond) {
    failures++;
    console.error(`✗ FAILED: ${msg}`);
  }
}

const SIZES = ['S', 'M', 'L', 'XL', 'XXL', '3XL'].slice(0, Math.max(1, VPP));

async function main() {
  const admin = await new Client().login(...ADMIN);
  const stamp = Date.now().toString(36);
  const email = `load-${stamp}@example.com`;
  const owner = await new Client().registerOrLogin('Load Tester', email, 'loadtest123', `Load Test ${stamp}`);
  const me = await owner.get('/api/auth/me');
  const orgId = me.user.memberships[0].orgId;
  const { templates } = await owner.get('/api/templates');
  const general = templates.find((t: any) => t.name === 'General Products');
  const { id: pid } = await owner.post('/api/projects', { orgId, name: `Load test ${N} products`, templateId: general.id });
  const base = `/api/projects/${pid}`;
  console.log(`Project ${pid}\n`);

  // Additional org members working concurrently
  const team: Client[] = [owner];
  for (let i = 1; i < CLIENTS; i++) {
    const e = `load-${stamp}-${i}@example.com`;
    await owner.post(`/api/orgs/${orgId}/members`, { email: e, name: `Member ${i}`, role: 'member', canExport: true, password: 'loadtest123' });
    team.push(await new Client().login(e, 'loadtest123'));
  }

  // 1. Products: created in parallel by all clients, 500 per request (like pasting from Excel)
  const ids = Array.from({ length: N }, () => uid());
  const sku = (i: number) => `LT-${String(i).padStart(6, '0')}`;
  await step(`Create ${N.toLocaleString()} products (${CLIENTS} concurrent clients, 500/request)`, async () => {
    const chunks: number[][] = [];
    for (let i = 0; i < N; i += 500) chunks.push(Array.from({ length: Math.min(500, N - i) }, (_, k) => i + k));
    await Promise.all(
      team.map(async (c, ci) => {
        for (let k = ci; k < chunks.length; k += team.length) {
          const ops = chunks[k].map((i) => ({
            op: 'product.create',
            id: ids[i],
            sheetPosition: i + 1,
            values: {
              name: `Load Product ${i}`,
              sku: sku(i),
              product_type: 'variable',
              regular_price: (10 + (i % 90)).toFixed(2),
              description: `Description for product ${i}`,
              category: `Department ${i % 10} > Group ${i % 7}`,
              tags: `tag${i % 13}, load`,
              attributes: `Size: ${SIZES.join(', ')}`,
            },
          }));
          await c.post(`${base}/ops`, { clientId: `load-${ci}`, ops });
        }
      }),
    );
  });

  // 2. Variations: one per size per product
  const catalog0 = await owner.get(`${base}/catalog`);
  const sizeAttr = catalog0.attributes.find((a: any) => a.name === 'Size');
  check(sizeAttr, 'Size attribute created from text');
  await step(`Create ${(N * SIZES.length).toLocaleString()} variations (1,000/request)`, async () => {
    const all = ids.flatMap((pidp, i) => SIZES.map((s) => ({ op: 'variation.create', id: uid(), productId: pidp, values: { sku: `${sku(i)}-${s}`, regular_price: 20, stock_quantity: 5, [`attr:${sizeAttr.id}`]: s } })));
    const chunks: any[][] = [];
    for (let i = 0; i < all.length; i += 1000) chunks.push(all.slice(i, i + 1000));
    await Promise.all(team.map(async (c, ci) => {
      for (let k = ci; k < chunks.length; k += team.length) await c.post(`${base}/ops`, { clientId: `load-${ci}`, ops: chunks[k] });
    }));
  });

  const catalog = await step('Load full catalog (what the spreadsheet downloads)', () => owner.get(`${base}/catalog`), (c: any) => `${c.products.length} products, ${c.variations.length} variations, ${JSON.stringify(c).length / 1e6 | 0} MB JSON`);
  check(catalog.products.length === N, `expected ${N} products, got ${catalog.products.length}`);
  check(catalog.variations.length === N * SIZES.length, `expected ${N * SIZES.length} variations, got ${catalog.variations.length}`);
  check(catalog.categories.length === 10 + 10 * 7 || catalog.categories.length >= 10, 'categories created from paths');

  // 3. Concurrent edits: different fields of the same product never conflict; same field does
  await step('Concurrent edits of the same rows by all clients', async () => {
    const target = ids.slice(0, 200);
    const fields = ['brand', 'short_description', 'shipping_class', 'seo_title', 'image_alt'];
    await Promise.all(team.map((c, ci) => c.post(`${base}/ops`, { clientId: `edit-${ci}`, ops: target.map((id) => ({ op: 'product.update', id, changes: { [fields[ci % fields.length]]: { value: `by client ${ci}`, prev: '∅' } } })) })));
  });
  const afterEdits = await owner.get(`${base}/catalog`);
  const p0 = afterEdits.products.find((p: any) => p.id === ids[0]);
  check(team.every((_, ci) => ci >= 5 || p0[['brand', 'short_description', 'shipping_class', 'seo_title', 'image_alt'][ci]] === `by client ${ci}`), 'edits to different fields of one row all kept');
  const conflict = await owner.req('POST', `${base}/ops`, { clientId: 'x', ops: [{ op: 'product.update', id: ids[0], changes: { brand: { value: 'stale write', prev: '∅' } } }] }).catch((e) => e);
  check(String(conflict?.message ?? '').includes('conflicts') || conflict?.results?.[0]?.conflicts, 'stale write to the same field is reported as a conflict');

  // 4. Duplicate SKU detection
  await owner.post(`${base}/ops`, { clientId: 'dup', ops: [{ op: 'product.update', id: ids[1], changes: { sku: { value: sku(2) } } }] });
  const v1 = await step('Server-side validation of the full catalog', () => owner.get(`${base}/validation`), (v: any) => `${v.errorCount} errors`);
  check(v1.issues.filter((i: any) => i.code === 'duplicate_sku').length >= 2, 'duplicate SKU detected on both products');
  await owner.post(`${base}/ops`, { clientId: 'dup', ops: [{ op: 'product.update', id: ids[1], changes: { sku: { value: sku(1) } } }] });

  // 5. Images: uploaded in parallel batches, named after SKUs
  const imgCount = Math.min(IMAGES, N * 10);
  const tiny = await sharp({ create: { width: 48, height: 48, channels: 3, background: '#4f46e5' } }).jpeg({ quality: 70 }).toBuffer();
  await step(`Upload ${imgCount.toLocaleString()} images (${CLIENTS} parallel uploaders, 100/request)`, async () => {
    const names: string[] = [];
    for (let i = 0; names.length < imgCount; i++) for (let n = 1; n <= Math.ceil(imgCount / N) && names.length < imgCount; n++) names.push(`${sku(i % N)}-${n}.jpg`);
    // Make each file unique so duplicate detection doesn't flag them
    const batches: string[][] = [];
    for (let i = 0; i < names.length; i += 100) batches.push(names.slice(i, i + 100));
    await Promise.all(team.map(async (c, ci) => {
      for (let k = ci; k < batches.length; k += team.length) {
        const files = batches[k].map((name, j) => ({ name, data: Buffer.concat([tiny, Buffer.from(`${k}-${j}`)]), type: 'image/jpeg' }));
        await c.upload(`${base}/media`, files);
      }
    }));
  });
  await step('Background image processing (thumbnails + previews)', () => waitFor(async () => (await owner.get(`${base}/media/stats`)).stats.processing === 0, 3_600_000, 2000));
  const mstats = (await owner.get(`${base}/media/stats`)).stats;
  check(mstats.total === imgCount, `expected ${imgCount} images, got ${mstats.total}`);
  check(mstats.failed === 0, `${mstats.failed} images failed processing`);
  const match = await step('Auto-match all images to SKUs', () => owner.post(`${base}/media/match`, {}), (m: any) => `${m.proposals.length} matched, ${m.unmatched.length} unmatched`);
  check(match.proposals.length === imgCount, 'every SKU-named image matched');
  await step('Apply image assignments', async () => {
    const byP = new Map<string, any[]>();
    for (const p of match.proposals) byP.set(p.productId, [...(byP.get(p.productId) ?? []), p]);
    const ops = [...byP.entries()].map(([id, list]) => ({ op: 'product.update', id, changes: { featured_image: { value: list.find((x: any) => x.role === 'featured')?.mediaId ?? null }, gallery_images: { value: list.filter((x: any) => x.role === 'gallery').map((x: any) => x.mediaId) } } }));
    for (let i = 0; i < ops.length; i += 1000) await owner.post(`${base}/ops`, { clientId: 'img', ops: ops.slice(i, i + 1000) });
  });
  const withImg = (await owner.get(`${base}/catalog`)).products.filter((p: any) => p.featured_image).length;
  check(withImg === Math.min(N, imgCount), `featured images assigned to ${withImg} products`);

  // 6. Completion accuracy
  const stats = await step('Recalculate completion', () => owner.post(`${base}/recalculate`, {}), (r: any) => `${r.summary.score}% · ${r.summary.completeProducts} complete`);
  const expectedComplete = Math.min(N, imgCount);
  check(stats.summary.completeProducts === expectedComplete, `expected ${expectedComplete} complete products, got ${stats.summary.completeProducts}`);

  // 7. Workflow
  const pmEmail = `pm-${stamp}@example.com`;
  const { id: pmId } = await admin.post('/api/admin/users', { email: pmEmail, name: 'Load PM', role: 'admin', password: 'loadtest123' });
  await admin.put(`${base}/assignees`, { userIds: [pmId] });
  const pm = await new Client().login(pmEmail, 'loadtest123');
  await step('Submit → review → request changes → resubmit → approve', async () => {
    await owner.post(`${base}/workflow`, { action: 'submit' });
    await pm.post(`${base}/workflow`, { action: 'start_review' });
    await pm.post(`${base}/workflow`, { action: 'request_changes', note: 'Fix product 0' });
    await owner.post(`${base}/ops`, { clientId: 'fix', ops: [{ op: 'product.update', id: ids[0], changes: { brand: { value: 'Fixed' } } }] });
    await owner.post(`${base}/workflow`, { action: 'submit' });
    const r = await pm.post(`${base}/workflow`, { action: 'approve' });
    check(r.project.status === 'approved', 'project approved');
  });

  // 8. Exports
  async function exportAndDownload(platform: string, profileId?: string) {
    const { id } = await owner.post(`${base}/exports`, { platform, profileId });
    await waitFor(async () => ['completed', 'failed'].includes((await owner.get(`/api/exports/${id}`)).export.status), 1_800_000, 1000);
    const job = (await owner.get(`/api/exports/${id}`)).export;
    check(job.status === 'completed', `${platform} export ${job.status}: ${job.error}`);
    const res = await fetch(`${owner.base}/api/exports/${id}/download`, { headers: { cookie: owner.cookie } });
    const text = await res.text();
    return { job, rows: Papa.parse<Record<string, string>>(text.replace(/^﻿/, ''), { header: true, skipEmptyLines: true }) };
  }
  const shop = await step('Shopify CSV export (background job)', () => exportAndDownload('shopify'), (r) => `${r.rows.data.length} rows`);
  const variantRows = shop.rows.data.filter((r) => r['Variant SKU']).length;
  check(variantRows === N * SIZES.length, `Shopify: expected ${N * SIZES.length} variant rows, got ${variantRows}`);
  check(new Set(shop.rows.data.map((r) => r.Handle)).size === N, 'Shopify: one handle per product');
  const woo = await step('WooCommerce CSV export (background job)', () => exportAndDownload('woocommerce'), (r) => `${r.rows.data.length} rows`);
  check(woo.rows.data.filter((r) => r.Type === 'variation').length === N * SIZES.length, 'WooCommerce: all variations exported');
  check(woo.rows.data.filter((r) => r.Type === 'variation').every((r) => r.Parent?.startsWith('LT-')), 'WooCommerce: every variation references a parent SKU');
  const { profile } = await owner.post('/api/export-profiles', { name: `Custom ${stamp}`, platform: 'woocommerce', orgId, config: { columns: [{ source: 'sku', header: 'Article', include: true }, { source: 'name', header: 'Title', include: true }, { source: 'field:brand', header: 'Maker', include: true }] } });
  const custom = await step('Custom export profile', () => exportAndDownload('woocommerce', profile.id));
  check(Object.keys(custom.rows.data[0] ?? {}).slice(0, 3).join('|') === 'Article|Title|Maker', 'custom profile headers applied');

  console.log(`\n${failures ? `✗ ${failures} check(s) failed` : '✓ All checks passed'}`);
  console.table(results.map((r) => ({ step: r.step, seconds: (r.ms / 1000).toFixed(2), note: r.note ?? '' })));
  process.exit(failures ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
