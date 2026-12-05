// 账号体系：密码散列 + 无状态签名令牌

import {
  HttpError,
  b64url,
  FROM_B64URL,
  bytesToB64,
  b64ToBytes,
  hmac,
  now,
  uid,
} from './util.js';

const PBKDF2_ITERATIONS = 120000;
const TOKEN_TTL_SECONDS = 60 * 60 * 24 * 30;

export async function hashPassword(password) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(password),
    'PBKDF2',
    false,
    ['deriveBits'],
  );
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', salt, iterations: PBKDF2_ITERATIONS, hash: 'SHA-256' },
    key,
    256,
  );
  return `pbkdf2$${PBKDF2_ITERATIONS}$${bytesToB64(salt)}$${bytesToB64(new Uint8Array(bits))}`;
}

export async function verifyPassword(password, stored) {
  if (!stored) return false;
  const parts = stored.split('$');
  if (parts.length !== 4 || parts[0] !== 'pbkdf2') return false;
  const iterations = Number(parts[1]);
  const salt = b64ToBytes(parts[2]);
  const expected = b64ToBytes(parts[3]);
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(password),
    'PBKDF2',
    false,
    ['deriveBits'],
  );
  const bits = new Uint8Array(
    await crypto.subtle.deriveBits(
      { name: 'PBKDF2', salt, iterations, hash: 'SHA-256' },
      key,
      expected.length * 8,
    ),
  );
  if (bits.length !== expected.length) return false;
  let diff = 0;
  for (let i = 0; i < bits.length; i += 1) diff |= bits[i] ^ expected[i];
  return diff === 0;
}

export async function signToken(payload, secret, ttl = TOKEN_TTL_SECONDS) {
  const body = { ...payload, exp: Math.floor(now() / 1000) + ttl };
  const data = b64url(new TextEncoder().encode(JSON.stringify(body)));
  const sig = await hmac(new TextEncoder().encode(secret), data);
  return `${data}.${b64url(sig)}`;
}

export async function verifyToken(token, secret) {
  if (!token || typeof token !== 'string') return null;
  const index = token.lastIndexOf('.');
  if (index < 1) return null;
  const data = token.slice(0, index);
  const sig = token.slice(index + 1);
  const expected = b64url(await hmac(new TextEncoder().encode(secret), data));
  if (expected.length !== sig.length) return null;
  let diff = 0;
  for (let i = 0; i < expected.length; i += 1) diff |= expected.charCodeAt(i) ^ sig.charCodeAt(i);
  if (diff !== 0) return null;
  try {
    const payload = JSON.parse(new TextDecoder().decode(FROM_B64URL(data)));
    if (!payload.exp || payload.exp * 1000 < now()) return null;
    return payload;
  } catch {
    return null;
  }
}

export function publicUser(row) {
  if (!row) return null;
  return {
    id: row.id,
    username: row.username,
    email: row.email,
    avatarUrl: row.avatar_url,
    createdAt: row.created_at,
  };
}

export async function getUserFromRequest(request, env) {
  const header = request.headers.get('Authorization') || '';
  const token = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
  if (!token) return null;
  const payload = await verifyToken(token, env.AUTH_SECRET);
  if (!payload || !payload.uid) return null;
  const row = await env.DB.prepare('SELECT * FROM users WHERE id = ?1').bind(payload.uid).first();
  return row || null;
}

export async function requireUser(request, env) {
  const user = await getUserFromRequest(request, env);
  if (!user) throw new HttpError(401, '请先登录');
  return user;
}

export const USERNAME_RE = /^[A-Za-z0-9_-]{3,32}$/;
export const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

export async function createSession(user, env) {
  const token = await signToken({ uid: user.id }, env.AUTH_SECRET);
  return { token, user: publicUser(user) };
}

export function newUserId() {
  return uid();
}
