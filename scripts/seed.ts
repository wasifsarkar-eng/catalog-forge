// Demo data via the HTTP API (the server must be running: npm run dev / npm start).
//   npm run seed
// Creates a client org, a product manager, and a "Summer Collection" project
// with products, variations, generated images, comments and an export profile.

import crypto from 'node:crypto';
import sharp from 'sharp';
import { Client, waitFor } from './lib/client';

const ADMIN_EMAIL = process.env.ADMIN_EMAIL || 'admin@example.com';
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'admin12345';
const uid = () => crypto.randomUUID();

const COLORS: Record<string, string> = { Black: '#222', White: '#eee', Red: '#c0392b', Blue: '#2e5aac', Green: '#2e8b57', Grey: '#888' };
const PRODUCTS = [
  ['Premium Cotton T-Shirt', 'TEE', 'Tops', 'T-Shirts', 24.9],
  ['Organic V-Neck Tee', 'VNK', 'Tops', 'T-Shirts', 27.5],
  ['Linen Summer Shirt', 'LIN', 'Tops', 'Shirts', 59],
  ['Oxford Button-Down', 'OXF', 'Tops', 'Shirts', 64],
  ['Relaxed Chino Shorts', 'CHS', 'Bottoms', 'Shorts', 45],
  ['Denim Shorts', 'DNS', 'Bottoms', 'Shorts', 49],
  ['Tailored Linen Trousers', 'LTR', 'Bottoms', 'Trousers', 89],
  ['Lightweight Hoodie', 'HOD', 'Tops', 'Sweatshirts', 69],
  ['Swim Shorts', 'SWM', 'Bottoms', 'Swimwear', 39],
  ['Canvas Tote Bag', 'TOT', 'Accessories', 'Bags', 19],
  ['Straw Sun Hat', 'HAT', 'Accessories', 'Hats', 29],
  ['Cotton Socks 3-Pack', 'SCK', 'Accessories', 'Socks', 14.5],
] as const;

