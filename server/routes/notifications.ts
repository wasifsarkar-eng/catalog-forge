import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { db } from '../db';
import { requireUser } from '../lib/auth';
import { iso, parseBody } from '../lib/util';

export async function notificationRoutes(app: FastifyInstance) {
  app.get('/notifications', async (req) => {
    const user = requireUser(req);
    const r = await db().query(
      `SELECT n.*, p.name AS project_name FROM notifications n LEFT JOIN projects p ON p.id = n.project_id WHERE n.user_id = $1 ORDER BY n.created_at DESC LIMIT 100`,
      [user.id],
    );
    const unread = (await db().query(`SELECT count(*) AS c FROM notifications WHERE user_id = $1 AND read_at IS NULL`, [user.id])).rows[0].c;
    return {
      unread: Number(unread),
      notifications: r.rows.map((n) => ({ id: n.id, type: n.type, title: n.title, body: n.body, link: n.link, projectId: n.project_id, projectName: n.project_name, read: !!n.read_at, at: iso(n.created_at) })),
    };
  });

  app.post('/notifications/read', async (req) => {
    const user = requireUser(req);
    const body = parseBody(z.object({ ids: z.array(z.guid()).max(500).optional(), all: z.boolean().optional() }), req.body);
    if (body.all) await db().query(`UPDATE notifications SET read_at = now() WHERE user_id = $1 AND read_at IS NULL`, [user.id]);
    else if (body.ids?.length) await db().query(`UPDATE notifications SET read_at = now() WHERE user_id = $1 AND id = ANY($2::uuid[])`, [user.id, body.ids]);
    return { ok: true };
  });
}
