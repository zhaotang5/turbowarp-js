// 版本：签发上传地址、登记版本、更新日志、下载、删除

import { HttpError, hex, hmac, json, now, uid } from './util.js';
import { getUserFromRequest } from './auth.js';
import {
  canManage,
  canView,
  getProjectBySlug,
  getRole,
} from './projects.js';
import { deleteObject, downloadUrl, headObject, presign, publicUrl } from './s3.js';

export const CHANNELS = ['release', 'beta', 'alpha'];
export const DEFAULT_MAX_BYTES = 35 * 1024 * 1024;

const SEMVER_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;

function maxBytes(env) {
  return Number(env.MAX_UPLOAD_BYTES || DEFAULT_MAX_BYTES);
}

// 浏览器直传需要桶支持 CORS，雨云控制台没有这个入口，所以默认让文件经过 Worker 转发
async function uploadSignature(env, key, exp) {
  const secret = new TextEncoder().encode(`upload|${key}|${exp}`);
  return hex(await hmac(secret, env.AUTH_SECRET || ''));
}

export function shapeVersion(row) {
  return {
    id: row.id,
    version: row.version,
    channel: row.channel,
    changelog: row.changelog || '',
    fileName: row.file_name,
    fileSize: row.file_size,
    downloads: row.downloads || 0,
    createdAt: row.created_at,
  };
}

async function loadAccess(env, slug, request, needManage) {
  const project = await getProjectBySlug(env, slug);
  if (!project) throw new HttpError(404, '项目不存在');
  const viewer = await getUserFromRequest(request, env);
  const role = await getRole(env, project.id, viewer ? viewer.id : null);
  if (needManage) {
    if (!canManage(project, role, viewer, env)) throw new HttpError(403, '没有管理权限');
  } else if (!canView(project, role)) {
    throw new HttpError(403, '该项目未公开');
  }
  return { project, viewer, role };
}

export async function createUploadUrl(request, env, slug) {
  const { project } = await loadAccess(env, slug, request, true);
  const body = await request.json().catch(() => ({}));
  const size = Number(body.size || 0);
  const fileName = String(body.fileName || 'extension.js').slice(-120);
  const limit = maxBytes(env);

  if (!size || size <= 0) throw new HttpError(400, '文件大小无效');
  if (size > limit) {
    throw new HttpError(413, `文件超过 ${(limit / 1024 / 1024).toFixed(0)} MB 限制`);
  }
  if (!/\.js$/i.test(fileName)) throw new HttpError(400, '只接受 .js 扩展文件');

  const key = `extensions/${project.id}/${uid()}/${Date.now()}-${fileName.replace(/[^\w.\-]/g, '_')}`;
  const expires = 900;
  const directUrl = await presign(env, { key, method: 'PUT', expires });

  const exp = Math.floor(Date.now() / 1000) + expires;
  const sig = await uploadSignature(env, key, exp);
  const origin = new URL(request.url).origin;

  return json({
    // uploadUrl 交给前端直接 PUT：指向 Worker 转发，浏览器只和 Worker 同域通信，不依赖桶的 CORS
    uploadUrl: `${origin}/api/projects/${encodeURIComponent(slug)}/versions/upload?key=${encodeURIComponent(key)}&exp=${exp}&sig=${sig}`,
    // 如果桶将来配好了跨域，前端可以改回用直传地址，少占 Worker 流量
    directUrl,
    key,
    expiresIn: expires,
    headers: { 'Content-Type': 'text/javascript; charset=utf-8' },
    maxBytes: limit,
  });
}

// 文件经 Worker 转发到对象存储：浏览器只和 Worker 同域通信，不依赖桶的跨域配置
export async function proxyUpload(request, env, slug) {
  // 权限由签名保证（签名只发给有管理权限的人），这里不再要求 Authorization 头
  const project = await getProjectBySlug(env, slug);
  if (!project) throw new HttpError(404, '项目不存在');
  const url = new URL(request.url);
  const key = url.searchParams.get('key') || '';
  const exp = Number(url.searchParams.get('exp') || 0);
  const sig = url.searchParams.get('sig') || '';
  const limit = maxBytes(env);

  if (!key.startsWith(`extensions/${project.id}/`)) throw new HttpError(400, '文件 Key 不匹配');
  if (!exp || exp * 1000 < Date.now()) throw new HttpError(400, '上传地址已过期，请重新发起');
  if (sig !== (await uploadSignature(env, key, exp))) throw new HttpError(403, '上传签名无效');
  if (!request.body) throw new HttpError(400, '缺少文件内容');

  const declared = Number(request.headers.get('content-length') || 0);
  if (declared > limit) throw new HttpError(413, `文件超过 ${(limit / 1024 / 1024).toFixed(0)} MB 限制`);

  const putUrl = await presign(env, { key, method: 'PUT', expires: 300 });
  const res = await fetch(putUrl, {
    method: 'PUT',
    body: request.body,
    duplex: 'half',
    headers: { 'content-type': 'text/javascript; charset=utf-8' },
  });
  if (!res.ok) {
    const detail = await res.text().catch(() => '');
    throw new HttpError(502, `对象存储写入失败（${res.status}）${detail ? ' ' + detail.slice(0, 120) : ''}`);
  }
  return json({ ok: true, key });
}

