import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import sharp from 'sharp';
import Papa from 'papaparse';
import { setup } from './helpers';
import { casKey } from '../shared/fields';

let h: Awaited<ReturnType<typeof setup>>;
let alice: { cookie: string; user: any };
let bob: { cookie: string; user: any };
let root: string;
let projectId: string;
const uid = () => crypto.randomUUID();

before(async () => {
  h = await setup();
  alice = await h.register('Alice', 'alice@client-a.test', 'Client A');
  bob = await h.register('Bob', 'bob@client-b.test', 'Client B');
  root = await h.login('root@test.local', 'rootpass123');
});

after(async () => {
  await h.app.close();
  await h.db.close();
});

const ops = (cookie: string, pid: string, list: unknown[]) => h.request('POST', `/api/projects/${pid}/ops`, { cookie, body: { clientId: 'test', ops: list } });

test('rejects state-changing requests without the CSRF header', async () => {
  const r = await h.app.inject({ method: 'POST', url: '/api/auth/login', payload: { email: 'x', password: 'y' } });
  assert.equal(r.statusCode, 403);
});

test('creates a project from the Clothing template with attributes and custom fields', async () => {
  const t = await h.request('GET', '/api/templates', { cookie: alice.cookie });
  assert.equal(t.status, 200);
  const clothing = t.json.templates.find((x: any) => x.name === 'Clothing');
  assert.ok(clothing, 'clothing template seeded');
  assert.equal(t.json.templates.filter((x: any) => x.isSystem).length, 7);
  const orgId = alice.user.memberships[0].orgId;
  const r = await h.request('POST', '/api/projects', { cookie: alice.cookie, body: { orgId, name: 'Summer Collection', templateId: clothing.id } });
  assert.equal(r.status, 200, r.body);
  projectId = r.json.id;
  const cat = await h.request('GET', `/api/projects/${projectId}/catalog`, { cookie: alice.cookie });
  assert.equal(cat.status, 200);
  assert.deepEqual(cat.json.attributes.map((a: any) => a.name).sort(), ['Color', 'Size']);
  assert.ok(cat.json.customFields.some((c: any) => c.name === 'Material'));
  assert.ok(cat.json.project.settings.completion.requiredFields.some((k: string) => k.startsWith('cf:')));
  assert.equal(cat.json.project.permissions.edit, true);
});

test('organization isolation: other clients cannot see or modify the project', async () => {
  const r = await h.request('GET', `/api/projects/${projectId}/catalog`, { cookie: bob.cookie });
  assert.equal(r.status, 404);
  const w = await ops(bob.cookie, projectId, [{ op: 'product.create', id: uid(), values: { name: 'hack' } }]);
  assert.equal(w.status, 404);
  const list = await h.request('GET', '/api/projects', { cookie: bob.cookie });
  assert.equal(list.json.projects.length, 0);
  const img = await h.request('GET', `/api/projects/${projectId}/media/stats`, { cookie: bob.cookie });
  assert.equal(img.status, 404);
});

let p1: string, p2: string, p3: string;

test('bulk create, update, invalid values preserved, idempotent replay', async () => {
  p1 = uid();
  p2 = uid();
  p3 = uid();
  const r = await ops(alice.cookie, projectId, [
    { op: 'product.create', id: p1, values: { name: 'Premium T-Shirt', sku: 'SHIRT-001', product_type: 'variable', regular_price: '$1,299.50', tags: 'summer, cotton', attributes: 'Size: S, M; Color: Black, White' } },
    { op: 'product.create', id: p2, values: { name: 'Cap', sku: 'CAP-001', regular_price: 'abc', stock_quantity: '12', manage_stock: 'yes' } },
    { op: 'product.create', id: p3, values: { name: 'Sock', sku: 'SHIRT-001' } },
  ]);
  assert.equal(r.status, 200, r.body);
  assert.ok(r.json.results.every((x: any) => x.ok));
  const prods = r.json.entities.products;
  const shirt = prods.find((p: any) => p.id === p1);
  assert.equal(shirt.regular_price, 1299.5);
  assert.deepEqual(shirt.tags, ['summer', 'cotton']);
  assert.equal(shirt.attributes.length, 2);
  assert.ok(shirt.attributes.every((a: any) => a.variation), 'variable product attributes default to variation');
  const cap = prods.find((p: any) => p.id === p2);
  assert.equal(cap.regular_price, null);
  assert.equal(cap.invalid.regular_price, 'abc', 'invalid raw input is preserved');
  assert.equal(cap.manage_stock, true);
  // Replaying the same create (e.g. after a network retry) is a no-op success
  const again = await ops(alice.cookie, projectId, [{ op: 'product.create', id: p2, values: { name: 'Cap' } }]);
  assert.ok(again.json.results[0].ok);
});

