# 部署清单

做完这 8 步站点就能跑，全程大约 15 分钟。

需要先准备的：雨云对象存储实例（能拿到 Access Key / Secret Key）、Cloudflare 账号、本仓库 `turbowarp-js`。

> **不需要配存储桶跨域（CORS）**。雨云控制台没有这个入口，上传已经改成浏览器 → Worker → 桶的转发模式，只在桶里配了 CORS 也无意义。

---

## 第 1 步：雨云对象存储

在雨云控制台 → 云产品 → 对象存储：

1. 记下**API 端点**（形如 `https://cn-nb2.rains3.com`），这是 `S3_ENDPOINT`。注意不是「访问地址」。
2. 记下桶名，这是 `S3_BUCKET`。
3. 进入桶 → 信息与监控 → 访问凭证信息，点「查看」拿 **Access Key** 和 **Secret Key**。
4. 确认**开启公共访问**已打开（公开项目的脚本要能直接 HTTPS 访问）。

桶级别密钥不能用于 SFTP / WebDAV，但走 S3 协议没问题，不用去实例页找别的密钥。

---

## 第 2 步：开启 GitHub Pages

仓库 Settings → Pages → Source 选 `Deploy from a branch`，分支 `main`，目录 `/ (root)`。

一两分钟后地址是 `https://zhaotang5.github.io/turbowarp-js/`。

---

## 第 3 步：创建 D1 数据库

已经建好的库直接用：

- 名字：`turbowarp-js`
- ID：`58074c7f-a7b6-4874-9bef-6c8b0784a715`

已经写在 `worker/wrangler.toml` 里，不用改。如果要换库：控制台 → Storage & Databases → D1 → Create database，再把新的 `database_id` 和名字换进 toml 与 `package.json` 的两条 `db:init` 脚本。

---

## 第 4 步：填 `worker/wrangler.toml`

除了密钥，其他都已经填好。需要确认的三行：

```toml
database_id = "58074c7f-a7b6-4874-9bef-6c8b0784a715"
S3_ENDPOINT = "https://cn-nb2.rains3.com"
S3_BUCKET = "turbowarp-js"
```

---

## 第 5 步：部署 Worker

```bash
cd worker
npm install
npx wrangler login
npm run db:init                       # 建表，输出 Executed X queries 即成功
npx wrangler secret put AUTH_SECRET   # 一串 32 位以上随机字符
npx wrangler secret put S3_ACCESS_KEY
npx wrangler secret put S3_SECRET_KEY
npx wrangler deploy
```

最后一条会打印 Worker 地址，形如 `https://tw-ext-store.你的子域.workers.dev`。

不想装 Node 的话仓库里有 `.github/workflows/deploy-worker.yml`，把 `CLOUDFLARE_API_TOKEN`（需 Workers + D1 Edit 权限）和 `CLOUDFLARE_ACCOUNT_ID` 填进仓库 Actions secrets，推代码就会自动建表并部署。

---

## 第 6 步：让前端连上 Worker

改 `assets/config.js` 的 `apiBase` 为第 5 步的地址：

```js
window.TW_STORE_CONFIG = {
  apiBase: 'https://tw-ext-store.你的子域.workers.dev',
};
```

提交后 Pages 自动重新发布。

---

## 第 7 步：GitHub 登录

GitHub → Settings → Developer settings → OAuth Apps → New OAuth App：

- Homepage URL：`https://zhaotang5.github.io/turbowarp-js`
- Authorization callback URL：`https://tw-ext-store.你的子域.workers.dev/api/auth/github/callback`

Client ID 填进 `wrangler.toml` 的 `GITHUB_CLIENT_ID` 重新 deploy；Client Secret 用 `wrangler secret put GITHUB_CLIENT_SECRET`。

---

## 第 8 步：自检

1. `https://<worker 域名>/api/health` 返回 `{"ok":true}`。
2. 登录后打开 `https://<worker 域名>/api/diagnostics/s3`：
   - `suggestedRegion` 是 `cn-nb2` 就对了；不是就把它填进 `wrangler.toml` 的 `S3_REGION` 重新 deploy。
   - `write.put` 应为 200，表示读写都通。
3. Pages 站点注册账号 → 新建公开项目 → 上传一个几 KB 的 `.js`，版本号 `0.1.0`。
4. 项目页复制脚本链接，浏览器直接打开应能看到 JS 内容。
5. TurboWarp 编辑器 → 左下角添加扩展 → 从 URL 加载 → 粘贴该链接。

## 常见报错

| 现象 | 原因 | 处理 |
|---|---|---|
| 页面全部「请求失败」 | `apiBase` 还是占位符或跨域被拦 | 改 `assets/config.js`；确认 `ALLOWED_ORIGINS` 含 `https://zhaotang5.github.io` |
| 自检返回 SignatureDoesNotMatch | region 不对 | 看 `/api/diagnostics/s3` 的 `suggestedRegion`，改 `S3_REGION` |
| 自检提示 AccessKey 不对 | 密钥填错或用了实例级密钥 | 重新查看桶的 Access Key / Secret Key，重新 put secret |
| 上传返回 502 对象存储写入失败 | 桶名、端点或密钥不匹配 | 核对第 4 步三行，看返回体里的 `Code` |
| 上传返回 413 | 超过 35MB | 拆小或改 `MAX_UPLOAD_BYTES` |
| GitHub 登录后提示状态校验失败 | 回调地址不一致 | 必须等于 `https://<worker 域名>/api/auth/github/callback` |
| 改了 `AUTH_SECRET` 后所有人掉登录 | 令牌签名变了 | 正常，重新登录 |
| TurboWarp 加载扩展失败 | 链接不是可直接访问的 JS | 用项目页给的直链，不要用 GitHub raw |

## 可选：绑自定义域名

- Worker 加自定义域名：Workers → Settings → Domains & Routes → Add custom domain，然后把 `apiBase`、`ALLOWED_ORIGINS`、OAuth 回调一起改。
- 存储桶绑自定义域名：雨云桶 → 域名管理 → 加 CNAME，再把 `PUBLIC_BASE_URL` 填成该域名并重新部署。