export async function commitVersion(request, env, slug) {
  const { project, viewer } = await loadAccess(env, slug, request, true);
  const body = await request.json().catch(() => ({}));
  const version = String(body.version || '').trim();
  const channel = CHANNELS.includes(body.channel) ? body.channel : 'release';
  const changelog = String(body.changelog || '').trim();
  const key = String(body.key || '');
  const fileName = String(body.fileName || 'extension.js').slice(-120);
  const limit = maxBytes(env);

  if (!SEMVER_RE.test(version)) throw new HttpError(400, '版本号需符合语义化版本，例如 0.1.0 或 0.2.0-beta.1');
  if (!key.startsWith(`extensions/${project.id}/`)) throw new HttpError(400, '文件 Key 不匹配');
  if (changelog.length > 5000) throw new HttpError(400, '更新日志过长');

  const dup = await env.DB.prepare('SELECT id FROM versions WHERE project_id = ?1 AND version = ?2')
    .bind(project.id, version)
    .first();
  if (dup) throw new HttpError(409, `版本 ${version} 已存在`);

  const head = await headObject(env, key);
  if (!head.exists) throw new HttpError(400, '未检测到上传文件，请重新上传');
  if (head.size > limit) {
    await deleteObject(env, key).catch(() => {});
    throw new HttpError(413, `文件超过 ${(limit / 1024 / 1024).toFixed(0)} MB 限制`);
  }

  const id = uid();
  await env.DB.prepare(
    `INSERT INTO versions (id, project_id, version, channel, changelog, file_key, file_name, file_size, downloads, uploaded_by, created_at)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, 0, ?9, ?10)`,
  )
    .bind(id, project.id, version, channel, changelog, key, fileName, head.size, viewer.id, now())
    .run();

  await env.DB.prepare('UPDATE projects SET updated_at = ?2 WHERE id = ?1').bind(project.id, now()).run();

  const row = await env.DB.prepare('SELECT * FROM versions WHERE id = ?1').bind(id).first();
  return json({ version: shapeVersion(row) }, 201);
}

export async function updateVersion(request, env, slug, versionId) {
  const { project } = await loadAccess(env, slug, request, true);
  const body = await request.json().catch(() => ({}));
  const row = await env.DB.prepare('SELECT * FROM versions WHERE id = ?1 AND project_id = ?2')
    .bind(versionId, project.id)
    .first();
  if (!row) throw new HttpError(404, '版本不存在');

  const fields = [];
  const values = [];
  if (typeof body.changelog === 'string') {
    if (body.changelog.length > 5000) throw new HttpError(400, '更新日志过长');
    values.push(body.changelog.trim());
    fields.push(`changelog = ?${values.length}`);
  }
  if (typeof body.channel === 'string') {
    if (!CHANNELS.includes(body.channel)) throw new HttpError(400, '渠道取值不合法');
    values.push(body.channel);
    fields.push(`channel = ?${values.length}`);
  }
  if (!fields.length) throw new HttpError(400, '没有需要更新的字段');

  values.push(versionId);
  await env.DB.prepare(`UPDATE versions SET ${fields.join(', ')} WHERE id = ?${values.length}`)
    .bind(...values)
    .run();

  const updated = await env.DB.prepare('SELECT * FROM versions WHERE id = ?1').bind(versionId).first();
  return json({ version: shapeVersion(updated) });
}

export async function deleteVersion(request, env, slug, versionId) {
  const { project } = await loadAccess(env, slug, request, true);
  const row = await env.DB.prepare('SELECT * FROM versions WHERE id = ?1 AND project_id = ?2')
    .bind(versionId, project.id)
    .first();
  if (!row) throw new HttpError(404, '版本不存在');
  await env.DB.prepare('DELETE FROM versions WHERE id = ?1').bind(versionId).run();
  await deleteObject(env, row.file_key).catch(() => {});
  return json({ ok: true });
}

export async function downloadVersion(request, env, slug, versionId) {
  const { project } = await loadAccess(env, slug, request, false);
  const row = await env.DB.prepare('SELECT * FROM versions WHERE id = ?1 AND project_id = ?2')
    .bind(versionId, project.id)
    .first();
  if (!row) throw new HttpError(404, '版本不存在');

  await env.DB.batch([
    env.DB.prepare('UPDATE versions SET downloads = downloads + 1 WHERE id = ?1').bind(versionId),
    env.DB.prepare('UPDATE projects SET downloads = downloads + 1 WHERE id = ?1').bind(project.id),
  ]);

  const url = project.visibility === 'private'
    ? await downloadUrl(env, row.file_key, 600)
    : publicUrl(env, row.file_key);
  return new Response(null, {
    status: 302,
    headers: {
      Location: url,
      'Cache-Control': 'no-store',
      'Access-Control-Allow-Origin': request.headers.get('Origin') || '*',
    },
  });
}

export async function latestVersions(request, env, slug) {
  const { project } = await loadAccess(env, slug, request, false);
  const { results } = await env.DB.prepare(
    `SELECT * FROM versions WHERE project_id = ?1 ORDER BY created_at DESC`,
  )
    .bind(project.id)
    .all();
  const byChannel = {};
  for (const ch of CHANNELS) {
    const hit = results.find((v) => v.channel === ch);
    if (hit) byChannel[ch] = shapeVersion(hit);
  }
  return json({ latest: byChannel, total: results.length });
}
