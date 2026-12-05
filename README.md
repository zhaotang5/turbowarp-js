# TW Extension Store

TurboWarp 扩展脚本托管站，V0.1.0。

前端是 GitHub Pages 上的静态页，后端是 Cloudflare Workers + D1，扩展 `.js` 存在雨云对象存储。上传由 Worker 转发写入桶，浏览器不直接碰存储。

## 架构

```
GitHub Pages        静态前端（本仓库根目录）
      │ fetch + Bearer token
Cloudflare Workers  鉴权、权限、版本登记、上传转发
      ├── D1 (SQLite) 用户 / 项目 / 成员 / 版本
      └── 雨云 ROS     扩展 .js 文件本体（S3 协议）
```

上传为什么不过桶：雨云控制台没有桶的跨域（CORS）入口，浏览器直传会被拦。现在浏览器只跟 Worker 同域通信，Worker 再把请求流式转发给桶，所以不需要任何 CORS 配置。预签名直传地址仍以 `directUrl` 返回，将来桶支持 CORS 了可以一行切回去。

## 目录结构

```
index.html              前端首页（hash 路由）
assets/
  config.js             部署前唯一要改的地方：apiBase
  app.js                前端逻辑（路由、页面、上传）
  style.css
worker/
  wrangler.toml         Worker 配置（D1 库、雨云桶、站点地址）
  schema.sql            D1 表结构
  package.json
  test/smoke.mjs        本地冒烟测试（23 项）
  src/
    index.js            路由分发 + CORS
    accounts.js         邮箱注册 / 登录 / 改密
    auth.js             PBKDF2 密码散列 + HMAC 令牌
    github.js           GitHub OAuth
    projects.js         项目、可见性、管理组
    versions.js         版本、渠道、更新日志、上传转发、下载
    s3.js               SigV4 预签名（直传 / 直下 / 删除）
    diagnostics.js      /api/diagnostics/s3 部署自检
    util.js
```

## 已实现功能（对应需求编号）

| # | 需求 | 实现方式 |
|---|---|---|
| 1 | 注册 + 上传 js（≤35 MB） | 邮箱密码 + GitHub OAuth；额度在签发与登记两处双重校验 |
| 2 | 设置简介 | 项目 `summary`（列表用）+ `description`（详情页） |
| 3 | 发布版本 | 「签发上传地址 → 上传 → 登记版本」三步 |
| 4 | 下载以前的版本 | 每个版本独立对象 key，版本列表可逐个下载 |
| 5 | 更新日志 | 版本 `changelog`，发布后可再编辑 |
| 6 | 正式版 / 测试版 / 预发布版 | `release` / `beta` / `alpha`，可随时切换 |
| 7 | 归档、删除 | 项目 `archived` / `deleted`（软删），版本可单删并清理对象 |
| 8 | 管理组 | `owner` / `admin` / `member` 三级，按用户名添加 |
| 9 | 公开 / 私密 / 仅链接 | `public` / `private` / `unlisted` |

## 部署

完整清单见 [DEPLOY.md](DEPLOY.md)。概要：建 D1 → 填 `wrangler.toml` → `npm run db:init` → 配四个 secret（`AUTH_SECRET`、`S3_ACCESS_KEY`、`S3_SECRET_KEY`、`GITHUB_CLIENT_SECRET`）→ `wrangler deploy` → 开 Pages → 把 Worker 地址填进 `assets/config.js` 的 `apiBase`。

部署完访问 `/api/diagnostics/s3` 可以自检 region 与读写（雨云不同集群的 region 取值不一样）。

## 本地开发

```bash
cd worker && npm install && npm run dev
node --experimental-sqlite test/smoke.mjs    # 23 项冒烟测试
python3 -m http.server 8080                   # 前端，config.js 指向 127.0.0.1:8787
```

## API 一览

```
POST   /api/auth/register            邮箱注册
POST   /api/auth/login              登录（账号或邮箱）
GET    /api/auth/me                 当前用户
POST   /api/auth/password           修改密码
GET    /api/auth/github/start       GitHub 授权入口
GET    /api/auth/github/callback    GitHub 回调
GET    /api/diagnostics/s3          存储 region 与读写自检（需登录）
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
POST   /api/projects/:slug/versions/upload-url   签发上传地址（uploadUrl 指向 Worker 转发）
PUT    /api/projects/:slug/versions/upload       Worker 转发写入桶（签名在 query 里）
POST   /api/projects/:slug/versions              登记版本
PATCH  /api/projects/:slug/versions/:id          改日志 / 渠道
DELETE /api/projects/:slug/versions/:id          删除版本
GET    /api/projects/:slug/versions/:id/download 下载（计次）
```

## 在 TurboWarp 里使用

项目详情页会给出脚本直链，形如 `https://turbowarp-js.cn-nb2.rains3.com/extensions/<项目ID>/<随机目录>/xxx.js`。

TurboWarp 编辑器 → 左下角「添加扩展」→「从 URL 加载」→ 粘贴该链接。不能用 `raw.githubusercontent.com` 这类链接，必须是可以直接返回 JS 的静态地址。

## 安全与限制

- 密码用 PBKDF2-SHA256（12 万次迭代）散列，令牌是 HMAC-SHA256 签名的无状态 token，默认 30 天。
- 上传前校验大小与扩展名，登记版本时再 HEAD 一次对象，超限直接删除对象。
- 上传转发用的是绑定 key + 15 分钟有效期的 HMAC 签名，不依赖 Authorization 头，签名只能由有管理权限的人拿到。
- 私密项目的文件不返回直链，下载统一走 10 分钟有效的预签名地址。
- 35 MB 单文件限制；Worker 入参请求体上限 100 MB，35 MB 转发没压力。
- 免费额度参考：Workers 每天 10 万请求、D1 每天 500 万行读，个人站足够。
