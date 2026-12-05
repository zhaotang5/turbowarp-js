// 雨云对象存储（S3 协议）签名：预签名 URL 直传 / 直下，服务端不搬运文件流

import { hex, hmac, sha256Hex } from './util.js';

const ALGORITHM = 'AWS4-HMAC-SHA256';

function encodePath(key) {
  return key
    .split('/')
    .map((part) => encodeURIComponent(part).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`))
    .join('/');
}

function baseConfig(env) {
  const endpoint = (env.S3_ENDPOINT || '').replace(/\/+$/, '');
  const bucket = env.S3_BUCKET;
  if (!endpoint || !bucket) throw new Error('S3_ENDPOINT / S3_BUCKET 未配置');
  return {
    endpoint,
    bucket,
    region: env.S3_REGION || 'us-east-1',
    accessKey: env.S3_ACCESS_KEY,
    secretKey: env.S3_SECRET_KEY,
  };
}

async function signingKey(secretKey, dateStamp, region, service) {
  const kDate = await hmac(new TextEncoder().encode(`AWS4${secretKey}`), dateStamp);
  const kRegion = await hmac(kDate, region);
  const kService = await hmac(kRegion, service);
  return hmac(kService, 'aws4_request');
}

/**
 * 生成 SigV4 预签名 URL，仅签名 host 头，负载使用 UNSIGNED-PAYLOAD。
 * 适用于 path-style 访问：{endpoint}/{bucket}/{key}
 * region 可显式覆盖，用来适配不同集群（见 diagnostics.js）。
 */
export async function presign(env, { key, method = 'GET', expires = 900, region: regionOverride } = {}) {
  const { endpoint, bucket, region: configuredRegion, accessKey, secretKey } = baseConfig(env);
  const region = regionOverride || configuredRegion;
  const host = new URL(endpoint).host;
  const canonicalUri = `/${bucket}/${encodePath(key)}`;

  const nowDate = new Date();
  const amzDate = nowDate.toISOString().replace(/[:-]|\.\d{3}/g, '');
  const dateStamp = amzDate.slice(0, 8);
  const credentialScope = `${dateStamp}/${region}/s3/aws4_request`;

  const params = [
    ['X-Amz-Algorithm', ALGORITHM],
    ['X-Amz-Credential', `${accessKey}/${credentialScope}`],
    ['X-Amz-Date', amzDate],
    ['X-Amz-Expires', String(Math.min(Math.max(expires, 1), 604800))],
    ['X-Amz-SignedHeaders', 'host'],
  ];
  params.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  const canonicalQuery = params
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
    .join('&');

  const canonicalRequest = [
    method,
    canonicalUri,
    canonicalQuery,
    `host:${host}\n`,
    'host',
    'UNSIGNED-PAYLOAD',
  ].join('\n');

  const stringToSign = [
    ALGORITHM,
    amzDate,
    credentialScope,
    await sha256Hex(canonicalRequest),
  ].join('\n');

  const kSigning = await signingKey(secretKey, dateStamp, region, 's3');
  const signature = hex(await hmac(kSigning, stringToSign));

  return `${endpoint}${canonicalUri}?${canonicalQuery}&X-Amz-Signature=${signature}`;
}

export function publicUrl(env, key) {
  const base = (env.PUBLIC_BASE_URL || '').replace(/\/+$/, '');
  if (base) return `${base}/${encodePath(key)}`;
  const { endpoint, bucket } = baseConfig(env);
  return `${endpoint}/${bucket}/${encodePath(key)}`;
}

export async function headObject(env, key) {
  const url = await presign(env, { key, method: 'HEAD', expires: 300 });
  const res = await fetch(url, { method: 'HEAD' });
  if (!res.ok) return { exists: false, size: 0 };
  return {
    exists: true,
    size: Number(res.headers.get('content-length') || 0),
    contentType: res.headers.get('content-type') || '',
  };
}

export async function deleteObject(env, key) {
  const url = await presign(env, { key, method: 'DELETE', expires: 300 });
  const res = await fetch(url, { method: 'DELETE' });
  return res.ok || res.status === 404;
}

export async function downloadUrl(env, key, expires = 600) {
  return presign(env, { key, method: 'GET', expires });
}
