// Test harness: in-memory PostgreSQL (PGlite), temp storage, Fastify inject.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cf-test-'));
process.env.DATA_DIR = tmp;
process.env.STORAGE_DIR = path.join(tmp, 'storage');
process.env.ADMIN_EMAIL = 'root@test.local';
process.env.ADMIN_PASSWORD = 'rootpass123';
process.env.PUBLIC_BASE_URL = 'https://cdn.example.com';

/** Minimal ZIP writer (stored entries) for tests and load scripts. */
export async function makeZip(entries: { name: string; data: Buffer }[]): Promise<Buffer> {
  const zlib = await import('node:zlib');
  const local: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const e of entries) {
    const name = Buffer.from(e.name);
    const crc = (zlib as any).crc32(e.data) >>> 0;
    const h = Buffer.alloc(30);
    h.writeUInt32LE(0x04034b50, 0);
    h.writeUInt16LE(20, 4);
    h.writeUInt32LE(crc, 14);
    h.writeUInt32LE(e.data.length, 18);
    h.writeUInt32LE(e.data.length, 22);
    h.writeUInt16LE(name.length, 26);
    local.push(h, name, e.data);
    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50, 0);
    c.writeUInt16LE(20, 4);
    c.writeUInt16LE(20, 6);
    c.writeUInt32LE(crc, 16);
    c.writeUInt32LE(e.data.length, 20);
    c.writeUInt32LE(e.data.length, 24);
    c.writeUInt16LE(name.length, 28);
    c.writeUInt32LE(offset, 42);
    central.push(c, name);
    offset += 30 + name.length + e.data.length;
  }
  const cd = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(cd.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...local, cd, end]);
}

export async function setup() {
  const { initDb } = await import('../server/db/index');
  const { migrate } = await import('../server/db/migrate');
  const { ensureSystemData } = await import('../server/db/seed');
  const { buildApp } = await import('../server/app');
  const d = await initDb({ memory: true });
  await migrate(d);
  await ensureSystemData();
  const app = await buildApp();
  const { drainQueue } = await import('../server/lib/queue');

  async function request(method: string, url: string, opts: { body?: unknown; cookie?: string; payload?: Buffer; headers?: Record<string, string> } = {}) {
    const res = await app.inject({
      method: method as any,
      url,
      headers: {
        'x-requested-with': 'CatalogForge',
        ...(opts.cookie ? { cookie: opts.cookie } : {}),
        ...(opts.body !== undefined ? { 'content-type': 'application/json' } : {}),
        ...(opts.headers ?? {}),
      },
      payload: opts.payload ?? (opts.body !== undefined ? JSON.stringify(opts.body) : undefined),
    });
    let json: any = null;
    try {
      json = res.json();
    } catch {
      /* not json */
    }
    return { status: res.statusCode, json, body: res.body, raw: res.rawPayload, headers: res.headers, cookies: res.cookies };
  }

  async function login(email: string, password: string) {
    const r = await request('POST', '/api/auth/login', { body: { email, password } });
    if (r.status !== 200) throw new Error(`login failed ${r.status} ${r.body}`);
    const c = r.cookies.find((x: any) => x.name === 'cf_sid');
    return `cf_sid=${c!.value}`;
  }

  async function register(name: string, email: string, org: string) {
    const r = await request('POST', '/api/auth/register', { body: { name, email, password: 'password123', organizationName: org } });
    if (r.status !== 200) throw new Error(`register failed ${r.status} ${r.body}`);
    const c = r.cookies.find((x: any) => x.name === 'cf_sid');
    const cookie = `cf_sid=${c!.value}`;
    const me = await request('GET', '/api/auth/me', { cookie });
    return { cookie, user: me.json.user };
  }

  function multipart(files: { name: string; data: Buffer; type?: string }[], field = 'files') {
    const boundary = '----cftest' + Math.random().toString(16).slice(2);
    const parts: Buffer[] = [];
    for (const f of files) {
      parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${field}"; filename="${f.name}"\r\nContent-Type: ${f.type ?? 'application/octet-stream'}\r\n\r\n`));
      parts.push(f.data);
      parts.push(Buffer.from('\r\n'));
    }
    parts.push(Buffer.from(`--${boundary}--\r\n`));
    return { payload: Buffer.concat(parts), headers: { 'content-type': `multipart/form-data; boundary=${boundary}` } };
  }

  return { app, request, login, register, multipart, drainQueue, db: d, tmp };
}
