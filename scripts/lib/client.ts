// Minimal HTTP client for scripts (talks to a running server like a browser would).
export class Client {
  cookie = '';
  constructor(public base = process.env.BASE_URL || 'http://localhost:4000') {}

  async req<T = any>(method: string, path: string, body?: unknown, raw?: { body: BodyInit; headers: Record<string, string> }): Promise<T> {
    const res = await fetch(this.base + path, {
      method,
      headers: { 'X-Requested-With': 'CatalogForge', ...(this.cookie ? { cookie: this.cookie } : {}), ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...(raw?.headers ?? {}) },
      body: raw?.body ?? (body !== undefined ? JSON.stringify(body) : undefined),
    });
    const set = res.headers.get('set-cookie');
    if (set) {
      const m = set.match(/cf_sid=([^;]+)/);
      if (m) this.cookie = `cf_sid=${m[1]}`;
    }
    const text = await res.text();
    const data = text ? (() => { try { return JSON.parse(text); } catch { return text; } })() : null;
    if (!res.ok) throw new Error(`${method} ${path} → ${res.status}: ${typeof data === 'object' ? data?.error : data}`);
    return data as T;
  }
  get<T = any>(p: string) { return this.req<T>('GET', p); }
  post<T = any>(p: string, b: unknown = {}) { return this.req<T>('POST', p, b); }
  put<T = any>(p: string, b: unknown) { return this.req<T>('PUT', p, b); }

  async login(email: string, password: string) {
    await this.post('/api/auth/login', { email, password });
    return this;
  }
  async registerOrLogin(name: string, email: string, password: string, org: string) {
    try {
      await this.post('/api/auth/register', { name, email, password, organizationName: org });
    } catch {
      await this.login(email, password);
    }
    return this;
  }
  async upload(path: string, files: { name: string; data: Buffer; type: string }[], field = 'files') {
    const fd = new FormData();
    for (const f of files) fd.append(field, new Blob([new Uint8Array(f.data)], { type: f.type }), f.name);
    return this.req('POST', path, undefined, { body: fd, headers: {} });
  }
}

export async function waitFor(fn: () => Promise<boolean>, timeoutMs = 600_000, every = 1000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    if (await fn()) return true;
    await new Promise((r) => setTimeout(r, every));
  }
  throw new Error('Timed out');
}
