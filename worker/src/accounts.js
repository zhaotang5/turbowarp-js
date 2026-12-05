// 邮箱 + 密码账号

import { EMAIL_RE, USERNAME_RE, createSession, hashPassword, publicUser, requireUser, verifyPassword } from './auth.js';
import { HttpError, json, now, uid } from './util.js';

function normalizeEmail(value) {
  return String(value || '').trim().toLowerCase();
}

export async function register(request, env) {
  const body = await request.json().catch(() => ({}));
  const username = String(body.username || '').trim();
  const email = normalizeEmail(body.email);
  const password = String(body.password || '');

  if (!USERNAME_RE.test(username)) throw new HttpError(400, '用户名需 3-32 位，仅限字母、数字、下划线、短横线');
  if (!EMAIL_RE.test(email)) throw new HttpError(400, '邮箱格式不正确');
  if (password.length < 8) throw new HttpError(400, '密码至少 8 位');
  if (password.length > 128) throw new HttpError(400, '密码过长');

  const byName = await env.DB.prepare('SELECT id FROM users WHERE username_lower = ?1')
    .bind(username.toLowerCase())
    .first();
  if (byName) throw new HttpError(409, '用户名已被占用');
  const byMail = await env.DB.prepare('SELECT id FROM users WHERE email = ?1').bind(email).first();
  if (byMail) throw new HttpError(409, '邮箱已注册');

  const id = uid();
  const passwordHash = await hashPassword(password);
  await env.DB.prepare(
    `INSERT INTO users (id, username, username_lower, email, password_hash, github_id, avatar_url, created_at)
     VALUES (?1, ?2, ?3, ?4, ?5, NULL, '', ?6)`,
  )
    .bind(id, username, username.toLowerCase(), email, passwordHash, now())
    .run();

  const user = await env.DB.prepare('SELECT * FROM users WHERE id = ?1').bind(id).first();
  const session = await createSession(user, env);
  return json({ ...session, user: publicUser(user) }, 201);
}

export async function login(request, env) {
  const body = await request.json().catch(() => ({}));
  const account = String(body.account || body.email || '').trim();
  const password = String(body.password || '');
  if (!account || !password) throw new HttpError(400, '请填写账号和密码');

  const user = await env.DB.prepare('SELECT * FROM users WHERE email = ?1 OR username_lower = ?2')
    .bind(account.toLowerCase(), account.toLowerCase())
    .first();
  if (!user || !user.password_hash) throw new HttpError(401, '账号或密码错误');

  const ok = await verifyPassword(password, user.password_hash);
  if (!ok) throw new HttpError(401, '账号或密码错误');

  const session = await createSession(user, env);
  return json({ ...session, user: publicUser(user) });
}

export async function me(request, env) {
  const user = await requireUser(request, env);
  const { results } = await env.DB.prepare(
    'SELECT project_id, role FROM project_members WHERE user_id = ?1',
  )
    .bind(user.id)
    .all();
  return json({
    user: publicUser(user),
    githubLinked: Boolean(user.github_id),
    hasPassword: Boolean(user.password_hash),
    memberships: results,
  });
}

export async function changePassword(request, env) {
  const user = await requireUser(request, env);
  const body = await request.json().catch(() => ({}));
  const current = String(body.currentPassword || '');
  const next = String(body.newPassword || '');
  if (next.length < 8) throw new HttpError(400, '新密码至少 8 位');
  if (user.password_hash) {
    const ok = await verifyPassword(current, user.password_hash);
    if (!ok) throw new HttpError(401, '当前密码不正确');
  }
  const hash = await hashPassword(next);
  await env.DB.prepare('UPDATE users SET password_hash = ?2 WHERE id = ?1').bind(user.id, hash).run();
  return json({ ok: true });
}
