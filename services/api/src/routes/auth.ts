import { Router } from 'express';
import bcrypt from 'bcryptjs';
import { z } from 'zod';
import { rootDb as db, newId, getSetting } from '../db';
import {
  clearSessionCookie,
  createSession,
  destroySession,
  requireAuth,
  setSessionCookie,
  userCount,
  type AuthedRequest,
} from '../auth';
import { asyncHandler, HttpError, rateLimit } from '../http';

export const authRouter = Router();

export function registrationEnabled(): boolean {
  return getSetting('accounts', { registrationEnabled: process.env.ALLOW_REGISTRATION === 'true' }).registrationEnabled;
}

const credentials = z.object({
  username: z.string().trim().min(2, '用户名至少 2 个字符').max(32),
  password: z.string().min(6, '密码至少 6 个字符').max(64),
});

authRouter.get('/status', (req: AuthedRequest, res) => {
  res.json({ needsSetup: userCount() === 0, registrationEnabled: userCount() > 0 && registrationEnabled(), nativeTokenAuth: true });
});

authRouter.post(
  '/setup',
  rateLimit({ windowMs: 60_000, max: 10 }),
  asyncHandler(async (req, res) => {
    if (userCount() > 0) throw new HttpError(400, '管理员已存在');
    const { username, password } = credentials.parse(req.body);
    const id = newId();
    const hash = await bcrypt.hash(password, 10);
    // Recheck inside the write transaction after asynchronous password hashing.
    db.transaction(() => {
      if (userCount() > 0) throw new HttpError(400, '管理员已存在');
      db.prepare('INSERT INTO users (id, username, password_hash, is_admin) VALUES (?, ?, ?, 1)').run(
        id, username, hash,
      );
    })();
    const { token, maxAgeMs } = createSession(id);
    setSessionCookie(res, token, maxAgeMs);
    res.json({ ok: true, user: { id, username, isAdmin: true } });
  }),
);

authRouter.post('/register', rateLimit({ windowMs: 60_000, max: 5 }), asyncHandler(async (req, res) => {
  if (!userCount()) throw new HttpError(403, '请先由管理员初始化工作台');
  if (!registrationEnabled()) throw new HttpError(403, '当前工作台未开放注册，请联系管理员');
  const body = credentials.extend({ password: z.string().min(8, '注册密码至少 8 位').max(64).refine(value => Buffer.byteLength(value, 'utf8') <= 72, '密码不能超过 72 个 UTF-8 字节') }).parse(req.body);
  const username = body.username.normalize('NFKC');
  if (!/^[a-zA-Z0-9_\u4e00-\u9fff-]{2,32}$/.test(username)) throw new HttpError(400, '用户名仅支持中文、字母、数字、下划线和短横线');
  const hash = await bcrypt.hash(body.password, 10);
  const id = newId();
  db.transaction(() => {
    if (!registrationEnabled()) throw new HttpError(403, '注册已关闭');
    if (db.prepare('SELECT id FROM users WHERE lower(username) = lower(?)').get(username)) throw new HttpError(409, '该用户名已被使用');
    db.prepare('INSERT INTO users (id,username,password_hash,is_admin) VALUES (?,?,?,0)').run(id, username, hash);
  })();
  const { token, maxAgeMs } = createSession(id);
  setSessionCookie(res, token, maxAgeMs);
  res.status(201).json({ user: { id, username, isAdmin: false } });
}));

/** Native apps use Authorization: Bearer; browsers continue using HttpOnly cookies. */
authRouter.post('/token', rateLimit({ windowMs: 60_000, max: 8 }), asyncHandler(async (req, res) => {
  const { username, password } = credentials.parse(req.body);
  const user = db.prepare('SELECT id,username,password_hash,is_admin FROM users WHERE username = ?').get(username) as { id: string; username: string; password_hash: string; is_admin: number } | undefined;
  if (!user || !(await bcrypt.compare(password, user.password_hash))) throw new HttpError(401, '用户名或密码错误');
  const { token, maxAgeMs } = createSession(user.id);
  res.setHeader('Cache-Control', 'no-store');
  res.json({ accessToken: token, tokenType: 'Bearer', expiresIn: maxAgeMs / 1000, user: { id: user.id, username: user.username, isAdmin: !!user.is_admin } });
}));

authRouter.post('/refresh', requireAuth, (req: AuthedRequest, res) => {
  destroySession(req);
  const { token, maxAgeMs } = createSession(req.user!.id);
  res.setHeader('Cache-Control', 'no-store');
  if (req.headers.authorization) res.json({ accessToken: token, tokenType: 'Bearer', expiresIn: maxAgeMs / 1000 });
  else { setSessionCookie(res, token, maxAgeMs); res.json({ ok: true }); }
});

authRouter.post(
  '/login',
  rateLimit({ windowMs: 60_000, max: 8 }),
  asyncHandler(async (req, res) => {
    const { username, password } = credentials.parse(req.body);
    const user = db
      .prepare('SELECT id, username, password_hash, is_admin FROM users WHERE username = ?')
      .get(username) as
      | { id: string; username: string; password_hash: string; is_admin: number }
      | undefined;
    if (!user || !(await bcrypt.compare(password, user.password_hash))) {
      throw new HttpError(401, '用户名或密码错误');
    }
    const { token, maxAgeMs } = createSession(user.id);
    setSessionCookie(res, token, maxAgeMs);
    res.json({
      ok: true,
      user: { id: user.id, username: user.username, isAdmin: Boolean(user.is_admin) },
    });
  }),
);

authRouter.post('/logout', (req, res) => {
  destroySession(req);
  clearSessionCookie(res);
  res.json({ ok: true });
});

authRouter.get('/me', requireAuth, (req: AuthedRequest, res) => {
  res.json({ user: req.user });
});

authRouter.post(
  '/password',
  requireAuth,
  asyncHandler(async (req: AuthedRequest, res) => {
    const body = z
      .object({ oldPassword: z.string().min(1), newPassword: z.string().min(req.user?.isAdmin ? 6 : 8).max(64).refine(value => Buffer.byteLength(value, 'utf8') <= 72, '密码不能超过 72 个 UTF-8 字节') })
      .parse(req.body);
    const user = db
      .prepare('SELECT id, password_hash FROM users WHERE id = ?')
      .get(req.user!.id) as { id: string; password_hash: string };
    if (!(await bcrypt.compare(body.oldPassword, user.password_hash))) {
      throw new HttpError(400, '原密码不正确');
    }
    const hash = await bcrypt.hash(body.newPassword, 10);
    db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(hash, user.id);
    db.prepare('DELETE FROM sessions WHERE user_id = ?').run(user.id);
    const { token, maxAgeMs } = createSession(user.id);
    setSessionCookie(res, token, maxAgeMs);
    res.json({ ok: true });
  }),
);
