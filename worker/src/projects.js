// 项目（扩展）与成员权限

import {
  HttpError,
  json,
  now,
  slugify,
  uid,
} from './util.js';
import { requireUser, getUserFromRequest } from './auth.js';
import { publicUrl } from './s3.js';

export const VISIBILITIES = ['public', 'unlisted', 'private'];
export const ROLES = ['owner', 'admin', 'member'];

export function isSiteAdmin(user, env) {
  if (!user) return false;
  const list = (env.ADMIN_USERNAMES || '')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  return list.includes(String(user.username || '').toLowerCase());
}

export async function getProjectBySlug(env, slug) {
  const row = await env.DB.prepare(
    `SELECT p.*, u.username AS owner_username, u.avatar_url AS owner_avatar
       FROM projects p JOIN users u ON u.id = p.owner_id
      WHERE p.slug = ?1`,
  )
    .bind(slug)
    .first();
  return row || null;
}

export async function getProjectById(env, id) {
  return (await env.DB.prepare('SELECT * FROM projects WHERE id = ?1').bind(id).first()) || null;
}

export async function getRole(env, projectId, userId) {
  if (!userId) return null;
  const row = await env.DB.prepare(
    'SELECT role FROM project_members WHERE project_id = ?1 AND user_id = ?2',
  )
    .bind(projectId, userId)
    .first();
  return row ? row.role : null;
}

export function canView(project, role) {
  if (!project) return false;
  if (project.status === 'deleted') return role === 'owner';
  if (project.visibility === 'private') return Boolean(role);
  return true;
}

export function canManage(project, role, user, env) {
  if (!project) return false;
  if (role === 'owner' || role === 'admin') return true;
  return isSiteAdmin(user, env);
}

async function loadProjectWithAccess(env, slug, request, { needManage = false } = {}) {
  const project = await getProjectBySlug(env, slug);
  if (!project) throw new HttpError(404, '项目不存在');
  const viewer = await getUserFromRequest(request, env);
  const role = await getRole(env, project.id, viewer ? viewer.id : null);
  if (needManage) {
    if (!canManage(project, role, viewer, env)) throw new HttpError(403, '没有管理权限');
    return { project, viewer, role };
  }
  if (!canView(project, role)) throw new HttpError(403, '该项目未公开');
  return { project, viewer, role };
}

function shapeProject(row, role) {
  return {
    id: row.id,
    slug: row.slug,
    name: row.name,
    summary: row.summary || '',
    description: row.description || '',
    iconUrl: row.icon_url || '',
    visibility: row.visibility,
    status: row.status,
    downloads: row.downloads || 0,
    owner: { id: row.owner_id, username: row.owner_username || '' },
    myRole: role || null,
    versionCount: row.version_count ?? undefined,
    latestVersion: row.latest_version ?? undefined,
    updatedAt: row.updated_at,
    createdAt: row.created_at,
  };
}

const LIST_SQL = `
  SELECT p.*, u.username AS owner_username,
         (SELECT COUNT(*) FROM versions v WHERE v.project_id = p.id) AS version_count,
         (SELECT v.version FROM versions v WHERE v.project_id = p.id
            ORDER BY v.created_at DESC LIMIT 1) AS latest_version
    FROM projects p JOIN users u ON u.id = p.owner_id
   WHERE p.visibility = 'public' AND p.status = 'active'
`;

export async function listProjects(request, env) {
  const url = new URL(request.url);
  const q = (url.searchParams.get('q') || '').trim();
  const page = Math.max(Number(url.searchParams.get('page') || 1), 1);
  const pageSize = Math.min(Math.max(Number(url.searchParams.get('pageSize') || 20), 1), 50);
  const offset = (page - 1) * pageSize;

  let sql = LIST_SQL;
  const binds = [];
  if (q) {
    sql += ' AND (p.name LIKE ?1 OR p.summary LIKE ?1 OR p.slug LIKE ?1)';
    binds.push(`%${q}%`);
  }
  sql += ' ORDER BY p.updated_at DESC LIMIT ' + pageSize + ' OFFSET ' + offset;

  const stmt = binds.length ? env.DB.prepare(sql).bind(...binds) : env.DB.prepare(sql);
  const { results } = await stmt.all();

  const countSql = q
    ? `SELECT COUNT(*) AS c FROM projects p WHERE p.visibility = 'public' AND p.status = 'active'
        AND (p.name LIKE ?1 OR p.summary LIKE ?1 OR p.slug LIKE ?1)`
    : `SELECT COUNT(*) AS c FROM projects p WHERE p.visibility = 'public' AND p.status = 'active'`;
  const countRow = binds.length
    ? await env.DB.prepare(countSql).bind(...binds).first()
    : await env.DB.prepare(countSql).first();

  return json({
    items: results.map((r) => shapeProject(r, null)),
    total: countRow ? countRow.c : 0,
    page,
    pageSize,
  });
}