test('per-field compare-and-swap detects concurrent edits', async () => {
  // Two users read name "Cap"; first writes "Cap Blue", second tries "Cap Red" based on stale value
  const prev = casKey('name', 'Cap');
  const a = await ops(alice.cookie, projectId, [{ op: 'product.update', id: p2, changes: { name: { value: 'Cap Blue', prev } } }]);
  assert.ok(a.json.results[0].ok);
  const b = await ops(alice.cookie, projectId, [{ op: 'product.update', id: p2, changes: { name: { value: 'Cap Red', prev }, brand: { value: 'Acme', prev: casKey('brand', '') } } }]);
  const res = b.json.results[0];
  assert.equal(res.ok, false);
  assert.equal(res.conflicts[0].field, 'name');
  const cap = b.json.entities.products.find((p: any) => p.id === p2);
  assert.equal(cap.name, 'Cap Blue', 'conflicting field not overwritten');
  assert.equal(cap.brand, 'Acme', 'non-conflicting field in same row still saved');
  // Idempotent replay: same value as server → ok even with stale prev
  const c = await ops(alice.cookie, projectId, [{ op: 'product.update', id: p2, changes: { name: { value: 'Cap Blue', prev } } }]);
  assert.ok(c.json.results[0].ok);
});

test('variation generation creates all combinations with SKUs', async () => {
  const r = await ops(alice.cookie, projectId, [{ op: 'variation.generate', productId: p1 }]);
  assert.ok(r.json.results[0].ok, JSON.stringify(r.json.results[0]));
  assert.equal(r.json.results[0].data.created, 4);
  const skus = r.json.entities.variations.map((v: any) => v.sku).sort();
  assert.deepEqual(skus, ['SHIRT-001-M-BLACK', 'SHIRT-001-M-WHITE', 'SHIRT-001-S-BLACK', 'SHIRT-001-S-WHITE']);
  assert.ok(r.json.entities.variations.every((v: any) => v.regular_price === 1299.5), 'inherits parent price');
  // Re-generating does not duplicate
  const again = await ops(alice.cookie, projectId, [{ op: 'variation.generate', productId: p1 }]);
  assert.equal(again.json.results[0].data.created, 0);
  // Adding a value generates only the new combinations
  const shirtCat = await h.request('GET', `/api/projects/${projectId}/catalog`, { cookie: alice.cookie });
  const shirt = shirtCat.json.products.find((p: any) => p.id === p1);
  const attrs = shirt.attributes.map((a: any) => (a.name === 'Size' ? { ...a, values: [...a.values, 'L'] } : a));
  await ops(alice.cookie, projectId, [{ op: 'product.update', id: p1, changes: { attributes: { value: attrs, prev: casKey('attributes', shirt.attributes) } } }]);
  const third = await ops(alice.cookie, projectId, [{ op: 'variation.generate', productId: p1 }]);
  assert.equal(third.json.results[0].data.created, 2);
});

test('server validation reports duplicate SKUs, invalid values and missing data', async () => {
  const v = await h.request('GET', `/api/projects/${projectId}/validation`, { cookie: alice.cookie });
  assert.equal(v.status, 200);
  const codes = new Set(v.json.issues.map((i: any) => i.code));
  assert.ok(codes.has('duplicate_sku'));
  assert.ok(codes.has('invalid_value'));
  assert.ok(codes.has('required'));
  assert.equal(v.json.summary.totalProducts, 3);
  assert.ok(v.json.summary.score > 0 && v.json.summary.score < 100);
});

