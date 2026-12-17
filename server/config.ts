import path from 'node:path';
import fs from 'node:fs';

// Minimal .env loader (no dependency)
const envFile = path.resolve(process.cwd(), '.env');
if (fs.existsSync(envFile)) {
  for (const line of fs.readFileSync(envFile, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
}

const dataDir = path.resolve(process.env.DATA_DIR || './data');

export const config = {
  env: process.env.NODE_ENV || 'development',
  isProd: process.env.NODE_ENV === 'production',
  port: Number(process.env.PORT || 4000),
  host: process.env.HOST || '0.0.0.0',
  dataDir,
  /** postgres://... — when absent, an embedded PostgreSQL (PGlite) database is used */
  databaseUrl: process.env.DATABASE_URL || '',
  pgliteDir: process.env.PGLITE_DIR || path.join(dataDir, 'pgdata'),
  storage: {
    driver: (process.env.STORAGE_DRIVER || (process.env.S3_BUCKET ? 's3' : 'local')) as 'local' | 's3',
    localDir: process.env.STORAGE_DIR || path.join(dataDir, 'storage'),
    s3Bucket: process.env.S3_BUCKET || '',
    s3Region: process.env.S3_REGION || 'us-east-1',
    s3Endpoint: process.env.S3_ENDPOINT || '',
    s3PublicBaseUrl: process.env.S3_PUBLIC_BASE_URL || '',
  },
  /** Absolute base URL used for image URLs in exported CSV files */
  publicBaseUrl: (process.env.PUBLIC_BASE_URL || `http://localhost:${process.env.PORT || 4000}`).replace(/\/$/, ''),
  appBaseUrl: (process.env.APP_BASE_URL || 'http://localhost:5173').replace(/\/$/, ''),
  sessionDays: Number(process.env.SESSION_DAYS || 14),
  /** Run the background worker inside the API process (always true with embedded DB) */
  inlineWorker: process.env.INLINE_WORKER ? process.env.INLINE_WORKER === 'true' : true,
  workerConcurrency: Number(process.env.WORKER_CONCURRENCY || 3),
  smtpUrl: process.env.SMTP_URL || '',
  mailFrom: process.env.MAIL_FROM || 'Catalog Forge <no-reply@localhost>',
  allowRegistration: process.env.ALLOW_REGISTRATION !== 'false',
  bootstrapAdminEmail: process.env.ADMIN_EMAIL || 'admin@example.com',
  bootstrapAdminPassword: process.env.ADMIN_PASSWORD || 'admin12345',
  maxUploadBytes: Number(process.env.MAX_UPLOAD_MB || 50) * 1024 * 1024,
  maxZipBytes: Number(process.env.MAX_ZIP_MB || 2048) * 1024 * 1024,
};
