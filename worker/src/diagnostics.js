// 部署自检：雨云的 region 取值不同集群不一样，这里逐个试签一次，让服务端自己说出哪个能用

import { json } from './util.js';
import { requireUser } from './auth.js';
import { presign } from './s3.js';

const PROBE_KEY = '__probe__/region-check.txt';

function candidateRegions(env) {
  const list = new Set();
  const push = (value) => {
    const region = String(value || '').trim();
    if (region) list.add(region);
  };
  push(env.S3_REGION);
  push('us-east-1');
  push('rainyun');
  const host = (() => {
    try {
      return new URL(env.S3_ENDPOINT || '').host;
    } catch {
      return '';
    }
  })();
  if (host) push(host.split('.')[0]); // 例如 cn-nb2
  return [...list];
}

function parseCode(text) {
  const match = String(text || '').match(/<Code>([^<]+)<\/Code>/);
  return match ? match[1] : '';
}

async function probeRead(env, region) {
  const url = await presign(env, { key: PROBE_KEY, method: 'GET', expires: 60, region });
  const res = await fetch(url);
  const body = await res.text().catch(() => '');
  const code = parseCode(body);
  // 签名对了但对象不存在，说明这个 region 是被接受的
  const ok = res.status < 400 || code === 'NoSuchKey' || res.status === 404;
  return { region, status: res.status, code: code || null, ok };
}

async function probeWrite(env, region) {
  const putUrl = await presign(env, { key: PROBE_KEY, method: 'PUT', expires: 60, region });
  const put = await fetch(putUrl, { method: 'PUT', body: 'tw-ext-store probe' });
  const result = { put: put.status };
  if (!put.ok) {
    result.error = parseCode(await put.text().catch(() => '')) || null;
    return result;
  }
  const delUrl = await presign(env, { key: PROBE_KEY, method: 'DELETE', expires: 60, region });
  const del = await fetch(delUrl, { method: 'DELETE' });
  result.deleted = del.ok || del.status === 404;
  return result;
}

export async function probeStorage(req, env) {
  await requireUser(req, env);

  const results = [];
  for (const region of candidateRegions(env)) {
    try {
      results.push(await probeRead(env, region));
    } catch (err) {
      results.push({ region, ok: false, error: String((err && err.message) || err) });
    }
  }

  const winner = results.find((r) => r.ok) || null;
  let write = null;
  if (winner) {
    try {
      write = await probeWrite(env, winner.region);
    } catch (err) {
      write = { error: String((err && err.message) || err) };
    }
  }

  return json({
    endpoint: env.S3_ENDPOINT || null,
    bucket: env.S3_BUCKET || null,
    publicBaseUrl: env.PUBLIC_BASE_URL || null,
    configuredRegion: env.S3_REGION || null,
    suggestedRegion: winner ? winner.region : null,
    read: results,
    write,
    hint: winner
      ? write && write.put === 200
        ? '读写都通，把 S3_REGION 改成 suggestedRegion 即可'
        : '签名通了但写入失败，检查 AccessKey 是否有写权限'
      : '所有候选 region 都被拒，多半是 AccessKey / SecretKey 不对，或桶名与端点不匹配',
  });
}
