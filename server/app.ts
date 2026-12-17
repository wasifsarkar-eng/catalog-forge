import Fastify, { type FastifyInstance } from 'fastify';
import cookie from '@fastify/cookie';
import multipart from '@fastify/multipart';
import fastifyStatic from '@fastify/static';
import fs from 'node:fs';
import path from 'node:path';
import { config } from './config';
import { authenticate } from './lib/auth';
import { HttpError } from './lib/errors';
import { authRoutes } from './routes/auth';
import { projectRoutes } from './routes/projects';
import { catalogRoutes } from './routes/catalog';
import { mediaRoutes } from './routes/media';
import { workflowRoutes } from './routes/workflow';
import { exportRoutes } from './routes/exports';
import { importRoutes } from './routes/imports';
import { templateRoutes } from './routes/templates';
import { notificationRoutes } from './routes/notifications';
import { orgRoutes } from './routes/orgs';
import { adminRoutes } from './routes/admin';

// Register background job handlers
import './services/stats';
import './services/media';
import './services/exports';
import './services/imports';
import './services/snapshots';
import './lib/notify';

export async function buildApp(opts: { logger?: boolean } = {}): Promise<FastifyInstance> {
  const app = Fastify({
    logger: opts.logger ? { level: config.isProd ? 'info' : 'warn' } : false,
    bodyLimit: 64 * 1024 * 1024,
    trustProxy: true,
  });

  await app.register(cookie);
  await app.register(multipart, { limits: { fileSize: config.maxZipBytes, files: 1000, fields: 50 } });

  app.decorateRequest('user', null);
  app.decorateRequest('sessionId', null);

  app.addHook('onRequest', async (req, reply) => {
    if (!req.url.startsWith('/api/')) return;
    // CSRF protection: state-changing API calls must carry a custom header that
    // browsers never attach to cross-site requests without a CORS preflight.
    if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method) && req.headers['x-requested-with'] !== 'CatalogForge') {
      reply.code(403).send({ error: 'Missing X-Requested-With header', code: 'csrf' });
      return reply;
    }
    await authenticate(req, reply);
  });

  app.addHook('onSend', async (req, reply, payload) => {
    reply.header('X-Content-Type-Options', 'nosniff');
    reply.header('Referrer-Policy', 'same-origin');
    if (req.url.startsWith('/api/')) reply.header('Cache-Control', 'no-store');
    return payload;
  });

  app.setErrorHandler((err: any, req, reply) => {
    if (err instanceof HttpError) return reply.code(err.status).send({ error: err.message, code: err.code, details: err.details });
    if (err.validation) return reply.code(400).send({ error: err.message, code: 'bad_request' });
    if (err.statusCode && err.statusCode < 500) return reply.code(err.statusCode).send({ error: err.message, code: err.code ?? 'error' });
    req.log.error(err);
    if (!config.isProd) console.error(err);
    return reply.code(500).send({ error: 'Something went wrong on our side. Please try again.', code: 'internal' });
  });

  app.get('/api/health', async () => ({ ok: true, time: new Date().toISOString() }));

  await app.register(authRoutes, { prefix: '/api' });
  await app.register(orgRoutes, { prefix: '/api' });
  await app.register(projectRoutes, { prefix: '/api' });
  await app.register(catalogRoutes, { prefix: '/api' });
  await app.register(mediaRoutes);
  await app.register(workflowRoutes, { prefix: '/api' });
  await app.register(exportRoutes, { prefix: '/api' });
  await app.register(importRoutes, { prefix: '/api' });
  await app.register(templateRoutes, { prefix: '/api' });
  await app.register(notificationRoutes, { prefix: '/api' });
  await app.register(adminRoutes, { prefix: '/api' });

  // Serve the built SPA in production
  const webDist = path.resolve(process.cwd(), 'dist/web');
  if (fs.existsSync(webDist)) {
    await app.register(fastifyStatic, { root: webDist, prefix: '/' });
    app.setNotFoundHandler((req, reply) => {
      if (req.url.startsWith('/api/') || req.url.startsWith('/files/') || req.url.startsWith('/assets/')) return reply.code(404).send({ error: 'Not found' });
      return reply.sendFile('index.html');
    });
  }
  return app;
}
