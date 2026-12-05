# TW Extension Store

TurboWarp 扩展脚本托管站，V0.1.0。

前端托管在 GitHub Pages（纯静态），后端是 Cloudflare Workers + D1，扩展 `.js` 文件存放在雨云对象存储，通过预签名 URL 由浏览器直传，不经过 Worker 中转。

## 架构

```
GitHub Pages            静态前端（本仓库根目录）
      │ fetch + Bearer token
Cloudflare Workers      鉴权、权限、版本登记、签发直传 URL
      ├── D1 (SQLite)   用户 / 项目 / 成员 / 版本
      └── 雨云 ROS      扩展 .js 文件本体（S3 协议）
```

## 目录结构

```
.
├── index.html              前端首页（hash 路由）
├── assets/
│   ├── config.js           部署前唯一需要改的地方：apiBase
│   ├── app.js              前端逻辑（路由、页面、上传）
│   └── style.css
└── worker/
    ├── wrangler.toml       Worker 配置
    ├── schema.sql          D1 表结构
    ├── package.json
    ├��─ test/smoke.mjs      本地冒烟测试（22 项）
    └── src/
        ├── index.js        路由分发 + CORS
        ├── accounts.js     邮箱注册 / 登录 / 改密
        ├── auth.js         PBKDF2 密码散列 + HMAC 令牌
        ├── github.js       GitHub OAuth
        ├── projects.js     项目、可见性、管理组
        ├── versions.js     版本、渠道、更新日志、下载
        ├── s3.js           SigV4 预签名（直传 / 直下 / 删除）
        └── util.js
```

## 已实现功能（对应需求编号）

| # | 需求 | 实现方式 |
|---|---|---|
| 1 | 注册 + 上传 js（≤35 MB） | 邮箱密码 + GitHub OAuth；额度在 Worker 与提交阶段双重校验 |
| 2 | 设置简介 | 项目 `summary`（列表用）+ `description`（详情页） |
| 3 | 发布版本 | 「签发上传地址 → 直传 → 登记版本」三步 |
| 4 | 下载以前的版本 | 每个版本独立对象 key，版本列表可逐个下载 |
| 5 | 更新日志 | 版本 `changelog`，发布后可再编辑 |
| 6 | 正式版 / 测试版 / 预发布版 | `release` / `beta` / `alpha`，可随时切换 |
| 7 | 归档、删除 | 项目 `archived` / `deleted`（软删），版本可单删并清理对象 |
| 8 | 管理组 | `owner` / `admin` / `member` 三级，按用户名添加 |
| 9 | 公开 / 私密 / 仅链接 | `public` / `private` / `unlisted` |

## 部署

完整的分步清单见 [DEPLOY.md](DEPLOY.md)，下面是概要。

## 部署步骤

### 1. 雨云对象存储

1. 新建存储桶，记录访问地址（如 `https://cn-sy1.rains3.com`）、Access Key、Secret Key。
2. 开启公共访问（公开项目的脚本要能直接 HTTPS 访问）。
3. 配置 CORS：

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

### 2. Cloudflare D1 + Worker

```bash
cd worker
npm install
npx wrangler login
npx wrangler d1 create tw-ext-store
# 把输出的 database_id 填进 wrangler.toml
npm run db:init

npx wrangler secret put AUTH_SECRET        # 随便一串 32 位以上随机字符
npx wrangler secret put S3_ACCESS_KEY
npx wrangler secret put S3_SECRET_KEY
npx wrangler secret put GITHUB_CLIENT_SECRET

npx wrangler deploy
```

`wrangler.toml` 里需要改的变量：`database_id`、`S3_ENDPOINT`、`S3_BUCKET`、`GITHUB_CLIENT_ID`。

### 3. GitHub OAuth App

GitHub → Settings → Developer settings → OAuth Apps → New OAuth App：

- Homepage URL：https://zhaotang5.github.io/turbowarp-js
- Authorization callback URL：`https://<worker 域名>/api/auth/github/callback`

把 Client ID 填进 `wrangler.toml`，Client Secret 用 `wrangler secret put GITHUB_CLIENT_SECRET`。

### 4. GitHub Pages

1. 仓库 Settings → Pages → Source 选 `Deploy from a branch`，分支 `main`，目录 `/ (root)`。
2. 修改 `assets/config.js` 的 `apiBase` 为 Worker 地址，提交。
3. 把 Pages 域名加到 `ALLOWED_ORIGINS` 与雨云 CORS 里，重新 `wrangler deploy`。

## 本地开发

```bash
# 后端（需要在 wrangler.toml 里配好本地 D1）
cd worker && npm run dev
# 冒烟测试
node --experimental-sqlite test/smoke.mjs
# 前端：任意静态服务器，config.js 的 apiBase 指向 127.0.0.1:8787
python3 -m http.server 8080
```

## API 一览

```
POST   /api/auth/register            邮箱注册
POST   /api/auth/login              登录（账号或邮箱）
GET    /api/auth/me                 当前用户
POST   /api/auth/password           修改密码
GET    /api/auth/github/start       GitHub 授权入口
GET    /api/auth/github/callback    GitHub 回调
GET    /api/projects                公开项目列表（支持 q / page）
POST   /api/projects                新建项目
GET    /api/me/projects             我参与的项目
GET    /api/projects/:slug          项目详情（含版本、成员）
PATCH  /api/projects/:slug          改信息 / 可见性 / 归档
DELETE /api/projects/:slug          删除（软删或 hard）
GET    /api/projects/:slug/members  管理组
POST   /api/projects/:slug/members  添加成员
PATCH  /api/projects/:slug/members/:userId
DELETE /api/projects/:slug/members/:userId
POST   /api/projects/:slug/versions/upload-url   签发直传 URL
POST   /api/projects/:slug/versions              登记版本
PATCH  /api/projects/:slug/versions/:id          改日志 / 渠道
DELETE /api/projects/:slug/versions/:id          删除版本
GET    /api/projects/:slug/versions/:id/download 下载（计次）
```

## 在 TurboWarp 里使用

项目详情页右侧会给出脚本直链，形如：

```
https://cn-sy1.rains3.com/你的桶/extensions/<项目ID>/<随机目录>/xxx.js
```

TurboWarp 编辑器 → 左下角「添加扩展」→「从 URL 加载」→ 粘贴该链接。注意不能用 `raw.githubusercontent.com` 这类链接，必须是可以直接返回 JS 的静态地址。

## 安全与限制

- 密码用 PBKDF2-SHA256（12 万次迭代）散列，令牌为 HMAC-SHA256 签名的无状态 token，默认 30 天。
- 上传前先校验大小与扩展名，登记版本时再 HEAD 一次对象，超限直接删除。
- 私密项目的文件不返回直链，下载统一走 10 分钟有效的预签名地址。
- 35 MB 是单次 PUT 上限，S3 单次 PUT 最大 5 GB，如需更大可改分片上传。
- 免费额度参考：Workers 每天 10 万请求、D1 每天 500 万行读，个人站足够。
