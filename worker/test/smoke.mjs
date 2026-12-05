// 本地冒烟测试：用 node:sqlite 模拟 D1，跑通注册 / 建项目 / 发版本 / 权限 / 归档
// 运行：node --experimental-sqlite worker/test/smoke.mjs
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import assert from 'node:assert/strict';
import worker from '../src/index.js';

const schema = readFileSync(new URL('../schema.sql', import.meta.url), 'utf8');
const db = new DatabaseSync(':memory:');
db.exec(schema);

function wrap(sql, params = []) {
  return {
    bind(...args) {
      return wrap(sql, args);
    },
    async first() {
      const row = db.prepare(sql).get(...params);
      return row ? { ...row } : null;
    },
    async all() {
      return { results: db.prepare(sql).all(...params).map((r) => ({ ...r })) };
    },
    async run() {
      return { success: true, meta: db.prepare(sql).run(...params) };
    },
  };
}

const DB = {
  prepare: (sql) => wrap(sql),
  async batch(stmts) {
    return Promise.all(stmts.map((s) => s.run()));
  },
};

const env = {
  DB,
  AUTH_SECRET: 'test-secret',
  SITE_URL: 'https://site.test',
  ALLOWED_ORIGINS: 'https://site.test',
  S3_ENDPOINT: 'https://cn-sy1.rains3.com',
  S3_BUCKET: 'demo-bucket',
  S3_REGION: 'us-east-1',
  S3_ACCESS_KEY: 'AKIDEXAMPLE',
  S3_SECRET_KEY: 'secret',
  MAX_UPLOAD_BYTES: String(35 * 1024 * 1024),
  ADMIN_USERNAMES: '',
};

// 拦截对象存储的 HEAD / PUT / DELETE，返回可用的假响应
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, init = {}) => {
  const target = String(url);
  if (target.includes('rains3.com')) {
    if ((init.method || 'GET') === 'HEAD') {
      return new Response(null, { status: 200, headers: { 'content-length': '4096', 'content-type': 'text/javascript' } });
    }
    return new Response(null, { status: 204 });
  }
  return realFetch(url, init);
};

let token = '';
async function call(method, path, body, auth = true, origin = 'https://site.test') {
  const headers = { Origin: origin };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (auth && token) headers.Authorization = `Bearer ${token}`;
  const req = new Request(`https://api.test${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const res = await worker.fetch(req, env);
  const data = res.headers.get('content-type')?.includes('json') ? await res.json() : await res.text();
  return { status: res.status, data, headers: res.headers };
}

const steps = [];
function ok(name) {
  steps.push(name);
  console.log('PASS  ' + name);
}

// 1. 健康检查 + CORS
{
  const res = await call('GET', '/api/health', undefined, false);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('access-control-allow-origin'), 'https://site.test');
  ok('健康检查与 CORS 放行');
}

// 2. 注册
{
  const res = await call('POST', '/api/auth/register', {
    username: 'alice',
    email: 'alice@example.com',
    password: 'password123',
  }, false);
  assert.equal(res.status, 201, JSON.stringify(res.data));
  token = res.data.token;
  assert.equal(res.data.user.username, 'alice');
  ok('邮箱注册并签发令牌');
}

// 3. 重复注册被拒
{
  const res = await call('POST', '/api/auth/register', {
    username: 'alice',
    email: 'other@example.com',
    password: 'password123',
  }, false);
  assert.equal(res.status, 409);
  ok('重名注册返回 409');
}

// 4. 登录
{
  const res = await call('POST', '/api/auth/login', { account: 'alice@example.com', password: 'password123' }, false);
  assert.equal(res.status, 200);
  token = res.data.token;
  ok('邮箱密码登录');
}

// 5. 错误密码
{
  const res = await call('POST', '/api/auth/login', { account: 'alice', password: 'wrongpass' }, false);
  assert.equal(res.status, 401);
  ok('错误密码返回 401');
}

// 6. 创建项目
let slug = '';
{
  const res = await call('POST', '/api/projects', {
    name: 'Better Blocks',
    summary: '更好用的积木扩展',
    description: '给 TurboWarp 增加一些实用积木。',
    visibility: 'public',
  });
  assert.equal(res.status, 201, JSON.stringify(res.data));
  slug = res.data.project.slug;
  assert.equal(res.data.project.myRole, 'owner');
  ok('创建项目：' + slug);
}

// 7. 签发上传地址
let ticket = null;
{
  const res = await call('POST', `/api/projects/${slug}/versions/upload-url`, {
    size: 4096,
    fileName: 'better-blocks.js',
  });
  assert.equal(res.status, 200, JSON.stringify(res.data));
  ticket = res.data;
  assert.match(ticket.directUrl, /X-Amz-Signature=[0-9a-f]{64}$/);
  assert.match(ticket.uploadUrl, /\/versions\/upload\?key=/);
  assert.ok(ticket.key.startsWith('extensions/'));
  ok('签发上传地址（Worker 转发 + 直传备用）');
}

// 8. 经 Worker 转发上传，不依赖桶的 CORS
{
  const path = ticket.uploadUrl.replace('https://api.test', '');
  const res = await worker.fetch(
    new Request(`https://api.test${path}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'text/javascript; charset=utf-8' },
      body: 'x'.repeat(4096),
    }),
    env,
  );
  assert.equal(res.status, 200, await res.clone().text());
  ok('经 Worker 转发上传成功');
}

