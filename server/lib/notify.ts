// In-app notifications + email outbox. Emails are written to email_outbox and
// delivered by a background job (SMTP when SMTP_URL is set, otherwise logged).

import { config } from '../config';
import { db, type Q } from '../db';
import { enqueue, registerJob } from './queue';

export interface NotifyInput {
  userIds: string[];
  projectId?: string | null;
  type: string;
  title: string;
  body?: string;
  link?: string;
  email?: boolean;
}

export async function notify(input: NotifyInput, q: Q = db()) {
  const ids = [...new Set(input.userIds)].filter(Boolean);
  if (!ids.length) return;
  await q.query(
    `INSERT INTO notifications (user_id, project_id, type, title, body, link)
     SELECT u, $2, $3, $4, $5, $6 FROM unnest($1::uuid[]) u`,
    [ids, input.projectId ?? null, input.type, input.title, input.body ?? '', input.link ?? ''],
  );
  if (input.email !== false) {
    const users = await q.query(`SELECT email, name FROM users WHERE id = ANY($1::uuid[]) AND is_active AND email_notifications`, [ids]);
    for (const u of users.rows) {
      const body = `Hi ${u.name},\n\n${input.title}\n\n${input.body ?? ''}\n\n${input.link ? `Open: ${config.appBaseUrl}${input.link}\n\n` : ''}— Catalog Forge`;
      const r = await q.query<{ id: string }>(`INSERT INTO email_outbox (to_email, subject, body_text) VALUES ($1, $2, $3) RETURNING id`, [
        u.email,
        input.title,
        body,
      ]);
      await enqueue('mail.send', { id: r.rows[0].id }, { maxAttempts: 5 }, q);
    }
  }
}

/** Users who should hear about client activity on a project (assigned staff, else super admins). */
export async function staffRecipients(projectId: string, q: Q = db()): Promise<string[]> {
  const a = await q.query(`SELECT user_id FROM project_assignees WHERE project_id = $1`, [projectId]);
  if (a.rows.length) return a.rows.map((r) => r.user_id);
  const s = await q.query(`SELECT id FROM users WHERE role = 'super_admin' AND is_active`);
  return s.rows.map((r) => r.id);
}

/** Client members (owners + members) of the project's organization. */
export async function clientRecipients(projectId: string, q: Q = db()): Promise<string[]> {
  const r = await q.query(
    `SELECT m.user_id FROM organization_memberships m JOIN projects p ON p.org_id = m.org_id
      WHERE p.id = $1 AND m.role IN ('owner', 'member')`,
    [projectId],
  );
  return r.rows.map((x) => x.user_id);
}

let transport: any = null;
async function getTransport() {
  if (!config.smtpUrl) return null;
  if (!transport) {
    const nodemailer = await import('nodemailer');
    transport = nodemailer.createTransport(config.smtpUrl);
  }
  return transport;
}

registerJob('mail.send', async ({ id }) => {
  const r = await db().query(`SELECT * FROM email_outbox WHERE id = $1`, [id]);
  const m = r.rows[0];
  if (!m || m.status === 'sent' || m.status === 'logged') return { skipped: true };
  const t = await getTransport();
  try {
    if (t) {
      await t.sendMail({ from: config.mailFrom, to: m.to_email, subject: m.subject, text: m.body_text });
      await db().query(`UPDATE email_outbox SET status = 'sent', sent_at = now(), attempts = attempts + 1 WHERE id = $1`, [id]);
    } else {
      if (!config.isProd) console.log(`[mail] (no SMTP_URL) to=${m.to_email} subject="${m.subject}"`);
      await db().query(`UPDATE email_outbox SET status = 'logged', sent_at = now(), attempts = attempts + 1 WHERE id = $1`, [id]);
    }
  } catch (e: any) {
    await db().query(`UPDATE email_outbox SET status = 'failed', error = $2, attempts = attempts + 1 WHERE id = $1`, [id, String(e?.message || e)]);
    throw e;
  }
  return { ok: true };
});
