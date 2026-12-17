import type { FastifyRequest } from 'fastify';
import { db, type Q } from '../db';

export interface ActivityInput {
  orgId?: string | null;
  projectId?: string | null;
  userId?: string | null;
  action: string;
  entityType?: string;
  entityId?: string;
  details?: Record<string, unknown>;
  ip?: string;
}

export async function logActivity(a: ActivityInput, q: Q = db()) {
  await q.query(
    `INSERT INTO activity_logs (org_id, project_id, user_id, action, entity_type, entity_id, details, ip)
     VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8)`,
    [a.orgId ?? null, a.projectId ?? null, a.userId ?? null, a.action, a.entityType ?? null, a.entityId ?? null, a.details ?? {}, a.ip ?? null],
  );
  if (a.projectId) await q.query(`UPDATE projects SET last_activity_at = now() WHERE id = $1`, [a.projectId]);
}

export function activityFromReq(req: FastifyRequest, a: Omit<ActivityInput, 'userId' | 'ip'>, q?: Q) {
  return logActivity({ ...a, userId: req.user?.id ?? null, ip: req.ip }, q);
}