// 9. 超限文件被拒
{
  const res = await call('POST', `/api/projects/${slug}/versions/upload-url`, {
    size: 40 * 1024 * 1024,
    fileName: 'too-big.js',
  });
  assert.equal(res.status, 413);
  ok('超过 35MB 拒绝签发');
}

// 10. 登记版本
let versionId = '';
{
  const res = await call('POST', `/api/projects/${slug}/versions`, {
    version: '0.1.0',
    channel: 'release',
    changelog: '- 首个版本\n- 支持自定义积木',
    key: ticket.key,
    fileName: 'better-blocks.js',
  });
  assert.equal(res.status, 201, JSON.stringify(res.data));
  versionId = res.data.version.id;
  assert.equal(res.data.version.fileSize, 4096);
  ok('登记版本 0.1.0');
}

// 11. 重复版本号被拒
{
  const res = await call('POST', `/api/projects/${slug}/versions`, {
    version: '0.1.0',
    channel: 'beta',
    key: ticket.key,
    fileName: 'better-blocks.js',
  });
  assert.equal(res.status, 409);
  ok('重复版本号返回 409');
}

// 12. 非法版本号被拒
{
  const res = await call('POST', `/api/projects/${slug}/versions`, {
    version: 'v1',
    channel: 'release',
    key: ticket.key,
    fileName: 'better-blocks.js',
  });
  assert.equal(res.status, 400);
  ok('非语义化版本号被拒');
}

