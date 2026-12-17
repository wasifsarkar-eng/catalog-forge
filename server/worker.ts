// Standalone worker process for deployments on a real PostgreSQL server.
// Run any number of these alongside the API (set INLINE_WORKER=false on the API).

import { config } from './config';
import { initDb, closeDb } from './db';
import { migrate } from './db/migrate';
import { startWorkers, stopWorkers } from './lib/queue';
import './services/stats';
import './services/media';
import './services/exports';
import './services/imports';
import './services/snapshots';
import './lib/notify';

if (!config.databaseUrl) {
  console.error('The standalone worker needs DATABASE_URL (the embedded database runs its worker inside the API process).');
  process.exit(1);
}
const d = await initDb();
await migrate(d);
await startWorkers(config.workerConcurrency);
const stop = async () => {
  await stopWorkers();
  await closeDb();
  process.exit(0);
};
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