test('image upload, duplicate detection, processing and SKU matching', async () => {
  const png = (color: string) => sharp({ create: { width: 40, height: 30, channels: 3, background: color } }).png().toBuffer();
  const red = await png('#f00');
  const mp = h.multipart([
    { name: 'SHIRT-001-2.png', data: await png('#0f0'), type: 'image/png' },
    { name: 'SHIRT-001-1.png', data: red, type: 'image/png' },
    { name: 'CAP-001.png', data: await png('#00f'), type: 'image/png' },
    { name: 'copy-of-red.png', data: red, type: 'image/png' },
    { name: 'notes.txt', data: Buffer.from('hello'), type: 'text/plain' },
  ]);
  const up = await h.request('POST', `/api/projects/${projectId}/media`, { cookie: alice.cookie, payload: mp.payload, headers: mp.headers });
  assert.equal(up.status, 200, up.body);
  assert.equal(up.json.media.length, 5);
  const failed = up.json.media.filter((m: any) => m.status === 'failed');
  assert.equal(failed.length, 1, 'unsupported file recorded as failed upload');
  assert.ok(up.json.media.find((m: any) => m.filename === 'copy-of-red.png').duplicateOf, 'duplicate detected by content hash');
  await h.drainQueue();
  const stats = await h.request('GET', `/api/projects/${projectId}/media/stats`, { cookie: alice.cookie });
  assert.equal(stats.json.stats.failed, 1);
  assert.equal(stats.json.stats.duplicates, 1);
  assert.equal(stats.json.stats.processing, 0);
  // Fix the duplicate SKU first so SHIRT-001 is unambiguous
  await ops(alice.cookie, projectId, [{ op: 'product.update', id: p3, changes: { sku: { value: 'SOCK-001' } } }]);
  const m = await h.request('POST', `/api/projects/${projectId}/media/match`, { cookie: alice.cookie, body: {} });
  assert.equal(m.status, 200, m.body);
  const shirt = m.json.proposals.filter((p: any) => p.productId === p1);
  assert.equal(shirt.length, 2);
  assert.equal(shirt.find((p: any) => p.filename === 'SHIRT-001-1.png').role, 'featured', 'lowest index becomes featured');
  assert.equal(shirt.find((p: any) => p.filename === 'SHIRT-001-2.png').role, 'gallery');
  const cap = m.json.proposals.find((p: any) => p.productId === p2);
  assert.equal(cap.rule, 'exact_sku');
  assert.ok(m.json.unmatched.some((u: any) => u.filename === 'copy-of-red.png'));
  // Apply assignment
  const feat = shirt.find((p: any) => p.role === 'featured');
  const gal = shirt.find((p: any) => p.role === 'gallery');
  const apply = await ops(alice.cookie, projectId, [
    { op: 'product.update', id: p1, changes: { featured_image: { value: feat.mediaId }, gallery_images: { value: [gal.mediaId] } } },
    { op: 'product.update', id: p2, changes: { featured_image: { value: 'CAP-001.png' } } },
  ]);
  assert.ok(apply.json.results.every((x: any) => x.ok), JSON.stringify(apply.json.results));
  const capRow = apply.json.entities.products.find((p: any) => p.id === p2);
  assert.equal(capRow.featured_image, cap.mediaId, 'filename resolves to media id');
  // Thumbnails are served to members only
  const thumbOk = await h.request('GET', `/api/media/${cap.mediaId}/thumb`, { cookie: alice.cookie });
  assert.equal(thumbOk.status, 200);
  assert.equal(thumbOk.headers['content-type'], 'image/webp');
  const thumbNo = await h.request('GET', `/api/media/${cap.mediaId}/thumb`, { cookie: bob.cookie });
  assert.equal(thumbNo.status, 404);
});

test('ZIP upload is extracted in the background; folder names match SKUs', async () => {
  const { makeZip } = await import('./helpers');
  const jpg = await sharp({ create: { width: 20, height: 20, channels: 3, background: '#0aa' } }).jpeg().toBuffer();
  const zip = await makeZip([
    { name: 'SOCK-001/front.jpg', data: jpg },
    { name: '__MACOSX/._front.jpg', data: Buffer.from('junk') },
    { name: 'readme.txt', data: Buffer.from('not an image') },
  ]);
  const mp = h.multipart([{ name: 'images.zip', data: zip, type: 'application/zip' }]);
  const up = await h.request('POST', `/api/projects/${projectId}/media`, { cookie: alice.cookie, payload: mp.payload, headers: mp.headers });
  assert.equal(up.status, 200, up.body);
  assert.equal(up.json.zipJobs.length, 1);
  await h.drainQueue();
  const job = await h.request('GET', `/api/jobs/${up.json.zipJobs[0]}`, { cookie: alice.cookie });
  assert.equal(job.json.job.status, 'completed', job.json.job.error);
  assert.equal(job.json.job.result.images, 1);
  assert.equal(job.json.job.result.skipped, 1, 'non-image skipped, __MACOSX ignored');
  const m = await h.request('POST', `/api/projects/${projectId}/media/match`, { cookie: alice.cookie, body: {} });
  const sock = m.json.proposals.find((p: any) => p.filename === 'front.jpg');
  assert.ok(sock, 'image inside SKU-named folder matched');
  assert.equal(sock.productId, p3);
  assert.equal(sock.rule, 'folder');
});

