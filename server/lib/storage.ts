// Object storage abstraction: local filesystem (default) or any S3-compatible
// service (AWS S3, Cloudflare R2, MinIO, DigitalOcean Spaces...).

import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { config } from '../config';

export interface Storage {
  put(key: string, data: Buffer, contentType?: string): Promise<void>;
  putFile(key: string, filePath: string, contentType?: string): Promise<void>;
  get(key: string): Promise<Buffer>;
  stream(key: string): Promise<Readable>;
  /** Returns a local path for the object (downloading to a temp file if needed). */
  localPath(key: string): Promise<{ path: string; cleanup: () => Promise<void> }>;
  delete(key: string): Promise<void>;
  exists(key: string): Promise<boolean>;
}

function safeKey(key: string) {
  if (key.includes('..') || path.isAbsolute(key)) throw new Error('Invalid storage key');
  return key;
}

class LocalStorage implements Storage {
  constructor(private root: string) {
    fs.mkdirSync(root, { recursive: true });
  }
  private p(key: string) {
    return path.join(this.root, safeKey(key));
  }
  async put(key: string, data: Buffer) {
    const p = this.p(key);
    await fsp.mkdir(path.dirname(p), { recursive: true });
    await fsp.writeFile(p, data);
  }
  async putFile(key: string, filePath: string) {
    const p = this.p(key);
    await fsp.mkdir(path.dirname(p), { recursive: true });
    await fsp.copyFile(filePath, p);
  }
  get(key: string) {
    return fsp.readFile(this.p(key));
  }
  async stream(key: string) {
    await fsp.access(this.p(key));
    return fs.createReadStream(this.p(key));
  }
  async localPath(key: string) {
    return { path: this.p(key), cleanup: async () => {} };
  }
  async delete(key: string) {
    await fsp.rm(this.p(key), { force: true });
  }
  async exists(key: string) {
    try {
      await fsp.access(this.p(key));
      return true;
    } catch {
      return false;
    }
  }
}

class S3Storage implements Storage {
  private clientPromise: Promise<any>;
  constructor(private bucket: string) {
    this.clientPromise = import('@aws-sdk/client-s3').then((m) => ({
      m,
      client: new m.S3Client({
        region: config.storage.s3Region,
        endpoint: config.storage.s3Endpoint || undefined,
        forcePathStyle: !!config.storage.s3Endpoint,
      }),
    }));
  }
  async put(key: string, data: Buffer, contentType?: string) {
    const { m, client } = await this.clientPromise;
    await client.send(new m.PutObjectCommand({ Bucket: this.bucket, Key: safeKey(key), Body: data, ContentType: contentType }));
  }
  async putFile(key: string, filePath: string, contentType?: string) {
    const { m, client } = await this.clientPromise;
    const stat = await fsp.stat(filePath);
    await client.send(
      new m.PutObjectCommand({ Bucket: this.bucket, Key: safeKey(key), Body: fs.createReadStream(filePath), ContentLength: stat.size, ContentType: contentType }),
    );
  }
  async stream(key: string): Promise<Readable> {
    const { m, client } = await this.clientPromise;
    const r = await client.send(new m.GetObjectCommand({ Bucket: this.bucket, Key: safeKey(key) }));
    return r.Body as Readable;
  }
  async get(key: string) {
    const s = await this.stream(key);
    const chunks: Buffer[] = [];
    for await (const c of s) chunks.push(Buffer.from(c));
    return Buffer.concat(chunks);
  }
  async localPath(key: string) {
    const tmp = path.join(os.tmpdir(), `cf-${Date.now()}-${Math.random().toString(36).slice(2)}`);
    await pipeline(await this.stream(key), fs.createWriteStream(tmp));
    return { path: tmp, cleanup: () => fsp.rm(tmp, { force: true }) };
  }
  async delete(key: string) {
    const { m, client } = await this.clientPromise;
    await client.send(new m.DeleteObjectCommand({ Bucket: this.bucket, Key: safeKey(key) }));
  }
  async exists(key: string) {
    const { m, client } = await this.clientPromise;
    try {
      await client.send(new m.HeadObjectCommand({ Bucket: this.bucket, Key: safeKey(key) }));
      return true;
    } catch {
      return false;
    }
  }
}

let instance: Storage | null = null;
export function storage(): Storage {
  if (!instance) {
    instance = config.storage.driver === 's3' ? new S3Storage(config.storage.s3Bucket) : new LocalStorage(config.storage.localDir);
  }
  return instance;
}

export function setStorageRoot(dir: string) {
  instance = new LocalStorage(dir);
}
