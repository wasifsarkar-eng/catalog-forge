// Durable background job queue on PostgreSQL (FOR UPDATE SKIP LOCKED).
// Replaces Redis/BullMQ: jobs survive restarts, multiple worker processes can
// consume safely, failed jobs retry with exponential backoff.

import os from 'node:os';
import { db, type Q } from '../db';

export type JobHandler = (payload: any, ctx: { jobId: number; progress: (p: unknown) => Promise<void> }) => Promise<unknown>;

const handlers = new Map<string, JobHandler>();

export function registerJob(type: string, handler: JobHandler) {
  handlers.set(type, handler);
}

export interface EnqueueOptions {
  projectId?: string | null;
  dedupeKey?: string;
  delayMs?: number;
  priority?: number;
  maxAttempts?: number;
}

export async function enqueue(type: string, payload: unknown, opts: EnqueueOptions = {}, q: Q = db()): Promise<number | null> {
  const runAt = new Date(Date.now() + (opts.delayMs ?? 0));
  const r = await q.query<{ id: number }>(
    `INSERT INTO jobs (type, payload, project_id, dedupe_key, run_at, priority, max_attempts)
     VALUES ($1, $2::jsonb, $3, $4, $5, $6, $7)
     ON CONFLICT (dedupe_key) WHERE status = 'queued' DO NOTHING
     RETURNING id`,
    [type, payload ?? {}, opts.projectId ?? null, opts.dedupeKey ?? null, runAt, opts.priority ?? 0, opts.maxAttempts ?? 3],
  );
  return r.rows[0]?.id ?? null;
}

let running = false;
let stopRequested = false;
const workerId = `${os.hostname()}:${process.pid}`;
const loops: Promise<void>[] = [];
let wake: (() => void) | null = null;

/** Wake idle workers immediately (used after enqueueing in-process). */
export function nudgeWorkers() {
  wake?.();
}

async function claim(): Promise<any | null> {
  const r = await db().query(
    `UPDATE jobs SET status = 'running', locked_at = now(), locked_by = $1, attempts = attempts + 1
      WHERE id = (
        SELECT id FROM jobs WHERE status = 'queued' AND run_at <= now()
         ORDER BY priority DESC, id LIMIT 1 FOR UPDATE SKIP LOCKED)
      RETURNING *`,
    [workerId],
  );
  return r.rows[0] ?? null;
}

async function runOne(job: any) {
  const handler = handlers.get(job.type);
  try {
    if (!handler) throw new Error(`No handler registered for job type "${job.type}"`);
    const result = await handler(job.payload, {
      jobId: Number(job.id),
      progress: async (p) => {
        await db().query(`UPDATE jobs SET progress = $2::jsonb WHERE id = $1`, [job.id, p]);
      },
    });
    await db().query(`UPDATE jobs SET status = 'completed', finished_at = now(), result = $2::jsonb, locked_at = NULL WHERE id = $1`, [
      job.id,
      result ?? null,
    ]);
  } catch (err: any) {
    const msg = String(err?.stack || err?.message || err).slice(0, 4000);
    const retry = job.attempts < job.max_attempts;
    const backoff = Math.min(300, 2 ** job.attempts * 5);
    await db().query(
      `UPDATE jobs SET status = $2, last_error = $3, locked_at = NULL,
              run_at = now() + ($4 || ' seconds')::interval, finished_at = CASE WHEN $2 = 'failed' THEN now() ELSE NULL END
        WHERE id = $1`,
      [job.id, retry ? 'queued' : 'failed', msg, String(backoff)],
    );
    if (!retry) console.error(`[worker] job ${job.id} (${job.type}) failed permanently:`, err?.message || err);
  }
}

async function loop(index: number) {
  while (!stopRequested) {
    let job: any = null;
    try {
      job = await claim();
    } catch (e) {
      console.error('[worker] claim failed', e);
    }
    if (job) {
      await runOne(job);
      continue;
    }
    await new Promise<void>((resolve) => {
      const t = setTimeout(resolve, 1000 + index * 150);
      const prev = wake;
      wake = () => {
        clearTimeout(t);
        resolve();
        prev?.();
      };
    });
    wake = null;
  }
}

export async function startWorkers(concurrency: number) {
  if (running) return;
  running = true;
  stopRequested = false;
  // Recover jobs abandoned by a crashed worker
  await db().query(`UPDATE jobs SET status = 'queued', locked_at = NULL WHERE status = 'running' AND (locked_by = $1 OR locked_at < now() - interval '15 minutes')`, [workerId]);
  for (let i = 0; i < concurrency; i++) loops.push(loop(i));
  console.log(`[worker] started ${concurrency} worker loop(s) (${workerId})`);
}

export async function stopWorkers() {
  stopRequested = true;
  wake?.();
  await Promise.all(loops.splice(0));
  running = false;
}

/** Test helper: run queued jobs until the queue is drained. */
export async function drainQueue(maxJobs = 10_000) {
  let n = 0;
  while (n < maxJobs) {
    const r = await db().query(
      `UPDATE jobs SET status = 'running', locked_at = now(), locked_by = 'drain', attempts = attempts + 1
        WHERE id = (SELECT id FROM jobs WHERE status = 'queued' ORDER BY priority DESC, id LIMIT 1 FOR UPDATE SKIP LOCKED)
        RETURNING *`,
    );
    const job = r.rows[0];
    if (!job) break;
    await runOne(job);
    n++;
  }
  return n;
}