test('revision history and revert', async () => {
  const before = await h.request('GET', `/api/projects/${projectId}/catalog`, { cookie: alice.cookie });
  const sock = before.json.products.find((p: any) => p.id === p3);
  const r = await ops(alice.cookie, projectId, [{ op: 'product.update', id: p3, changes: { name: { value: 'Wool Sock', prev: casKey('name', sock.name) } } }]);
  const batchId = r.json.batchId;
  const revs = await h.request('GET', `/api/projects/${projectId}/revisions?entityId=${p3}`, { cookie: alice.cookie });
  assert.ok(revs.json.revisions.some((x: any) => x.field === 'name' && x.newValue.v === 'Wool Sock'));
  const rev = await h.request('POST', `/api/projects/${projectId}/revisions/revert`, { cookie: alice.cookie, body: { batchId } });
  assert.equal(rev.status, 200, rev.body);
  assert.equal(rev.json.entities.products.find((p: any) => p.id === p3).name, 'Sock');
});

test('delete is soft and restorable', async () => {
  await ops(alice.cookie, projectId, [{ op: 'product.delete', ids: [p3] }]);
  const del = await h.request('GET', `/api/projects/${projectId}/deleted`, { cookie: alice.cookie });
  assert.ok(del.json.products.some((p: any) => p.id === p3));
  const res = await ops(alice.cookie, projectId, [{ op: 'product.restore', ids: [p3] }]);
  assert.ok(res.json.entities.products.some((p: any) => p.id === p3));
});

test('change feed delivers other users\' edits', async () => {
  const cat = await h.request('GET', `/api/projects/${projectId}/catalog`, { cookie: alice.cookie });
  const cursor = cat.json.cursor;
  await h.request('POST', `/api/projects/${projectId}/ops`, { cookie: alice.cookie, body: { clientId: 'tab-2', ops: [{ op: 'product.update', id: p2, changes: { brand: { value: 'Globex' } } }] } });
  const feed = await h.request('GET', `/api/projects/${projectId}/changes?since=${cursor}&clientId=tab-1`, { cookie: alice.cookie });
  assert.equal(feed.status, 200);
  assert.equal(feed.json.entities.products.find((p: any) => p.id === p2).brand, 'Globex');
  const own = await h.request('GET', `/api/projects/${projectId}/changes?since=${cursor}&clientId=tab-2`, { cookie: alice.cookie });
  assert.equal(own.json.entities, null, 'own changes are not echoed back');
});

