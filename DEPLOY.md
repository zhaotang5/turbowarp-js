# 部署清单

按顺序做完这 9 步，站点就能跑。全程大约 20 分钟。

需要先准备好的三样东西：

1. 雨云对象存储实例（要能拿到 Access Key / Secret Key）
2. Cloudflare 账号（Workers、D1 都有免费额度）
3. 本仓库 `turbowarp-js`（前端页面要用 Pages）

---

## 第 1 步：雨云对象存储

在雨云控制台 → 我的产品 → 对象存储：

1. 记下**访问地址**，形如 `https://cn-sy1.rains3.com`，这就是 `S3_ENDPOINT`。
2. 新建存储桶，名字记下来，这就是 `S3_BUCKET`。
3. 进入桶 → 访问凭证信息，记下 **Access Key** 和 **Secret Key**。
4. 打开**公共访问**（公开项目的脚本需要能被 TurboWarp 直接拉取）。
5. 配置 **CORS**，允许 Pages 域名上传和读取：

```json
[
  {
    "AllowedOrigins": ["https://zhaotang5.github.io", "http://localhost:8080"],
    "AllowedMethods": ["GET", "PUT", "HEAD"],
    "AllowedHeaders": ["*"],
    "ExposeHeaders": ["ETag"],
    "MaxAgeSeconds": 3600
  }
]
```

如果控制台没有 CORS 入口，用 AWS CLI 写进去：

```bash
aws s3api put-bucket-cors \
  --bucket 你的桶名 \
  --cors-configuration file://cors.json \
  --endpoint-url https://cn-sy1.rains3.com
```

---

## 第 2 步：开启 GitHub Pages

1. 仓库 Settings → Pages → Source 选 `Deploy from a branch`，分支 `main`，目录 `/ (root)`。
2. 等一两分钟，地址是 `https://zhaotang5.github.io/turbowarp-js/`。

---

## 第 3 步：创建 D1 数据库

**方式 A（本地 CLI）**

```bash
cd worker
npm install
npx wrangler login
npx wrangler d1 create tw-ext-store
```

**方式 B（网页）**

Cloudflare 控制台 → Storage & Databases → D1 → Create database，名字填 `tw-ext-store`。

两种方式都会给出一串 `database_id`，复制下来。

---

## 第 4 步：填 `worker/wrangler.toml`

`SITE_URL` 和 `ALLOWED_ORIGINS` 已经填好了你的 Pages 地址，只需要改这几行：

```toml
database_id = "第 3 步拿到的 id"
S3_ENDPOINT = "https://cn-sy1.rains3.com"
S3_BUCKET = "你的桶名"
GITHUB_CLIENT_ID = "第 7 步拿到的 Client ID，可以先留空"
```

---

## 第 5 步：部署 Worker

**方式 A：本地 CLI（推荐，一次就完）**

```bash
cd worker
npm run db:init                       # 建表
npx wrangler secret put AUTH_SECRET   # 输入一串 32 位以上随机字符
npx wrangler secret put S3_ACCESS_KEY
npx wrangler secret put S3_SECRET_KEY
npx wrangler deploy
```

最后一条命令会打印 Worker 地址，形如：

```
https://tw-ext-store.你的子域.workers.dev
```

**方式 B：不装 Node，用 GitHub Actions**

1. 仓库里已经有 `.github/workflows/deploy-worker.yml`，不用改。
2. Cloudflare 控制台 → My Profile → API Tokens → Create Token → 用 `Edit Cloudflare Workers` 模板，再补一条 **D1 Edit** 权限，创建后复制 token。
3. GitHub 仓库 Settings → Secrets and variables → Actions，添加两个 secret：
   - `CLOUDFLARE_API_TOKEN`：刚复制的 token
   - `CLOUDFLARE_ACCOUNT_ID`：控制台右下角或 Workers 概览页的 Account ID
4. 推送一次 `worker/` 的改动（或手动跑 workflow），Actions 会自动建表并部署。
5. 部署完到控制台 Workers → `tw-ext-store` → Settings → Variables and Secrets，手动加这四条 secret：

