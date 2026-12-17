import { config } from './config';
import { initDb, closeDb } from './db';
import { migrate } from './db/migrate';
import { ensureSystemData } from './db/seed';
import { buildApp } from './app';
import { startWorkers, stopWorkers } from './lib/queue';
import { db } from './db';

async function main() {
  const d = await initDb();
  const ran = await migrate(d);
  if (ran.length) console.log(`[db] applied migrations: ${ran.join(', ')}`);
  await ensureSystemData();
  const app = await buildApp({ logger: true });
  await app.listen({ port: config.port, host: config.host });
  console.log(`[api] listening on http://localhost:${config.port} (${d.kind === 'pglite' ? 'embedded PostgreSQL at ' + config.pgliteDir : 'PostgreSQL'})`);
  // The embedded database is single-process, so the worker must run in-process.
  if (config.inlineWorker || d.kind === 'pglite') await startWorkers(config.workerConcurrency);

  // Periodic housekeeping
  const housekeeping = setInterval(async () => {
    try {
      await db().query(`DELETE FROM sessions WHERE expires_at < now()`);
      await db().query(`DELETE FROM change_log WHERE created_at < now() - interval '14 days'`);
      await db().query(`DELETE FROM jobs WHERE status = 'completed' AND finished_at < now() - interval '7 days'`);
    } catch (e) {
      console.error('[housekeeping]', e);
    }
  }, 3600_000);

  const shutdown = async () => {
    clearInterval(housekeeping);
    console.log('[api] shutting down…');
    await app.close();
    await stopWorkers();
    await closeDb();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