let staffCookie: string;
test('submission, review, correction and approval workflow', async () => {
  // super admin creates a product manager and assigns them
  const u = await h.request('POST', '/api/admin/users', { cookie: root, body: { email: 'pm@agency.test', name: 'Pat PM', role: 'admin', password: 'pmpass1234' } });
  assert.equal(u.status, 200, u.body);
  staffCookie = await h.login('pm@agency.test', 'pmpass1234');
  const before = await h.request('GET', `/api/projects/${projectId}`, { cookie: staffCookie });
  assert.equal(before.status, 404, 'unassigned admins cannot see client projects');
  await h.request('PUT', `/api/projects/${projectId}/assignees`, { cookie: root, body: { userIds: [u.json.id] } });

  const sub = await h.request('POST', `/api/projects/${projectId}/workflow`, { cookie: alice.cookie, body: { action: 'submit', note: 'First batch' } });
  assert.equal(sub.status, 200, sub.body);
  assert.equal(sub.json.project.status, 'submitted');
  // client editing is now locked
  const locked = await ops(alice.cookie, projectId, [{ op: 'product.update', id: p2, changes: { brand: { value: 'X' } } }]);
  assert.equal(locked.status, 403);
  // client cannot approve
  const self = await h.request('POST', `/api/projects/${projectId}/workflow`, { cookie: alice.cookie, body: { action: 'approve' } });
  assert.equal(self.status, 403);

  await h.request('POST', `/api/projects/${projectId}/workflow`, { cookie: staffCookie, body: { action: 'start_review' } });
  // cell comment + internal note
  await h.request('POST', `/api/projects/${projectId}/comments`, { cookie: staffCookie, body: { body: 'Price is not a number', productId: p2, field: 'regular_price', kind: 'correction' } });
  await h.request('POST', `/api/projects/${projectId}/comments`, { cookie: staffCookie, body: { body: 'Client is slow, chase on Friday', isInternal: true, kind: 'note' } });
  const rc = await h.request('POST', `/api/projects/${projectId}/workflow`, { cookie: staffCookie, body: { action: 'request_changes', note: 'Fix the cap price' } });
  assert.equal(rc.json.project.status, 'changes_requested');
  const clientComments = await h.request('GET', `/api/projects/${projectId}/comments`, { cookie: alice.cookie });
  assert.ok(clientComments.json.comments.some((c: any) => c.kind === 'correction' && c.field === 'regular_price'));
  assert.ok(!clientComments.json.comments.some((c: any) => c.isInternal), 'internal notes hidden from clients');
  const staffComments = await h.request('GET', `/api/projects/${projectId}/comments`, { cookie: staffCookie });
  assert.ok(staffComments.json.comments.some((c: any) => c.isInternal));
  const notes = await h.request('GET', '/api/notifications', { cookie: alice.cookie });
  assert.ok(notes.json.notifications.some((n: any) => n.type === 'workflow.request_changes'));

  // client corrects and resubmits
  const fix = await ops(alice.cookie, projectId, [{ op: 'product.update', id: p2, changes: { regular_price: { value: '19.99', prev: casKey('regular_price', null, 'abc') } } }]);
  assert.ok(fix.json.results[0].ok, JSON.stringify(fix.json.results[0]));
  const re = await h.request('POST', `/api/projects/${projectId}/workflow`, { cookie: alice.cookie, body: { action: 'submit' } });
  assert.equal(re.json.project.status, 'resubmitted');
  const ap = await h.request('POST', `/api/projects/${projectId}/workflow`, { cookie: staffCookie, body: { action: 'approve', note: 'Looks good' } });
  assert.equal(ap.json.project.status, 'approved');
  const review = await h.request('GET', `/api/projects/${projectId}/review`, { cookie: alice.cookie });
  assert.equal(review.json.submissions.length, 2);
  assert.ok(review.json.submissions.every((s: any) => s.snapshotId), 'each submission keeps a snapshot');
});

function parseCsv(text: string) {
  const r = Papa.parse<Record<string, string>>(text.replace(/^﻿/, ''), { header: true, skipEmptyLines: true });
  return { headers: r.meta.fields ?? [], rows: r.data };
}

async function runExport(cookie: string, platform: string, config?: unknown) {
  const r = await h.request('POST', `/api/projects/${projectId}/exports`, { cookie, body: { platform, config } });
  assert.equal(r.status, 200, r.body);
  await h.drainQueue();
  const job = await h.request('GET', `/api/exports/${r.json.id}`, { cookie });
  assert.equal(job.json.export.status, 'completed', job.json.export.error);
  const file = await h.request('GET', `/api/exports/${r.json.id}/download`, { cookie });
  assert.equal(file.status, 200);
  return { job: job.json.export, file };
}

test('Shopify CSV export: handles, options, variants, compare-at prices, images', async () => {
  const { file, job } = await runExport(alice.cookie, 'shopify');
  const { headers, rows } = parseCsv(file.body);
  for (const hdr of ['Handle', 'Title', 'Body (HTML)', 'Option1 Name', 'Option1 Value', 'Variant SKU', 'Variant Price', 'Variant Compare At Price', 'Image Src', 'Status'])
    assert.ok(headers.includes(hdr), `missing ${hdr}`);
  const shirtRows = rows.filter((r) => r.Handle === 'premium-t-shirt');
  assert.equal(shirtRows.filter((r) => r['Variant SKU']).length, 6, 'one row per variant');
  assert.equal(shirtRows[0].Title, 'Premium T-Shirt');
  assert.equal(shirtRows[0]['Option1 Name'], 'Size');
  assert.equal(shirtRows[1].Title, '', 'only first row carries product fields');
  assert.ok(shirtRows[0]['Image Src'].startsWith('https://cdn.example.com/files/'));
  const cap = rows.find((r) => r.Handle === 'cap-blue')!;
  assert.equal(cap['Option1 Value'], 'Default Title');
  assert.equal(cap['Variant Price'], '19.99');
  assert.equal(cap['Variant Inventory Qty'], '12');
  assert.equal(job.report.stats.products, 3);
  const proj = await h.request('GET', `/api/projects/${projectId}`, { cookie: alice.cookie });
  assert.equal(proj.json.project.status, 'exported');
});

