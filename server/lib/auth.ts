// Session-based authentication: scrypt password hashes, opaque random session
// tokens in an HttpOnly cookie, only the SHA-256 of the token is stored.

import crypto from 'node:crypto';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { config } from '../config';
import { db } from '../db';
import { forbidden, HttpError, unauthorized } from './errors';
import { randomToken, sha256 } from './util';
import type { GlobalRole, OrgRole } from '../../shared/types';

export const SESSION_COOKIE = 'cf_sid';

export interface AuthUser {
  id: string;
  email: string;
  name: string;
  role: GlobalRole;
  memberships: { orgId: string; orgName: string; role: OrgRole; canExport: boolean }[];
}

declare module 'fastify' {
  interface FastifyRequest {
    user: AuthUser | null;
    sessionId: string | null;
  }
}

const SCRYPT_N = 16384;

export function hashPassword(password: string): Promise<string> {
  const salt = crypto.randomBytes(16);
  return new Promise((resolve, reject) =>
    crypto.scrypt(password, salt, 64, { N: SCRYPT_N, r: 8, p: 1 }, (err, key) =>
      err ? reject(err) : resolve(`scrypt$${SCRYPT_N}$${salt.toString('base64')}$${key.toString('base64')}`),
    ),
  );
}

export function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [alg, n, saltB64, keyB64] = stored.split('$');
  if (alg !== 'scrypt') return Promise.resolve(false);
  const salt = Buffer.from(saltB64, 'base64');
  const expected = Buffer.from(keyB64, 'base64');
  return new Promise((resolve) =>
    crypto.scrypt(password, salt, expected.length, { N: Number(n), r: 8, p: 1 }, (err, key) =>
      resolve(!err && crypto.timingSafeEqual(key, expected)),
    ),
  );
}

export async function createSession(reply: FastifyReply, req: FastifyRequest, userId: string) {
  const token = randomToken(32);
  const expires = new Date(Date.now() + config.sessionDays * 86400_000);
  await db().query(
    `INSERT INTO sessions (id, user_id, expires_at, ip, user_agent) VALUES ($1, $2, $3, $4, $5)`,
    [sha256(token), userId, expires, req.ip, String(req.headers['user-agent'] ?? '').slice(0, 300)],
  );
  await db().query(`UPDATE users SET last_login_at = now() WHERE id = $1`, [userId]);
  reply.setCookie(SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: config.isProd,
    path: '/',
    expires,
  });
}

export async function destroySession(req: FastifyRequest, reply: FastifyReply) {
  if (req.sessionId) await db().query(`DELETE FROM sessions WHERE id = $1`, [req.sessionId]);
  reply.clearCookie(SESSION_COOKIE, { path: '/' });
}

export async function loadUserById(userId: string): Promise<AuthUser | null> {
  const u = await db().query(`SELECT id, email, name, role, is_active FROM users WHERE id = $1`, [userId]);
  const row = u.rows[0];
  if (!row || !row.is_active) return null;
  const m = await db().query(
    `SELECT m.org_id, o.name AS org_name, m.role, m.can_export
       FROM organization_memberships m JOIN organizations o ON o.id = m.org_id
      WHERE m.user_id = $1 AND o.is_active ORDER BY o.name`,
    [userId],
  );
  return {
    id: row.id,
    email: row.email,
    name: row.name,
    role: row.role,
    memberships: m.rows.map((r) => ({ orgId: r.org_id, orgName: r.org_name, role: r.role, canExport: r.can_export })),
  };
}

/** Fastify onRequest hook: resolve the session cookie into req.user */
export async function authenticate(req: FastifyRequest, reply: FastifyReply) {
  req.user = null;
  req.sessionId = null;
  const token = req.cookies?.[SESSION_COOKIE];
  if (!token) return;
  const sid = sha256(token);
  const s = await db().query(`SELECT user_id, expires_at, last_seen_at FROM sessions WHERE id = $1`, [sid]);
  const row = s.rows[0];
  if (!row || new Date(row.expires_at) < new Date()) {
    if (row) await db().query(`DELETE FROM sessions WHERE id = $1`, [sid]);
    reply.clearCookie(SESSION_COOKIE, { path: '/' });
    return;
  }
  const user = await loadUserById(row.user_id);
  if (!user) return;
  req.user = user;
  req.sessionId = sid;
  // Sliding expiry, written at most every 10 minutes
  if (Date.now() - new Date(row.last_seen_at).getTime() > 600_000) {
    const expires = new Date(Date.now() + config.sessionDays * 86400_000);
    await db().query(`UPDATE sessions SET last_seen_at = now(), expires_at = $2 WHERE id = $1`, [sid, expires]);
    reply.setCookie(SESSION_COOKIE, token, { httpOnly: true, sameSite: 'lax', secure: config.isProd, path: '/', expires });
  }
}

export function requireUser(req: FastifyRequest): AuthUser {
  if (!req.user) throw unauthorized();
  return req.user;
}

export function isStaff(u: AuthUser) {
  return u.role === 'super_admin' || u.role === 'admin';
}

export function requireStaff(req: FastifyRequest): AuthUser {
  const u = requireUser(req);
  if (!isStaff(u)) throw forbidden();
  return u;
}

export function requireSuperAdmin(req: FastifyRequest): AuthUser {
  const u = requireUser(req);
  if (u.role !== 'super_admin') throw forbidden('Super admin access required');
  return u;
}

// Simple in-memory login throttling (per email+ip)
const attempts = new Map<string, { count: number; until: number }>();
export function checkLoginThrottle(key: string) {
  const a = attempts.get(key);
  if (a && a.count >= 8 && a.until > Date.now()) {
    const secs = Math.ceil((a.until - Date.now()) / 1000);
    throw new HttpError(429, `Too many attempts. Try again in ${secs}s.`, 'too_many_attempts');
  }
}
export function recordLoginFailure(key: string) {
  const a = attempts.get(key) ?? { count: 0, until: 0 };
  a.count++;
  a.until = Date.now() + 5 * 60_000;
  attempts.set(key, a);
}
export function clearLoginFailures(key: string) {
  attempts.delete(key);
}