export async function getProject(request, env, slug) {
  const { project, role } = await loadProjectWithAccess(env, slug, request);
  const { results: versions } = await env.DB.prepare(
    `SELECT * FROM versions WHERE project_id = ?1 ORDER BY created_at DESC`,
  )
    .bind(project.id)
    .all();
  const { results: members } = await env.DB.prepare(
    `SELECT m.role, u.id, u.username, u.avatar_url
       FROM project_members m JOIN users u ON u.id = m.user_id
      WHERE m.project_id = ?1 ORDER BY m.role, u.username`,
  )
    .bind(project.id)
    .all();

  return json({
    project: shapeProject(project, role),
    versions: versions.map((v) => ({
      id: v.id,
      version: v.version,
      channel: v.channel,
      changelog: v.changelog,
      fileName: v.file_name,
      fileSize: v.file_size,
      downloads: v.downloads,
      createdAt: v.created_at,
      fileUrl: project.visibility === 'private' ? null : publicUrl(env, v.file_key),
    })),
    members: members.map((m) => ({
      id: m.id,
      username: m.username,
      avatarUrl: m.avatar_url,
      role: m.role,
    })),
  });
}

export async function createProject(request, env) {
  const user = await requireUser(request, env);
  const body = await request.json().catch(() => ({}));
  const name = String(body.name || '').trim();
  const summary = String(body.summary || '').trim();
  const description = String(body.description || '').trim();
  const visibility = VISIBILITIES.includes(body.visibility) ? body.visibility : 'public';

  if (name.length < 2 || name.length > 60) throw new HttpError(400, '名称需 2-60 个字符');
  if (summary.length > 200) throw new HttpError(400, '简介最多 200 字');

  let slug = slugify(body.slug || name);
  const exists = await env.DB.prepare('SELECT id FROM projects WHERE slug = ?1').bind(slug).first();
  if (exists) {
    slug = `${slug}-${uid().slice(0, 4)}`;
  }

  const id = uid();
  const ts = now();
  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO projects (id, slug, name, summary, description, owner_id, visibility, status, downloads, created_at, updated_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, 'active', 0, ?8, ?8)`,
    ).bind(id, slug, name, summary, description, user.id, visibility, ts),
    env.DB.prepare(
      `INSERT INTO project_members (project_id, user_id, role, created_at) VALUES (?1, ?2, 'owner', ?3)`,
    ).bind(id, user.id, ts),
  ]);

  const project = await getProjectBySlug(env, slug);
  return json({ project: shapeProject({ ...project, owner_username: user.username }, 'owner') }, 201);
}

export async function updateProject(request, env, slug) {
  const { project, viewer, role } = await loadProjectWithAccess(env, slug, request, { needManage: true });
  const body = await request.json().catch(() => ({}));

  const fields = [];
  const values = [];
  const push = (sql, value) => {
    values.push(value);
    fields.push(sql.replace('?', `?${values.length}`));
  };

  if (typeof body.name === 'string') {
    const name = body.name.trim();
    if (name.length < 2 || name.length > 60) throw new HttpError(400, '名称需 2-60 个字符');
    push('name = ?', name);
  }
  if (typeof body.summary === 'string') {
    const summary = body.summary.trim();
    if (summary.length > 200) throw new HttpError(400, '简介最多 200 字');
    push('summary = ?', summary);
  }
  if (typeof body.description === 'string') push('description = ?', body.description.trim());
  if (typeof body.iconUrl === 'string') push('icon_url = ?', body.iconUrl.trim());

  if (typeof body.visibility === 'string') {
    if (!VISIBILITIES.includes(body.visibility)) throw new HttpError(400, '可见性取值不合法');
    push('visibility = ?', body.visibility);
  }
  if (typeof body.status === 'string') {
    if (!['active', 'archived'].includes(body.status)) throw new HttpError(400, '状态只能切换为 active 或 archived');
    if (!['owner'].includes(role) && !isSiteAdmin(viewer, env)) throw new HttpError(403, '仅项目所有者可归档');
    push('status = ?', body.status);
  }

  if (!fields.length) throw new HttpError(400, '没有需要更新的字段');

  values.push(now(), project.id);
  await env.DB.prepare(
    `UPDATE projects SET ${fields.join(', ')}, updated_at = ?${values.length - 1} WHERE id = ?${values.length}`,
  )
    .bind(...values)
    .run();

  const updated = await getProjectBySlug(env, slug);
  return json({ project: shapeProject(updated, role) });
}

export async function deleteProject(request, env, slug) {
  const { project, viewer, role } = await loadProjectWithAccess(env, slug, request, { needManage: true });
  if (role !== 'owner' && !isSiteAdmin(viewer, env)) throw new HttpError(403, '仅项目所有者可删除');
  const body = await request.json().catch(() => ({}));
  const hard = body.hard === true;

  if (hard) {
    const { results } = await env.DB.prepare('SELECT file_key FROM versions WHERE project_id = ?1')
      .bind(project.id)
      .all();
    const { deleteObject } = await import('./s3.js');
    for (const row of results) {
      try {
        await deleteObject(env, row.file_key);
      } catch {
        // 单个对象删除失败不阻塞数据库清理
      }
    }
    await env.DB.batch([
      env.DB.prepare('DELETE FROM versions WHERE project_id = ?1').bind(project.id),
      env.DB.prepare('DELETE FROM project_members WHERE project_id = ?1').bind(project.id),
      env.DB.prepare('DELETE FROM projects WHERE id = ?1').bind(project.id),
    ]);
    return json({ ok: true, deleted: 'hard' });
  }

  await env.DB.prepare("UPDATE projects SET status = 'deleted', updated_at = ?2 WHERE id = ?1")
    .bind(project.id, now())
    .run();
  return json({ ok: true, deleted: 'soft' });
}

export async function listMembers(request, env, slug) {
  const { project, role } = await loadProjectWithAccess(env, slug, request);
  const { results } = await env.DB.prepare(
    `SELECT m.role, u.id, u.username, u.avatar_url
       FROM project_members m JOIN users u ON u.id = m.user_id
      WHERE m.project_id = ?1 ORDER BY CASE m.role WHEN 'owner' THEN 0 WHEN 'admin' THEN 1 ELSE 2 END`,
  )
    .bind(project.id)
    .all();
  return json({
    canManage: canManage(project, role, await getUserFromRequest(request, env), env),
    members: results.map((m) => ({ id: m.id, username: m.username, avatarUrl: m.avatar_url, role: m.role })),
  });
}

export async function addMember(request, env, slug) {
  const { project, viewer, role } = await loadProjectWithAccess(env, slug, request, { needManage: true });
  const body = await request.json().catch(() => ({}));
  const username = String(body.username || '').trim();
  const wantRole = ROLES.includes(body.role) ? body.role : 'member';
  if (!username) throw new HttpError(400, '请填写用户名');
  if (wantRole !== 'member' && role !== 'owner' && !isSiteAdmin(viewer, env)) {
    throw new HttpError(403, '只有所有者可以添加管理员');
  }
  const target = await env.DB.prepare('SELECT * FROM users WHERE username_lower = ?1')
    .bind(username.toLowerCase())
    .first();
  if (!target) throw new HttpError(404, '用户不存在');
  const existing = await getRole(env, project.id, target.id);
  if (existing) throw new HttpError(409, '该用户已在管理组中');

  await env.DB.prepare(
    'INSERT INTO project_members (project_id, user_id, role, created_at) VALUES (?1, ?2, ?3, ?4)',
  )
    .bind(project.id, target.id, wantRole, now())
    .run();
  return json({ ok: true, member: { id: target.id, username: target.username, role: wantRole } }, 201);
}

export async function updateMember(request, env, slug, userId) {
  const { project, viewer, role } = await loadProjectWithAccess(env, slug, request, { needManage: true });
  if (role !== 'owner' && !isSiteAdmin(viewer, env)) throw new HttpError(403, '只有所有者可以调整角色');
  const body = await request.json().catch(() => ({}));
  if (!ROLES.includes(body.role)) throw new HttpError(400, '角色不合法');
  if (body.role === 'owner') throw new HttpError(400, '不能直接把成员设为所有者');
  const current = await getRole(env, project.id, userId);
  if (!current) throw new HttpError(404, '成员不存在');
  if (current === 'owner') throw new HttpError(400, '不能修改所有者角色');
  await env.DB.prepare('UPDATE project_members SET role = ?3 WHERE project_id = ?1 AND user_id = ?2')
    .bind(project.id, userId, body.role)
    .run();
  return json({ ok: true });
}

export async function removeMember(request, env, slug, userId) {
  const { project, viewer, role } = await loadProjectWithAccess(env, slug, request, { needManage: true });
  const current = await getRole(env, project.id, userId);
  if (!current) throw new HttpError(404, '成员不存在');
  if (current === 'owner') throw new HttpError(400, '不能移除项目所有者');
  if (role !== 'owner' && !isSiteAdmin(viewer, env) && current === 'admin') {
    throw new HttpError(403, '只有所有者可以移除管理员');
  }
  await env.DB.prepare('DELETE FROM project_members WHERE project_id = ?1 AND user_id = ?2')
    .bind(project.id, userId)
    .run();
  return json({ ok: true });
}

export async function myProjects(request, env) {
  const user = await requireUser(request, env);
  const { results } = await env.DB.prepare(
    `SELECT p.*, u.username AS owner_username,
            (SELECT COUNT(*) FROM versions v WHERE v.project_id = p.id) AS version_count,
            (SELECT v.version FROM versions v WHERE v.project_id = p.id ORDER BY v.created_at DESC LIMIT 1) AS latest_version,
            m.role AS my_role
       FROM projects p
       JOIN users u ON u.id = p.owner_id
       JOIN project_members m ON m.project_id = p.id
      WHERE m.user_id = ?1 AND p.status != 'deleted'
      ORDER BY p.updated_at DESC`,
  )
    .bind(user.id)
    .all();
  return json({
    items: results.map((r) => shapeProject(r, r.my_role)),
  });
}