test('WooCommerce CSV export: variable parent + variation rows referencing parent SKU', async () => {
  const { file } = await runExport(alice.cookie, 'woocommerce');
  const { headers, rows } = parseCsv(file.body);
  for (const hdr of ['Type', 'SKU', 'Name', 'Published', 'Regular price', 'Categories', 'Images', 'Parent', 'Attribute 1 name', 'Attribute 1 value(s)', 'Attribute 1 global'])
    assert.ok(headers.includes(hdr), `missing ${hdr}`);
  const parent = rows.find((r) => r.SKU === 'SHIRT-001')!;
  assert.equal(parent.Type, 'variable');
  assert.equal(parent['Attribute 1 name'], 'Size');
  assert.equal(parent['Attribute 1 value(s)'], 'S, M, L');
  const vars = rows.filter((r) => r.Type === 'variation');
  assert.equal(vars.length, 6);
  assert.ok(vars.every((v) => v.Parent === 'SHIRT-001'));
  assert.ok(vars.every((v) => v['Regular price'] === '1299.50'));
  assert.equal(parent.Tags, 'summer, cotton');
});

test('custom export profile: rename, exclude, reorder, custom field column, saved for reuse', async () => {
  const exporters = await h.request('GET', '/api/exporters', { cookie: alice.cookie });
  assert.ok(exporters.json.exporters.length >= 7);
  const orgId = alice.user.memberships[0].orgId;
  const columns = [
    { source: 'sku', header: 'Article', include: true },
    { source: 'name', header: 'Product', include: true },
    { source: 'field:brand', header: 'Maker', include: true },
    { source: 'const:ACME-FEED', header: 'Feed', include: true },
    { source: 'description', header: 'Description', include: false },
  ];
  const prof = await h.request('POST', '/api/export-profiles', { cookie: alice.cookie, body: { name: 'WooCommerce Client A', platform: 'woocommerce', orgId, config: { columns } } });
  assert.equal(prof.status, 200, prof.body);
  const r = await h.request('POST', `/api/projects/${projectId}/exports`, { cookie: alice.cookie, body: { platform: 'woocommerce', profileId: prof.json.profile.id } });
  await h.drainQueue();
  const file = await h.request('GET', `/api/exports/${r.json.id}/download`, { cookie: alice.cookie });
  const { headers, rows } = parseCsv(file.body);
  assert.deepEqual(headers.slice(0, 4), ['Article', 'Product', 'Maker', 'Feed']);
  assert.ok(!headers.includes('Description'));
  assert.ok(headers.includes('Type'), 'unmapped platform columns are appended, never silently dropped');
  assert.equal(rows.find((x) => x.Article === 'CAP-001')!.Maker, 'Globex');
  // Bob cannot use Alice's org profile
  const bobProfiles = await h.request('GET', '/api/export-profiles', { cookie: bob.cookie });
  assert.ok(!bobProfiles.json.profiles.some((p: any) => p.id === prof.json.profile.id));
});

test('Magento, BigCommerce, generic CSV, XLSX and JSON exports run', async () => {
  for (const platform of ['magento', 'bigcommerce', 'generic_csv', 'xlsx', 'json']) {
    const { file, job } = await runExport(alice.cookie, platform);
    assert.ok(file.raw.length > 100, platform);
    if (platform === 'magento') {
      const { rows } = parseCsv(file.body);
      const conf = rows.find((r) => r.sku === 'SHIRT-001')!;
      assert.equal(conf.product_type, 'configurable');
      assert.ok(conf.configurable_variations.includes('sku=SHIRT-001-S-BLACK,size=S,color=Black'));
      assert.equal(rows.filter((r) => r.visibility === 'Not Visible Individually').length, 6);
    }
    if (platform === 'json') {
      const doc = JSON.parse(file.body);
      assert.equal(doc.products.find((p: any) => p.sku === 'SHIRT-001').variations.length, 6);
    }
    if (platform === 'xlsx') assert.equal(file.raw.subarray(0, 2).toString(), 'PK');
    assert.ok(job.report.stats);
  }
});