// 13. 项目详情包含版本与直链
{
  const res = await call('GET', `/api/projects/${slug}`, undefined, false);
  assert.equal(res.status, 200);
  assert.equal(res.data.versions.length, 1);
  assert.match(res.data.versions[0].fileUrl, /^https:\/\/cn-sy1\.rains3\.com\/demo-bucket\//);
  ok('项目详情返回版本与脚本直链');
}

// 14. 首页列表
{
  const res = await call('GET', '/api/projects?q=Blocks', undefined, false);
  assert.equal(res.status, 200);
  assert.equal(res.data.items.length, 1);
  assert.equal(res.data.items[0].latestVersion, '0.1.0');
  ok('列表搜索命中');
}

// 15. 下载计数
{
  const res = await call('GET', `/api/projects/${slug}/versions/${versionId}/download`, undefined, false);
  assert.equal(res.status, 302);
  assert.match(res.headers.get('location'), /better-blocks|\.js/);
  const detail = await call('GET', `/api/projects/${slug}`, undefined, false);
  assert.equal(detail.data.versions[0].downloads, 1);
  ok('下载跳转并累计次数');
}

// 16. 私密项目权限
let privateSlug = '';
{
  const res = await call('POST', '/api/projects', {
    name: 'Secret Kit',
    summary: '私密扩展',
    visibility: 'private',
  });
  privateSlug = res.data.project.slug;

  const anon = await call('GET', `/api/projects/${privateSlug}`, undefined, false);
  assert.equal(anon.status, 403);

  const mine = await call('GET', `/api/projects/${privateSlug}`);
  assert.equal(mine.status, 200);
  ok('私密项目仅管理组可见');
}

// 17. 私密项目下载走签名地址
{
  const version = await call('POST', `/api/projects/${privateSlug}/versions/upload-url`, {
    size: 2048,
    fileName: 'secret.js',
  });
  const created = await call('POST', `/api/projects/${privateSlug}/versions`, {
    version: '1.0.0',
    channel: 'beta',
    key: version.data.key,
    fileName: 'secret.js',
  });
  assert.equal(created.status, 201, JSON.stringify(created.data));
  const detail = await call('GET', `/api/projects/${privateSlug}`);
  assert.equal(detail.data.versions[0].fileUrl, null);

  const dl = await call('GET', `/api/projects/${privateSlug}/versions/${created.data.version.id}/download`);
  assert.equal(dl.status, 302);
  assert.match(dl.headers.get('location'), /X-Amz-Signature=/);
  ok('私密项目下载使用预签名地址');
}

// 18. 添加管理组成员
let bobToken = '';
{
  const reg = await call('POST', '/api/auth/register', {
    username: 'bob',
    email: 'bob@example.com',
    password: 'password123',
  }, false);
  bobToken = reg.data.token;

  const aliceToken = token;
  const added = await call('POST', `/api/projects/${slug}/members`, { username: 'bob', role: 'admin' });
  assert.equal(added.status, 201, JSON.stringify(added.data));

  token = bobToken;
  const asBob = await call('GET', `/api/projects/${slug}/manage-role-check`);
  assert.equal(asBob.status, 404); // 该路径不存在，仅确认 token 生效

  const detail = await call('GET', `/api/projects/${slug}`);
  assert.equal(detail.data.project.myRole, 'admin');
  token = aliceToken;
  ok('管理组添加管理员并生效');
}

// 19. 非成员无法发布版本
{
  token = bobToken;
  const forbiddenSlug = privateSlug;
  const res = await call('POST', `/api/projects/${forbiddenSlug}/versions/upload-url`, {
    size: 1024,
    fileName: 'hack.js',
  });
  assert.equal(res.status, 403);
  ok('非成员上传被拒 403');
}

// 20. 归档后从列表消失
{
  token = '';
  const before = await call('POST', '/api/auth/login', { account: 'alice', password: 'password123' }, false);
  token = before.data.token;
  const res = await call('PATCH', `/api/projects/${slug}`, { status: 'archived' });
  assert.equal(res.status, 200, JSON.stringify(res.data));
  const list = await call('GET', '/api/projects', undefined, false);
  assert.equal(list.data.items.some((p) => p.slug === slug), false);
  ok('归档后不再出现在列表');
}

// 21. 删除版本
{
  const res = await call('DELETE', `/api/projects/${slug}/versions/${versionId}`);
  assert.equal(res.status, 200);
  const detail = await call('GET', `/api/projects/${slug}`);
  assert.equal(detail.data.versions.length, 0);
  ok('删除版本并清理文件');
}

// 22. 编辑更新日志与渠道
{
  const up = await call('POST', `/api/projects/${slug}/versions/upload-url`, { size: 1024, fileName: 'v2.js' });
  const created = await call('POST', `/api/projects/${slug}/versions`, {
    version: '0.2.0',
    channel: 'beta',
    changelog: '测试版',
    key: up.data.key,
    fileName: 'v2.js',
  });
  const id = created.data.version.id;
  const patched = await call('PATCH', `/api/projects/${slug}/versions/${id}`, {
    channel: 'release',
    changelog: '转正',
  });
  assert.equal(patched.status, 200);
  assert.equal(patched.data.version.channel, 'release');
  assert.equal(patched.data.version.changelog, '转正');
  ok('修改版本渠道与更新日志');
}

// 23. 软删除项目
{
  const res = await call('DELETE', `/api/projects/${slug}`, { hard: false });
  assert.equal(res.status, 200);
  const anon = await call('GET', `/api/projects/${slug}`, undefined, false);
  assert.equal(anon.status, 403);
  ok('软删除后不再公开');
}

globalThis.fetch = realFetch;
console.log('\n全部 ' + steps.length + ' 项通过');
