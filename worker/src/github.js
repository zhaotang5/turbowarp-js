// GitHub OAuth 登录

import { HttpError, json, now, redirect, uid, uid as genId } from './util.js';
import { createSession } from './auth.js';

function callbackUrl(request) {
  return `${new URL(request.url).origin}/api/auth/github/callback`;
}

export async function githubStart(request, env) {
  if (!env.GITHUB_CLIENT_ID || !env.GITHUB_CLIENT_SECRET) {
    throw new HttpError(500, 'GitHub 登录未配置');
  }
  const state = uid();
  const url = new URL('https://github.com/login/oauth/authorize');
  url.searchParams.set('client_id', env.GITHUB_CLIENT_ID);
  url.searchParams.set('redirect_uri', callbackUrl(request));
  url.searchParams.set('scope', 'read:user user:email');
  url.searchParams.set('state', state);
  url.searchParams.set('allow_signup', 'true');

  return new Response(null, {
    status: 302,
    headers: {
      Location: url.toString(),
      'Set-Cookie': `tw_oauth_state=${state}; Path=/api/auth/github; HttpOnly; Secure; SameSite=Lax; Max-Age=600`,
      'Cache-Control': 'no-store',
    },
  });
}

function readCookie(request, name) {
  const cookie = request.headers.get('Cookie') || '';
  for (const part of cookie.split(';')) {
    const [k, ...rest] = part.trim().split('=');
    if (k === name) return rest.join('=');
  }
  return '';
}

function siteRedirect(env, params) {
  const base = (env.SITE_URL || 'http://localhost:8080').replace(/\/+$/, '');
  const query = new URLSearchParams(params).toString();
  return redirect(`${base}/#/auth?${query}`, { 'Cache-Control': 'no-store' });
}

async function githubFetch(url, token) {
  const res = await fetch(url, {
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/vnd.github+json',
      'User-Agent': 'tw-ext-store',
    },
  });
  if (!res.ok) throw new HttpError(502, `GitHub 接口异常 ${res.status}`);
  return res.json();
}

function uniqueUsername(base) {
  const clean = String(base || 'user')
    .replace(/[^A-Za-z0-9_-]/g, '')
    .slice(0, 24) || 'user';
  const padded = clean.length < 3 ? `${clean}_gh` : clean;
  return `${padded}${Math.floor(Math.random() * 9000 + 1000)}`.slice(0, 32);
}

export async function githubCallback(request, env) {
  const url = new URL(request.url);
  const code = url.searchParams.get('code');
  const state = url.searchParams.get('state');
  const cookieState = readCookie(request, 'tw_oauth_state');

  if (url.searchParams.get('error')) {
    return siteRedirect(env, { error: url.searchParams.get('error_description') || 'GitHub 授权被取消' });
  }
  if (!code || !state || state !== cookieState) {
    return siteRedirect(env, { error: '登录状态校验失败，请重试' });
  }

  const tokenRes = await fetch('https://github.com/login/oauth/access_token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({
      client_id: env.GITHUB_CLIENT_ID,
      client_secret: env.GITHUB_CLIENT_SECRET,
      code,
      redirect_uri: callbackUrl(request),
    }),
  });
  const tokenData = await tokenRes.json().catch(() => ({}));
  if (!tokenData.access_token) {
    return siteRedirect(env, { error: tokenData.error_description || '无法获取 GitHub 令牌' });
  }

  const ghUser = await githubFetch('https://api.github.com/user', tokenData.access_token);
  let email = ghUser.email || '';
  if (!email) {
    try {
      const emails = await githubFetch('https://api.github.com/user/emails', tokenData.access_token);
      const primary = emails.find((e) => e.primary && e.verified) || emails.find((e) => e.verified);
      if (primary) email = primary.email;
    } catch {
      // 邮箱接口失败不影响登录
    }
  }

  const githubId = String(ghUser.id);
  let user = await env.DB.prepare('SELECT * FROM users WHERE github_id = ?1').bind(githubId).first();

  if (!user && email) {
    user = await env.DB.prepare('SELECT * FROM users WHERE email = ?1').bind(email.toLowerCase()).first();
    if (user) {
      await env.DB.prepare('UPDATE users SET github_id = ?2 WHERE id = ?1').bind(user.id, githubId).run();
      user.github_id = githubId;
    }
  }

  if (!user) {
    const id = genId();
    let username = uniqueUsername(ghUser.login);
    for (let i = 0; i < 5; i += 1) {
      const clash = await env.DB.prepare('SELECT id FROM users WHERE username_lower = ?1')
        .bind(username.toLowerCase())
        .first();
      if (!clash) break;
      username = uniqueUsername(ghUser.login);
    }
    await env.DB.prepare(
      `INSERT INTO users (id, username, username_lower, email, password_hash, github_id, avatar_url, created_at)
       VALUES (?1, ?2, ?3, ?4, NULL, ?5, ?6, ?7)`,
    )
      .bind(id, username, username.toLowerCase(), email ? email.toLowerCase() : null, githubId, ghUser.avatar_url || '', now())
      .run();
    user = await env.DB.prepare('SELECT * FROM users WHERE id = ?1').bind(id).first();
  } else if (ghUser.avatar_url && !user.avatar_url) {
    await env.DB.prepare('UPDATE users SET avatar_url = ?2 WHERE id = ?1').bind(user.id, ghUser.avatar_url).run();
  }

  const session = await createSession(user, env);
  return siteRedirect(env, { token: session.token });
}

export async function githubUnlink(request, env) {
  const { requireUser } = await import('./auth.js');
  const user = await requireUser(request, env);
  if (!user.password_hash) throw new HttpError(400, '请先设置密码再解绑 GitHub');
  await env.DB.prepare('UPDATE users SET github_id = NULL WHERE id = ?1').bind(user.id).run();
  return json({ ok: true });
}