test('reopen, then CSV import with upsert by SKU and variation rows', async () => {
  await h.request('POST', `/api/projects/${projectId}/workflow`, { cookie: staffCookie, body: { action: 'reopen' } });
  const csv = [
    'Product Name,SKU,Price,Category,Parent SKU,Variation Color,Stock',
    'Cap Blue,CAP-001,24.00,Hats,,,5',
    'Linen Shirt,LIN-1,49,Shirts,,,',
    ',LIN-1-RED,52,,LIN-1,Red,3',
    ',LIN-1-BLU,52,,LIN-1,Blue,4',
  ].join('\n');
  const mp = h.multipart([{ name: 'products.csv', data: Buffer.from(csv), type: 'text/csv' }], 'file');
  const up = await h.request('POST', `/api/projects/${projectId}/imports`, { cookie: alice.cookie, payload: mp.payload, headers: mp.headers });
  assert.equal(up.status, 200, up.body);
  assert.equal(up.json.mapping['Product Name'], 'name');
  assert.equal(up.json.mapping['Price'], 'regular_price');
  assert.equal(up.json.mapping['Parent SKU'], 'parent_sku');
  assert.equal(up.json.mapping['Variation Color'], 'vattr:Color');
  // Category text is imported through the category column
  const start = await h.request('POST', `/api/imports/${up.json.id}/start`, { cookie: alice.cookie, body: { mapping: up.json.mapping, options: { mode: 'upsert', skipEmpty: true } } });
  assert.equal(start.status, 200, start.body);
  await h.drainQueue();
  const job = await h.request('GET', `/api/imports/${up.json.id}`, { cookie: alice.cookie });
  assert.equal(job.json.import.status, 'completed', JSON.stringify(job.json.import));
  assert.equal(job.json.import.report.productsUpdated, 1);
  assert.equal(job.json.import.report.productsCreated, 1);
  assert.equal(job.json.import.report.variationsCreated, 2);
  const cat = await h.request('GET', `/api/projects/${projectId}/catalog`, { cookie: alice.cookie });
  const cap = cat.json.products.find((p: any) => p.sku === 'CAP-001');
  assert.equal(cap.regular_price, 24);
  assert.equal(cap.name, 'Cap Blue');
  const lin = cat.json.products.find((p: any) => p.sku === 'LIN-1');
  assert.equal(lin.product_type, 'variable');
  const shirts = cat.json.categories.find((c: any) => c.name === 'Shirts');
  assert.ok(shirts, 'category created from text');
  assert.equal(lin.category_id, shirts.id);
  assert.equal(cat.json.variations.filter((v: any) => v.productId === lin.id).length, 2);
});

test('snapshot restore brings back the submitted version (and is itself undoable)', async () => {
  const snaps = await h.request('GET', `/api/projects/${projectId}/snapshots`, { cookie: alice.cookie });
  const firstSubmission = snaps.json.snapshots.find((s: any) => s.label === 'Submission #1');
  assert.ok(firstSubmission);
  const r = await h.request('POST', `/api/snapshots/${firstSubmission.id}/restore`, { cookie: alice.cookie, body: {} });
  assert.equal(r.status, 200, r.body);
  await h.drainQueue();
  const job = await h.request('GET', `/api/jobs/${r.json.jobId}`, { cookie: alice.cookie });
  assert.equal(job.json.job.status, 'completed', job.json.job.error);
  assert.equal(job.json.job.result.failed, 0, JSON.stringify(job.json.job.result));
  const cat = await h.request('GET', `/api/projects/${projectId}/catalog`, { cookie: alice.cookie });
  assert.ok(!cat.json.products.some((p: any) => p.sku === 'LIN-1'), 'product added later is removed (soft)');
  const cap = cat.json.products.find((p: any) => p.id === p2);
  assert.equal(cap.invalid.regular_price, 'abc', 'raw invalid value restored exactly');
  const after = await h.request('GET', `/api/projects/${projectId}/snapshots`, { cookie: alice.cookie });
  assert.ok(after.json.snapshots.some((s: any) => s.kind === 'pre_restore'));
});
