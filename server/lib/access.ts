// Organization-level isolation and role-based permissions for projects.
// Every project-scoped route goes through getProjectAccess(). Projects the
// user cannot see return 404 so their existence is not revealed.

import type { FastifyRequest } from 'fastify';
import { db, type Q } from '../db';
import { forbidden, notFound } from './errors';
import { isStaff, requireUser, type AuthUser } from './auth';
import { CLIENT_EDITABLE, STATUS_LABEL } from '../../shared/workflow';
import type { ProjectPermissions } from '../../shared/types';
import { isUuid } from './util';

export interface ProjectAccess {
  user: AuthUser;
  project: { id: string; org_id: string; status: string; name: string; settings: any; template_id: string | null };
  perms: ProjectPermissions;
}

export type Need = 'view' | 'edit' | 'review' | 'export' | 'manage';

export async function computeAccess(user: AuthUser, projectId: string, q: Q = db()): Promise<ProjectAccess | null> {
  if (!isUuid(projectId)) return null;
  const r = await q.query(
    `SELECT id, org_id, status, name, settings, template_id FROM projects WHERE id = $1 AND archived_at IS NULL`,
    [projectId],
  );
  const project = r.rows[0];
  if (!project) return null;
  const perms: ProjectPermissions = { view: false, edit: false, review: false, export: false, manage: false, isStaff: false, editLockedReason: null };
  if (user.role === 'super_admin') {
    Object.assign(perms, { view: true, edit: true, review: true, export: true, manage: true, isStaff: true });
  } else if (user.role === 'admin') {
    const a = await q.query(`SELECT 1 FROM project_assignees WHERE project_id = $1 AND user_id = $2`, [projectId, user.id]);
    if (a.rows.length) Object.assign(perms, { view: true, edit: true, review: true, export: true, manage: true, isStaff: true });
  }
  // Staff can also be org members; membership grants client-level rights.
  if (!perms.view) {
    const m = user.memberships.find((x) => x.orgId === project.org_id);
    if (m) {
      perms.view = true;
      const editable = CLIENT_EDITABLE.includes(project.status);
      if (m.role !== 'viewer') {
        perms.edit = editable;
        if (!editable) perms.editLockedReason = `Editing is locked while the catalog is "${STATUS_LABEL[project.status] ?? project.status}"`;
      } else perms.editLockedReason = 'You have view-only access';
      perms.manage = m.role === 'owner';
      perms.export = m.canExport && m.role !== 'viewer' && (project.status === 'approved' || project.status === 'exported');
    }
  }
  if (!perms.view) return null;
  return { user, project, perms };
}

export async function projectAccess(req: FastifyRequest, projectId: string, need: Need = 'view', q: Q = db()): Promise<ProjectAccess> {
  const user = requireUser(req);
  const access = await computeAccess(user, projectId, q);
  if (!access) throw notFound('Project not found');
  if (!access.perms[need]) {
    if (need === 'edit' && access.perms.editLockedReason) throw forbidden(access.perms.editLockedReason);
    if (need === 'export' && !access.perms.isStaff) throw forbidden('Catalogs can be exported once they are approved (and if your role allows exports)');
    throw forbidden();
  }
  return access;
}

/** SQL fragment + params that limit projects to what the user may see. */
export function visibleProjectsFilter(user: AuthUser, alias = 'p', startIndex = 1): { sql: string; params: unknown[] } {
  if (user.role === 'super_admin') return { sql: 'TRUE', params: [] };
  const orgIds = user.memberships.map((m) => m.orgId);
  if (isStaff(user)) {
    return {
      sql: `(${alias}.id IN (SELECT project_id FROM project_assignees WHERE user_id = $${startIndex}) OR ${alias}.org_id = ANY($${startIndex + 1}::uuid[]))`,
      params: [user.id, orgIds],
    };
  }
  return { sql: `${alias}.org_id = ANY($${startIndex}::uuid[])`, params: [orgIds] };
}

export function requireOrgRole(user: AuthUser, orgId: string, roles: ('owner' | 'member' | 'viewer')[]) {
  if (user.role === 'super_admin') return;
  const m = user.memberships.find((x) => x.orgId === orgId);
  if (!m) throw notFound('Organization not found');
  if (!roles.includes(m.role)) throw forbidden();
}
