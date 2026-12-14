import type { NextFunction, Request, Response } from 'express';
import crypto from 'node:crypto';
import { rootDb as db, runInWorkspace, workspaceForUser } from './db';
import { config } from './config';
import { sha256 } from './crypto';

export interface AuthUser {
  id: string;
  username: string;
  isAdmin: boolean;
}

export interface AuthedRequest extends Request {
  user?: AuthUser;
}

const COOKIE_NAME = 'aihub_session';

export function userCount(): number {
  const row = db.prepare('SELECT COUNT(*) AS c FROM users').get() as { c: number };
  return row.c;
}

export function createSession(userId: string): { token: string; maxAgeMs: number } {
  const token = crypto.randomBytes(32).toString('base64url');
  const maxAgeMs = config.sessionDays * 24 * 60 * 60 * 1000;
  db.prepare(
    `INSERT INTO sessions (token_hash, user_id, expires_at)
     VALUES (?, ?, datetime('now', ?))`,
  ).run(sha256(token), userId, `+${config.sessionDays} days`);
  return { token, maxAgeMs };
}

export function setSessionCookie(res: Response, token: string, maxAgeMs: number): void {
  res.cookie(COOKIE_NAME, token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: config.cookieSecure,
    maxAge: maxAgeMs,
    path: '/',
  });
}

export function clearSessionCookie(res: Response): void {
  res.clearCookie(COOKIE_NAME, { path: '/' });
}

function readToken(req: Request, allowQuery = false): string | null {
  const bearer = req.headers.authorization?.match(/^Bearer ([A-Za-z0-9_-]+)$/i)?.[1];
  if (bearer) return bearer;
  const raw = req.headers.cookie;
  if (raw) {
    for (const part of raw.split(';')) {
      const [name, ...rest] = part.trim().split('=');
      if (name === COOKIE_NAME) { try { return decodeURIComponent(rest.join('=')); } catch { return null; } }
    }
  }
  // 播放器与图片控件带不了 Authorization 头，媒体地址用 ?t= 传会话令牌
  if (allowQuery) {
    const query = typeof req.query?.t === 'string' ? req.query.t : '';
    if (query && query.length >= 16) return query;
  }
  return null;
}

/** 只允许这些只读媒体路径接受 ?t= 令牌 */
const MEDIA_PATH =
  /^\/(videos\/[a-zA-Z0-9-]+\/(stream|cover|caption)|mistakes\/[a-zA-Z0-9-]+\/image|chat\/images\/[a-zA-Z0-9-]+|exports\/[a-zA-Z0-9-]+|documents\/[a-zA-Z0-9-]+\/(download|file))$/;

export function requireAuth(req: AuthedRequest, res: Response, next: NextFunction): void {
  const token = readToken(req, MEDIA_PATH.test(req.path));
  if (!token) {
    res.status(401).json({ error: '未登录' });
    return;
  }
  const row = db
    .prepare(
      `SELECT u.id, u.username, u.is_admin FROM sessions s
       JOIN users u ON u.id = s.user_id
       WHERE s.token_hash = ? AND s.expires_at > datetime('now')`,
    )
    .get(sha256(token)) as { id: string; username: string; is_admin: number } | undefined;
  if (!row) {
    res.status(401).json({ error: '登录已过期' });
    return;
  }
  req.user = { id: row.id, username: row.username, isAdmin: Boolean(row.is_admin) };
  runInWorkspace(workspaceForUser(req.user), next);
}

/** 技能等敏感能力仅管理员可用 */
export function requireAdmin(req: AuthedRequest, res: Response, next: NextFunction): void {
  if (!req.user?.isAdmin) {
    res.status(403).json({ error: '仅管理员可操作' });
    return;
  }
  next();
}

export function destroySession(req: Request): void {
  const token = readToken(req);
  if (token) db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(sha256(token));
}