async function png(color: string, label: string) {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="800" height="800"><rect width="800" height="800" fill="${color}"/><text x="400" y="420" font-size="64" text-anchor="middle" font-family="Arial" fill="${color === '#eee' ? '#333' : '#fff'}">${label}</text></svg>`;
  return sharp(Buffer.from(svg)).jpeg({ quality: 80 }).toBuffer();
}

async function main() {
  const admin = await new Client().login(ADMIN_EMAIL, ADMIN_PASSWORD);
  console.log('Signed in as super admin');
  // Product manager
  await admin.post('/api/admin/users', { email: 'pm@example.com', name: 'Pat Manager', role: 'admin', password: 'manager12345' }).catch(() => {});
  const client = await new Client().registerOrLogin('Casey Client', 'client@example.com', 'client12345', 'Sunny Apparel Co.');
  const me = await client.get('/api/auth/me');
  const orgId = me.user.memberships[0].orgId;
  const { templates } = await client.get('/api/templates');
  const clothing = templates.find((t: any) => t.name === 'Clothing');
  const { id: projectId } = await client.post('/api/projects', { orgId, name: 'Summer Collection 2026', description: 'Spring/summer apparel launch', templateId: clothing.id });
  console.log('Project', projectId);
  const cat = await client.get(`/api/projects/${projectId}/catalog`);
  const cf = Object.fromEntries(cat.customFields.map((c: any) => [c.name, c.id]));

  // Products (a few deliberately incomplete / invalid so validation has something to show)
  const ops: any[] = [];
  const ids: string[] = [];
  PRODUCTS.forEach(([name, code, category, sub, price], i) => {
    const id = uid();
    ids.push(id);
    const variable = i < 9;
    const values: Record<string, unknown> = {
      name,
      sku: `SUN-${code}`,
      product_type: variable ? 'variable' : 'simple',
      brand: 'Sunny Apparel',
      category,
      subcategory: sub,
      regular_price: i === 4 ? '49,90 EUR' : price,
      description: i === 5 ? '' : `${name} made for warm days. Breathable, soft and easy to care for.\n\nMachine washable at 30°C.`,
      short_description: `${name} for summer`,
      tags: i % 2 ? 'summer, bestseller' : 'summer, new',
      stock_quantity: variable ? null : 120,
      manage_stock: true,
      status: 'published',
      visibility: 'visible',
      weight: 0.3,
      barcode: i === 7 ? '4006381333931' : '',
      [`cf:${cf['Material']}`]: i === 2 || i === 6 ? 'Linen' : i === 11 ? '' : 'Cotton',
      [`cf:${cf['Gender']}`]: 'Unisex',
      attributes: variable ? `Size: S, M, L, XL; Color: ${['Black', 'White', 'Blue'].slice(0, 2 + (i % 2)).join(', ')}` : '',
    };
    ops.push({ op: 'product.create', id, values });
  });
  await client.post(`/api/projects/${projectId}/ops`, { clientId: 'seed', ops });
  for (const id of ids.slice(0, 9)) await client.post(`/api/projects/${projectId}/ops`, { clientId: 'seed', ops: [{ op: 'variation.generate', productId: id }] });
  console.log(`Created ${ids.length} products with variations`);

  // Images named after SKUs: SUN-TEE-1.jpg, SUN-TEE-2.jpg … (a couple left unmatched)
  const files: { name: string; data: Buffer; type: string }[] = [];
  for (const [i, [, code]] of PRODUCTS.entries()) {
    if (i === 10) continue; // hat has no image → "missing image"
    const colors = Object.values(COLORS);
    files.push({ name: `SUN-${code}-1.jpg`, data: await png(colors[i % colors.length], code), type: 'image/jpeg' });
    if (i % 3 === 0) files.push({ name: `SUN-${code}-2.jpg`, data: await png(colors[(i + 2) % colors.length], `${code} back`), type: 'image/jpeg' });
  }
  files.push({ name: 'lifestyle-beach.jpg', data: await png('#e5b96a', 'Beach'), type: 'image/jpeg' });
  await client.upload(`/api/projects/${projectId}/media`, files);
  await waitFor(async () => (await client.get(`/api/projects/${projectId}/media/stats`)).stats.processing === 0, 120_000);
  const match = await client.post(`/api/projects/${projectId}/media/match`, {});
  const byProduct = new Map<string, any[]>();
  for (const p of match.proposals) byProduct.set(p.productId, [...(byProduct.get(p.productId) ?? []), p]);
  const imgOps = [...byProduct.entries()].map(([productId, list]) => ({
    op: 'product.update',
    id: productId,
    changes: {
      featured_image: { value: list.find((x: any) => x.role === 'featured')?.mediaId ?? null },
      gallery_images: { value: list.filter((x: any) => x.role === 'gallery').map((x: any) => x.mediaId) },
    },
  }));
  await client.post(`/api/projects/${projectId}/ops`, { clientId: 'seed', ops: imgOps });
  console.log(`Uploaded ${files.length} images, matched ${match.proposals.length}`);

  // Collection + comment from the team
  const pm = await new Client().login('pm@example.com', 'manager12345').catch(() => null);
  const { users } = await admin.get('/api/admin/users?role=admin');
  const pmUser = users.find((u: any) => u.email === 'pm@example.com');
  if (pmUser) await admin.put(`/api/projects/${projectId}/assignees`, { userIds: [pmUser.id] });
  const collectionId = uid();
  await client.post(`/api/projects/${projectId}/ops`, { clientId: 'seed', ops: [{ op: 'collection.upsert', id: collectionId, name: 'Launch week' }, { op: 'collection.setProducts', id: collectionId, productIds: ids.slice(0, 4), mode: 'add' }] });
  if (pm) await pm.post(`/api/projects/${projectId}/comments`, { body: 'Please double-check the price format on the chino shorts.', productId: ids[4], field: 'regular_price', kind: 'correction' });

  // A second, empty project from the General template
  const general = templates.find((t: any) => t.name === 'General Products');
  await client.post('/api/projects', { orgId, name: 'Accessories Restock', templateId: general.id });

  console.log('\nDemo ready:');
  console.log(`  Super admin   ${ADMIN_EMAIL} / ${ADMIN_PASSWORD}`);
  console.log('  Product mgr   pm@example.com / manager12345');
  console.log('  Client        client@example.com / client12345');
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
