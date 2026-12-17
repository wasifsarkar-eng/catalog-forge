import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseNumber, parseBoolean, parseDate, parseEnum, PRODUCT_FIELD_MAP, emptyProduct, emptyVariation } from '../shared/fields';
import { parseAttributesText, cartesian, variationSku } from '../shared/attributes';
import { matchImages } from '../shared/matching';
import { validateCatalog, computeCompletion, resolveCompletionConfig, isValidGtin } from '../shared/validation';

test('number parsing keeps invalid input instead of guessing', () => {
  assert.deepEqual(parseNumber('$1,299.50'), { value: 1299.5 });
  assert.deepEqual(parseNumber(' 12 '), { value: 12 });
  assert.equal(parseNumber('12,99').invalid, '12,99'); // ambiguous decimal comma is flagged, not converted
  assert.equal(parseNumber('abc').invalid, 'abc');
  assert.equal(parseNumber('1.5', true).invalid, '1.5');
});

test('boolean, enum and date parsing accept common spreadsheet spellings', () => {
  assert.equal(parseBoolean('Yes').value, true);
  assert.equal(parseBoolean('0').value, false);
  assert.equal(parseBoolean('maybe').invalid, 'maybe');
  assert.equal(parseEnum('In Stock', PRODUCT_FIELD_MAP.get('stock_status')!.options!).value, 'instock');
  assert.equal(parseEnum('sold out', PRODUCT_FIELD_MAP.get('stock_status')!.options!).value, 'outofstock');
  assert.equal(parseDate('2026-3-5').value, '2026-03-05');
  assert.equal(parseDate('25/12/2026').value, '2026-12-25');
  assert.equal(parseDate('45658').value, '2025-01-01'); // Excel serial date
  assert.ok(parseDate('next tuesday').invalid);
});

test('attribute text and combinations', () => {
  const r = parseAttributesText('Size: S, M, L; Color: Black | White');
  assert.deepEqual(r.attrs, [{ name: 'Size', values: ['S', 'M', 'L'] }, { name: 'Color', values: ['Black', 'White'] }]);
  assert.ok(parseAttributesText('just text').error);
  assert.equal(cartesian([{ attributeId: 'a', values: ['S', 'M', 'L', 'XL'] }, { attributeId: 'b', values: ['Black', 'White', 'Red'] }]).length, 12);
  assert.equal(variationSku('TEE-1', ['XL', 'Navy Blue']), 'TEE-1-XL-NAVYBLUE');
});

test('image matching: exact, numbered, longest SKU wins, barcode, ambiguous', () => {
  const products = [
    emptyProduct('p1', { sku: 'SHIRT-001' }),
    emptyProduct('p2', { sku: 'SHIRT-001-RED' }),
    emptyProduct('p3', { sku: 'CAP', barcode: '4006381333931' }),
    emptyProduct('p4', { sku: 'DUP' }),
    emptyProduct('p5', { sku: 'dup' }),
  ];
  const variations = [emptyVariation('v1', 'p1', { sku: 'SHIRT-001-S' })];
  const media = ['SHIRT-001-2.jpg', 'SHIRT-001-1.jpg', 'SHIRT-001-RED.png', 'SHIRT-001-S.webp', '4006381333931.jpg', 'DUP-1.jpg', 'random.jpg'].map((f, i) => ({ id: `m${i}`, filename: f }));
  const { proposals, unmatched } = matchImages({ media, products, variations });
  const by = Object.fromEntries(proposals.map((p) => [p.filename, p]));
  assert.equal(by['SHIRT-001-1.jpg'].role, 'featured');
  assert.equal(by['SHIRT-001-2.jpg'].role, 'gallery');
  assert.equal(by['SHIRT-001-RED.png'].productId, 'p2', 'longer SKU wins over SHIRT-001 + {any}');
  assert.equal(by['SHIRT-001-S.webp'].variationId, 'v1');
  assert.equal(by['4006381333931.jpg'].rule, 'barcode');
  assert.ok(unmatched.some((u) => u.filename === 'DUP-1.jpg' && /more than one/.test(u.reason)));
  assert.ok(unmatched.some((u) => u.filename === 'random.jpg'));
});

test('validation & completion: optional fields never count, duplicates flagged across products and variations', () => {
  assert.ok(isValidGtin('4006381333931'));
  assert.ok(!isValidGtin('4006381333932'));
  const cfg = resolveCompletionConfig({ requiredFields: ['name', 'sku', 'regular_price'], variationRequiredFields: ['sku'] });
  const products = [
    emptyProduct('a', { name: 'A', sku: 'X', regular_price: 10 }),
    emptyProduct('b', { name: 'B', sku: 'Y' }),
    emptyProduct('c', { name: 'C', sku: 'V', product_type: 'variable', attributes: [{ attributeId: 'size', name: 'Size', values: ['S'], variation: true, visible: true }] }),
  ];
  const variations = [emptyVariation('v', 'c', { sku: 'X', attrs: { size: 'S' } })];
  const data = { products, variations, categories: [], attributes: [], customFields: [], mediaIds: new Set<string>() };
  const v = validateCatalog(data, { completion: cfg, rules: [] });
  assert.ok(v.issues.some((i) => i.id === 'a' && i.code === 'duplicate_sku'));
  assert.ok(v.issues.some((i) => i.id === 'v' && i.code === 'duplicate_sku'));
  assert.ok(v.issues.some((i) => i.id === 'b' && i.field === 'regular_price' && i.code === 'required'));
  assert.ok(!v.issues.some((i) => i.field === 'description'), 'optional fields are not errors');
  const c = computeCompletion(data, cfg, v);
  assert.equal(c.summary.totalProducts, 3);
  assert.equal(c.summary.completeProducts, 0); // a & c have duplicate errors, b missing price
  assert.equal(c.summary.missing.find((m) => m.field === 'regular_price')?.count, 1, 'variable products do not need a parent price');
});