```
AUTH_SECRET        随机 32 位以上字符串
S3_ACCESS_KEY      雨云的 Access Key
S3_SECRET_KEY      雨云的 Secret Key
GITHUB_CLIENT_SECRET   第 7 步拿到
```

> 网页上设置的 secret 不会被后续 `wrangler deploy` 覆盖，放心重复部署。

---

## 第 6 步：让前端连上 Worker

打开 `assets/config.js`，把 `apiBase` 改成第 5 步的 Worker 地址：

```js
window.TW_STORE_CONFIG = {
  apiBase: 'https://tw-ext-store.你的子域.workers.dev',
  ...
};
```

提交后 GitHub Pages 会自动重新发布。

---

## 第 7 步：GitHub 登录

GitHub → Settings → Developer settings → OAuth Apps → New OAuth App：

- Application name：随便填
- Homepage URL：`https://zhaotang5.github.io/turbowarp-js`
- **Authorization callback URL**：`https://tw-ext-store.你的子域.workers.dev/api/auth/github/callback`

创建后拿到 Client ID 和 Client Secret：

- Client ID 填进 `wrangler.toml` 的 `GITHUB_CLIENT_ID`，重新部署
- Client Secret 用 `wrangler secret put GITHUB_CLIENT_SECRET`（方式 B 在控制台加）

---

## 第 8 步：核对两处域名

跨域白名单漏一个，页面就会一片「请求失败」：

1. `wrangler.toml` 的 `ALLOWED_ORIGINS` 必须包含完整的 Pages 来源（带 `https://`，不带末尾斜杠）
2. 雨云桶 CORS 的 `AllowedOrigins` 也要包含同一个来源

改完 `wrangler.toml` 要重新 `wrangler deploy`（方式 B 推一下代码即可）。

---

## 第 9 步：自检

按顺序点一遍，任何一步报错看下面的表：

1. 打开 `https://你的子域.workers.dev/api/health`，应返回 `{"ok":true,...}`
2. 打开 Pages 站点，注册一个账号
3. 新建项目 → 可见性选公开
4. 管理页上传一个几 KB 的 `.js`，版本号填 `0.1.0`，渠道正式版
5. 项目页右侧复制脚本链接，浏览器直接打开应能下载或显示 JS
6. TurboWarp 编辑器 → 左下角添加扩展 → 从 URL 加载 → 粘贴该链接

## 常见报错

| 现象 | 原因 | 处理 |
|---|---|---|
| 页面全部「请求失败」 | 跨域被拦 | 核对第 8 步两处域名，注意协议和斜杠 |
| 上传卡住并提示 CORS | 桶 CORS 没配 PUT | 补 `AllowedMethods` 里的 `PUT`、`AllowedHeaders: ["*"]` |
| 上传 403 / SignatureDoesNotMatch | region 或 endpoint 不对 | 把 `S3_REGION` 从 `us-east-1` 改成 `cn-sy1` 再试 |
| 接口 500 且日志提示 secret 为空 | 密钥没配 | 补齐 `AUTH_SECRET` 与两个 S3 密钥 |
| GitHub 登录跳回后提示状态校验失败 | 回调域名与 OAuth App 不一致 | 回调必须完全等于 `https://<worker 域名>/api/auth/github/callback` |
| 改了 `AUTH_SECRET` 后所有人都掉登录 | 令牌签名变了 | 正常现象，重新登录即可 |
| TurboWarp 加载扩展失败 | 链接不是可直接访问的 JS 地址 | 用项目页给的直链，不要用 GitHub raw 链接 |

## 可选：绑自定义域名

- Worker 加自定义域名：控制台 Workers → Settings → Domains & Routes → Add custom domain，然后把 `apiBase`、`ALLOWED_ORIGINS`、OAuth 回调一起改成新域名。
- 存储桶绑自定义域名：雨云桶 → 域名管理 → 按提示加 CNAME，再把 `PUBLIC_BASE_URL` 填成该域名并重新部署，脚本直链就变成你自己的域名。
