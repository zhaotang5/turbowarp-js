// Worker 入口：CORS、路由分发、错误处理

import { HttpError, json } from './util.js';
import { changePassword, login, me, register } from './accounts.js';
import { probeStorage } from './diagnostics.js';
import { githubCallback, githubStart, githubUnlink } from './github.js';
import {
  addMember,
  createProject,
  deleteProject,
  getProject,
  listMembers,
  listProjects,
  myProjects,
  removeMember,
  updateMember,
  updateProject,
} from './projects.js';
import {
  commitVersion,
  createUploadUrl,
  deleteVersion,
  downloadVersion,
  latestVersions,
  proxyUpload,
  updateVersion,
} from './versions.js';

const routes = [
  ['GET', /^\/api\/health$/, () => json({ ok: true, service: 'tw-ext-store', version: '0.1.0' })],
  ['GET', /^\/api\/diagnostics\/s3$/, (req, env) => probeStorage(req, env)],

  ['POST', /^\/api\/auth\/register$/, (req, env) => register(req, env)],
  ['POST', /^\/api\/auth\/login$/, (req, env) => login(req, env)],
  ['GET', /^\/api\/auth\/me$/, (req, env) => me(req, env)],
  ['POST', /^\/api\/auth\/password$/, (req, env) => changePassword(req, env)],
  ['GET', /^\/api\/auth\/github\/start$/, (req, env) => githubStart(req, env)],
  ['GET', /^\/api\/auth\/github\/callback$/, (req, env) => githubCallback(req, env)],
  ['POST', /^\/api\/auth\/github\/unlink$/, (req, env) => githubUnlink(req, env)],

  ['GET', /^\/api\/projects$/, (req, env) => listProjects(req, env)],
  ['POST', /^\/api\/projects$/, (req, env) => createProject(req, env)],
  ['GET', /^\/api\/me\/projects$/, (req, env) => myProjects(req, env)],

  ['GET', /^\/api\/projects\/([^/]+)$/, (req, env, [, slug]) => getProject(req, env, slug)],
  ['PATCH', /^\/api\/projects\/([^/]+)$/, (req, env, [, slug]) => updateProject(req, env, slug)],
  ['DELETE', /^\/api\/projects\/([^/]+)$/, (req, env, [, slug]) => deleteProject(req, env, slug)],

  ['GET', /^\/api\/projects\/([^/]+)\/members$/, (req, env, [, slug]) => listMembers(req, env, slug)],
  ['POST', /^\/api\/projects\/([^/]+)\/members$/, (req, env, [, slug]) => addMember(req, env, slug)],
  ['PATCH', /^\/api\/projects\/([^/]+)\/members\/([^/]+)$/, (req, env, [, slug, id]) => updateMember(req, env, slug, id)],
  ['DELETE', /^\/api\/projects\/([^/]+)\/members\/([^/]+)$/, (req, env, [, slug, id]) => removeMember(req, env, slug, id)],

  ['GET', /^\/api\/projects\/([^/]+)\/versions\/latest$/, (req, env, [, slug]) => latestVersions(req, env, slug)],
  ['POST', /^\/api\/projects\/([^/]+)\/versions\/upload-url$/, (req, env, [, slug]) => createUploadUrl(req, env, slug)],
  ['PUT', /^\/api\/projects\/([^/]+)\/versions\/upload$/, (req, env, [, slug]) => proxyUpload(req, env, slug)],
  ['POST', /^\/api\/projects\/([^/]+)\/versions$/, (req, env, [, slug]) => commitVersion(req, env, slug)],
  ['PATCH', /^\/api\/projects\/([^/]+)\/versions\/([^/]+)$/, (req, env, [, slug, id]) => updateVersion(req, env, slug, id)],
  ['DELETE', /^\/api\/projects\/([^/]+)\/versions\/([^/]+)$/, (req, env, [, slug, id]) => deleteVersion(req, env, slug, id)],
  ['GET', /^\/api\/projects\/([^/]+)\/versions\/([^/]+)\/download$/, (req, env, [, slug, id]) => downloadVersion(req, env, slug, id)],
];

function allowedOrigins(env) {
  const list = new Set();
  const add = (value) => {
    String(value || '')
      .split(',')
      .map((s) => s.trim().replace(/\/+$/, ''))
      .filter(Boolean)
      .forEach((s) => list.add(s));
  };
  add(env.ALLOWED_ORIGINS);
  if (env.SITE_URL) add(env.SITE_URL.replace(/\/#?\/?.*$/, ''));
  list.add('http://localhost:8080');
  list.add('http://127.0.0.1:8080');
  return list;
}

function corsHeaders(request, env) {
  const origin = request.headers.get('Origin');
  const allowed = allowedOrigins(env);
  const ok = origin && (allowed.has(origin) || /^http:\/\/localhost(:\d+)?$/.test(origin));
  return {
    'Access-Control-Allow-Origin': ok ? origin : 'null',
    'Access-Control-Allow-Methods': 'GET,POST,PUT,PATCH,DELETE,OPTIONS',
    'Access-Control-Allow-Headers': 'Authorization,Content-Type',
    'Access-Control-Max-Age': '86400',
    Vary: 'Origin',
  };
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: corsHeaders(request, env) });
    }

    if (url.pathname === '/' || url.pathname === '') {
      return json({
        service: 'tw-ext-store',
        version: '0.1.0',
        docs: 'https://github.com/zhaotang5/turbowarp-js',
      });
    }

    try {
      for (const [method, pattern, handler] of routes) {
        if (request.method !== method) continue;
        const match = pattern.exec(url.pathname);
        if (!match) continue;
        const res = await handler(request, env, match);
        const headers = new Headers(res.headers);
        for (const [k, v] of Object.entries(corsHeaders(request, env))) headers.set(k, v);
        return new Response(res.body, { status: res.status, headers });
      }
      return new Response(JSON.stringify({ error: '接口不存在' }), {
        status: 404,
        headers: { 'Content-Type': 'application/json; charset=utf-8', ...corsHeaders(request, env) },
      });
    } catch (err) {
      if (err instanceof HttpError) {
        return json({ error: err.message }, err.status, corsHeaders(request, env));
      }
      const message = err && err.message ? err.message : '服务器内部错误';
      return json({ error: message }, 500, corsHeaders(request, env));
    }
  },
};
