/* TW Extension Store 前端 V0.1.0
 * 纯静态脚本，hash 路由，接口地址见 assets/config.js
 */
(function () {
  'use strict';

  var CFG = window.TW_STORE_CONFIG || {};
  var API = String(CFG.apiBase || '').replace(/\/+$/, '');
  var MAX_BYTES = CFG.maxFileSize || 35 * 1024 * 1024;
  var TOKEN_KEY = 'tw_store_token';
  var state = { user: null, githubLinked: false, hasPassword: false };

  var CHANNELS = {
    release: { label: '正式版', cls: 'release' },
    beta: { label: '测试版', cls: 'beta' },
    alpha: { label: '预发布版', cls: 'alpha' },
  };
  var VISIBILITY = {
    public: { label: '公开', desc: '出现在首页列表，任何人可访问' },
    unlisted: { label: '仅链接', desc: '不出现在列表，知道链接即可访问' },
    private: { label: '私密', desc: '仅管理组成员可访问' },
  };
  var ROLE_LABEL = { owner: '所有者', admin: '管理员', member: '成员' };

  // ---------- 基础工具 ----------
  function $(sel, root) { return (root || document).querySelector(sel); }
  function $$(sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); }
  function esc(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function fmtDate(ts) {
    if (!ts) return '';
    var d = new Date(ts);
    var pad = function (n) { return n < 10 ? '0' + n : '' + n; };
    return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
  }
  function fmtSize(bytes) {
    if (!bytes) return '0 B';
    if (bytes < 1024) return bytes + ' B';
    if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB';
    return (bytes / 1024 / 1024).toFixed(2) + ' MB';
  }
  function channelBadge(ch) {
    var meta = CHANNELS[ch] || CHANNELS.release;
    return '<span class="badge ' + meta.cls + '">' + meta.label + '</span>';
  }
  function visBadge(v) {
    var meta = VISIBILITY[v] || VISIBILITY.public;
    return '<span class="badge ghost">' + meta.label + '</span>';
  }

  var toastTimer = null;
  function toast(message, isError) {
    var el = $('#toast');
    el.textContent = message;
    el.className = 'toast' + (isError ? ' err' : '');
    el.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { el.hidden = true; }, 3200);
  }

  function getToken() { return localStorage.getItem(TOKEN_KEY) || ''; }

  async function api(path, options) {
    var opts = options || {};
    var headers = {};
    var token = getToken();
    if (token) headers.Authorization = 'Bearer ' + token;
    if (opts.body !== undefined) headers['Content-Type'] = 'application/json';
    var res = await fetch(API + path, {
      method: opts.method || 'GET',
      headers: headers,
      body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
    });
    if (res.status === 204) return null;
    var data = await res.json().catch(function () { return {}; });
    if (!res.ok) {
      if (res.status === 401 && state.user) {
        state.user = null;
        localStorage.removeItem(TOKEN_KEY);
        renderNav();
      }
      throw new Error(data.error || '请求失败 (' + res.status + ')');
    }
    return data;
  }

  // ---------- 顶栏 ----------
  function renderNav() {
    var nav = $('#nav');
    if (state.user) {
      nav.innerHTML =
        '<a href="#/me">我的项目</a>' +
        '<a href="#/new">发布扩展</a>' +
        '<span class="badge accent">' + esc(state.user.username) + '</span>' +
        '<button type="button" id="btn-logout">退出</button>';
      $('#btn-logout').addEventListener('click', function () {
        localStorage.removeItem(TOKEN_KEY);
        state.user = null;
        renderNav();
        toast('已退出登录');
        go('#/');
      });
    } else {
      nav.innerHTML = '<a href="#/login">登录</a><a class="btn primary sm" href="#/register">注册</a>';
    }
  }

  function go(hash) {
    if (location.hash === hash) router();
    else location.hash = hash;
  }

  // ---------- 路由 ----------
  function parseHash() {
    var raw = location.hash.replace(/^#/, '') || '/';
    var parts = raw.split('?');
    return {
      segs: parts[0].split('/').filter(Boolean),
      query: new URLSearchParams(parts[1] || ''),
    };
  }

  async function router() {
    var app = $('#app');
    var parsed = parseHash();
    var segs = parsed.segs;
    window.scrollTo(0, 0);
    app.innerHTML = '<div class="loading">加载中...</div>';
    try {
      if (!segs.length) return renderHome(app);
      if (segs[0] === 'login') return renderLogin(app);
      if (segs[0] === 'register') return renderRegister(app);
      if (segs[0] === 'auth') return handleAuthCallback(app, parsed.query);
      if (segs[0] === 'new') return renderNewProject(app);
      if (segs[0] === 'me') return renderDashboard(app);
      if (segs[0] === 'p' && segs[1] && segs[2] === 'manage') return renderManage(app, segs[1]);
      if (segs[0] === 'p' && segs[1]) return renderProject(app, segs[1]);
      app.innerHTML = '<div class="empty">页面不存在</div>';
    } catch (err) {
      app.innerHTML = '<div class="notice err">' + esc(err.message) + '</div>';
    }
  }

  // ---------- 首页 ----------
  async function renderHome(app) {
    var q = parseHash().query.get('q') || '';
    $('#search-input').value = q;
    var data = await api('/api/projects?pageSize=24' + (q ? '&q=' + encodeURIComponent(q) : ''));

    var cards = data.items.map(function (p) {
      return (
        '<article class="card">' +
        '<h3><a href="#/p/' + esc(p.slug) + '">' + esc(p.name) + '</a></h3>' +
        '<p class="summary">' + esc(p.summary || '暂无简介') + '</p>' +
        '<div class="meta">' +
        '<span>' + esc(p.owner.username) + '</span>' +
        (p.latestVersion ? '<span>最新 ' + esc(p.latestVersion) + '</span>' : '<span>暂无版本</span>') +
        '<span>' + (p.versionCount || 0) + ' 个版本</span>' +
        '</div>' +
        '</article>'
      );
    }).join('');

    app.innerHTML =
      '<section class="hero">' +
      '<div>' +
      '<h1>TurboWarp 扩展仓库</h1>' +
      '<p>发布、版本管理、更新日志与渠道分发。扩展文件托管在雨云对象存储，页面托管在 GitHub Pages。</p>' +
      '</div>' +
      '<div class="actions">' +
      '<a class="btn primary" href="#/new">发布扩展</a>' +
      '<a class="btn" href="' + esc(CFG.turbowarpEditor || 'https://turbowarp.org/editor') + '" target="_blank" rel="noreferrer">打开 TurboWarp</a>' +
      '</div>' +
      '</section>' +
      '<div class="section-head"><h2>浏览扩展<span class="count">共 ' + data.total + ' 个</span></h2></div>' +
      (data.items.length
        ? '<div class="grid">' + cards + '</div>'
        : '<div class="empty">还没有公开的扩展，来发布第一个吧</div>');
  }

  // ---------- 登录 / 注册 ----------
  function renderLogin(app) {
    app.innerHTML =
      '<div class="panel" style="max-width:420px;margin:40px auto">' +
      '<h2>登录</h2>' +
      '<form id="form-login">' +
      '<label class="field"><span>邮箱或用户名</span><input type="text" name="account" required autocomplete="username"></label>' +
      '<label class="field"><span>密码</span><input type="password" name="password" required autocomplete="current-password"></label>' +
      '<button class="btn primary" type="submit" style="width:100%">登录</button>' +
      '</form>' +
      '<div style="text-align:center;color:var(--muted);margin:14px 0 10px">或</div>' +
      '<a class="btn" href="' + esc(API + '/api/auth/github/start') + '" style="width:100%">使用 GitHub 登录</a>' +
      '<p class="hint" style="margin-top:16px">还没有账号？<a href="#/register">注册一个</a></p>' +
      '</div>';

    $('#form-login').addEventListener('submit', async function (event) {
      event.preventDefault();
      var form = event.target;
      var btn = form.querySelector('button');
      btn.disabled = true;
      try {
        var res = await api('/api/auth/login', {
          method: 'POST',
          body: { account: form.account.value.trim(), password: form.password.value },
        });
        afterLogin(res);
      } catch (err) {
        toast(err.message, true);
      } finally {
        btn.disabled = false;
      }
    });

    function afterLogin(res) {
      localStorage.setItem(TOKEN_KEY, res.token);
      state.user = res.user;
      renderNav();
      toast('登录成功');
      go('#/me');
    }
  }

  function renderRegister(app) {
    app.innerHTML =
      '<div class="panel" style="max-width:440px;margin:40px auto">' +
      '<h2>注册</h2>' +
      '<form id="form-register">' +
      '<label class="field"><span>用户名</span><input type="text" name="username" required minlength="3" maxlength="32" placeholder="3-32 位，字母数字下划线短横线"></label>' +
      '<label class="field"><span>邮箱</span><input type="email" name="email" required></label>' +
      '<label class="field"><span>密码</span><input type="password" name="password" required minlength="8" placeholder="至少 8 位"></label>' +
      '<button class="btn primary" type="submit" style="width:100%">创建账号</button>' +
      '</form>' +
      '<div style="text-align:center;color:var(--muted);margin:14px 0 10px">或</div>' +
      '<a class="btn" href="' + esc(API + '/api/auth/github/start') + '" style="width:100%">使用 GitHub 注册并登录</a>' +
      '<p class="hint" style="margin-top:16px">已有账号？<a href="#/login">直接登录</a></p>' +
      '</div>';

    $('#form-register').addEventListener('submit', async function (event) {
      event.preventDefault();
      var form = event.target;
      var btn = form.querySelector('button');
      btn.disabled = true;
      try {
        var res = await api('/api/auth/register', {
          method: 'POST',
          body: {
            username: form.username.value.trim(),
            email: form.email.value.trim(),
            password: form.password.value,
          },
        });
        localStorage.setItem(TOKEN_KEY, res.token);
        state.user = res.user;
        renderNav();
        toast('注册成功');
        go('#/me');
      } catch (err) {
        toast(err.message, true);
      } finally {
        btn.disabled = false;
      }
    });
  }

  async function handleAuthCallback(app, query) {
    var token = query.get('token');
    var error = query.get('error');
    if (error) {
      app.innerHTML = '<div class="panel" style="max-width:440px;margin:40px auto">' +
        '<div class="notice err">' + esc(error) + '</div>' +
        '<a class="btn" href="#/login">返回登录</a></div>';
      return;
    }
    if (!token) {
      app.innerHTML = '<div class="panel" style="max-width:440px;margin:40px auto">' +
        '<div class="notice err">登录信息缺失</div><a class="btn" href="#/login">返回登录</a></div>';
      return;
    }
    localStorage.setItem(TOKEN_KEY, token);
    try {
      var data = await api('/api/auth/me');
      state.user = data.user;
      state.githubLinked = data.githubLinked;
      state.hasPassword = data.hasPassword;
      renderNav();
      toast('GitHub 登录成功');
      go('#/me');
    } catch (err) {
      localStorage.removeItem(TOKEN_KEY);
      app.innerHTML = '<div class="notice err">' + esc(err.message) + '</div>';
    }
  }

  // ---------- 我的项目 ----------
  async function renderDashboard(app) {
    if (!state.user) {
      go('#/login');
      return;
    }
    var data = await api('/api/me/projects');
    var rows = data.items.map(function (p) {
      var status = p.status === 'archived' ? '<span class="badge ghost">已归档</span>' : '';
      return (
        '<tr>' +
        '<td><a href="#/p/' + esc(p.slug) + '">' + esc(p.name) + '</a> ' + status + '</td>' +
        '<td>' + visBadge(p.visibility) + '</td>' +
        '<td>' + ROLE_LABEL[p.myRole] + '</td>' +
        '<td>' + (p.versionCount || 0) + '</td>' +
        '<td>' + esc(p.latestVersion || '-') + '</td>' +
        '<td><a class="btn sm" href="#/p/' + esc(p.slug) + '/manage">管理</a></td>' +
        '</tr>'
      );
    }).join('');

    app.innerHTML =
      '<div class="section-head"><h2>我的项目<span class="count">' + data.items.length + ' 个</span></h2>' +
      '<a class="btn primary sm" href="#/new">新建项目</a></div>' +
      (data.items.length
        ? '<div class="panel"><table class="list"><thead><tr><th>项目</th><th>可见性</th><th>我的角色</th><th>版本</th><th>最新</th><th></th></tr></thead><tbody>' + rows + '</tbody></table></div>'
        : '<div class="empty">还没有项目，点击右上角新建</div>') +
      '<div class="panel"><h2>账号</h2>' +
      '<p style="margin:0;color:var(--muted);font-size:13.5px">用户名：' + esc(state.user.username) +
      '　邮箱：' + esc(state.user.email || '未绑定') +
      '　GitHub：' + (state.githubLinked ? '已绑定' : '未绑定') + '</p></div>';
  }

  // ---------- 新建项目 ----------
  function renderNewProject(app) {
    if (!state.user) {
      go('#/login');
      return;
    }
    app.innerHTML =
      '<div class="panel" style="max-width:640px;margin:20px auto">' +
      '<h2>新建扩展项目</h2>' +
      '<form id="form-new">' +
      '<label class="field"><span>名称</span><input type="text" name="name" required maxlength="60" placeholder="例如：Better Blocks"></label>' +
      '<label class="field"><span>标识（slug）</span><input type="text" name="slug" maxlength="40" placeholder="留空自动生成，用于链接"></label>' +
      '<label class="field"><span>一句话简介</span><input type="text" name="summary" maxlength="200" placeholder="最多 200 字"></label>' +
      '<label class="field"><span>详细介绍</span><textarea name="description" placeholder="支持换行，介绍扩展的功能与用法"></textarea></label>' +
      '<label class="field"><span>初始可见性</span><select name="visibility">' +
      '<option value="public">公开 - 出现在首页列表</option>' +
      '<option value="unlisted">仅链接 - 不进列表，知道链接可访问</option>' +
      '<option value="private">私密 - 仅管理组可访问</option>' +
      '</select></label>' +
      '<button class="btn primary" type="submit">创建项目</button>' +
      '</form></div>';

    $('#form-new').addEventListener('submit', async function (event) {
      event.preventDefault();
      var form = event.target;
      var btn = form.querySelector('button');
      btn.disabled = true;
      try {
        var res = await api('/api/projects', {
          method: 'POST',
          body: {
            name: form.name.value.trim(),
            slug: form.slug.value.trim(),
            summary: form.summary.value.trim(),
            description: form.description.value.trim(),
            visibility: form.visibility.value,
          },
        });
        toast('项目已创建');
        go('#/p/' + res.project.slug + '/manage');
      } catch (err) {
        toast(err.message, true);
      } finally {
        btn.disabled = false;
      }
    });
  }

  // ---------- 项目详情 ----------
  function installUrl(project, version) {
    if (!version) return '';
    if (version.fileUrl) return version.fileUrl;
    return API + '/api/projects/' + encodeURIComponent(project.slug) + '/versions/' + encodeURIComponent(version.id) + '/download';
  }

  async function renderProject(app, slug) {
    var data = await api('/api/projects/' + encodeURIComponent(slug));
    var p = data.project;
    var versions = data.versions;
    var latestRelease = versions.filter(function (v) { return v.channel === 'release'; })[0] || versions[0];

    var versionHtml = versions.map(function (v) {
      return (
        '<div class="version">' +
        '<div class="version-head">' +
        '<strong>' + esc(v.version) + '</strong>' + channelBadge(v.channel) +
        '<span class="when">' + fmtDate(v.createdAt) + ' · ' + fmtSize(v.fileSize) + ' · ' + (v.downloads || 0) + ' 次下载</span>' +
        '</div>' +
        (v.changelog ? '<pre class="changelog">' + esc(v.changelog) + '</pre>' : '') +
        '<div class="actions">' +
        '<a class="btn sm" href="' + esc(installUrl(p, v)) + '" target="_blank" rel="noreferrer">下载</a>' +
        '<button class="btn sm ghost" data-js-url="' + esc(installUrl(p, v)) + '">复制脚本链接</button>' +
        '<button class="btn sm ghost" data-tw-url="' + esc(CFG.turbowarpEditor + '?extension=' + encodeURIComponent(installUrl(p, v))) + '">在 TurboWarp 打开</button>' +
        '</div></div>'
      );
    }).join('');

    var canManage = p.myRole === 'owner' || p.myRole === 'admin';
    var archived = p.status === 'archived';

    app.innerHTML =
      (archived ? '<div class="notice warn">该项目已归档，不再更新，历史版本仍可下载。</div>' : '') +
      (p.visibility === 'unlisted' ? '<div class="notice info">该项目为「仅链接」访问，请勿公开分享到列表页以外的地方。</div>' : '') +
      '<div class="detail-head">' +
      '<div class="detail-icon">' + (p.iconUrl ? '<img src="' + esc(p.iconUrl) + '" alt="">' : esc(p.name.slice(0, 1).toUpperCase())) + '</div>' +
      '<div class="detail-title" style="flex:1">' +
      '<h1>' + esc(p.name) + '</h1>' +
      '<div class="sub">' +
      '<span>作者 ' + esc(p.owner.username) + '</span>' +
      visBadge(p.visibility) +
      '<span>' + versions.length + ' 个版本</span>' +
      '<span>' + (p.downloads || 0) + ' 次下载</span>' +
      '<span>更新于 ' + fmtDate(p.updatedAt) + '</span>' +
      '</div></div>' +
      (canManage ? '<a class="btn" href="#/p/' + esc(p.slug) + '/manage">管理</a>' : '') +
      '</div>' +
      '<div class="detail-body">' +
      '<div>' +
      (p.summary ? '<p style="color:#aeb7c7;font-size:15px;margin-top:0">' + esc(p.summary) + '</p>' : '') +
      '<div class="prose">' + esc(p.description || '作者还没有填写详细介绍。') + '</div>' +
      '<div class="section-head"><h2>版本历史<span class="count">' + versions.length + ' 个</span></h2></div>' +
      (versions.length ? versionHtml : '<div class="empty">还没有发布任何版本</div>') +
      '</div>' +
      '<aside class="side"><div class="panel">' +
      '<h2>使用方式</h2>' +
      (latestRelease
        ? '<p class="hint" style="margin-top:0">在 TurboWarp 编辑器里点左下角「添加扩展」→「从 URL 加载」，粘贴下面的链接：</p>' +
          '<input type="text" readonly value="' + esc(installUrl(p, latestRelease)) + '" id="latest-url" style="font-size:12px">' +
          '<div class="actions" style="margin-top:10px">' +
          '<button class="btn sm primary" id="copy-latest">复制链接</button>' +
          '<a class="btn sm" href="' + esc(CFG.turbowarpEditor + '?extension=' + encodeURIComponent(installUrl(p, latestRelease))) + '" target="_blank" rel="noreferrer">直接打开</a>' +
          '</div>'
        : '<p class="hint" style="margin:0">暂无可用版本。</p>') +
      '<hr style="border:0;border-top:1px solid var(--border);margin:16px 0">' +
      '<p class="hint" style="margin:0">最新正式版：' + esc((latestRelease && latestRelease.channel === 'release' ? latestRelease.version : '暂无')) + '</p>' +
      '</div></aside>' +
      '</div>';

    bindCopy(app);
    var copyLatest = $('#copy-latest');
    if (copyLatest) {
      copyLatest.addEventListener('click', function () {
        copyText($('#latest-url').value);
      });
    }
  }

  function bindCopy(root) {
    $$('[data-js-url]', root).forEach(function (btn) {
      btn.addEventListener('click', function () { copyText(btn.getAttribute('data-js-url')); });
    });
    $$('[data-tw-url]', root).forEach(function (btn) {
      btn.addEventListener('click', function () { window.open(btn.getAttribute('data-tw-url'), '_blank', 'noreferrer'); });
    });
  }

  function copyText(value) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(value).then(function () { toast('已复制'); }, function () { toast('复制失败，请手动选择', true); });
    } else {
      var input = document.createElement('textarea');
      input.value = value;
      document.body.appendChild(input);
      input.select();
      document.execCommand('copy');
      input.remove();
      toast('已复制');
    }
  }

  // ---------- 项目管理 ----------
  async function renderManage(app, slug) {
    if (!state.user) {
      go('#/login');
      return;
    }
    var data = await api('/api/projects/' + encodeURIComponent(slug));
    var p = data.project;
    if (p.myRole !== 'owner' && p.myRole !== 'admin') {
      app.innerHTML = '<div class="notice err">你没有该项目的管理权限。</div>';
      return;
    }
    var isOwner = p.myRole === 'owner';

    var versionRows = data.versions.map(function (v) {
      return (
        '<div class="version" data-version="' + esc(v.id) + '">' +
        '<div class="version-head"><strong>' + esc(v.version) + '</strong>' + channelBadge(v.channel) +
        '<span class="when">' + fmtDate(v.createdAt) + ' · ' + fmtSize(v.fileSize) + '</span></div>' +
        '<div class="actions" style="margin-top:10px">' +
        '<button class="btn sm ghost" data-edit="' + esc(v.id) + '">编辑日志 / 渠道</button>' +
        '<button class="btn sm danger" data-del-version="' + esc(v.id) + '">删除版本</button>' +
        '</div>' +
        '<div class="edit-box" id="edit-' + esc(v.id) + '" hidden style="margin-top:12px">' +
        '<label class="field"><span>渠道</span><select class="edit-channel">' +
        Object.keys(CHANNELS).map(function (key) {
          return '<option value="' + key + '"' + (v.channel === key ? ' selected' : '') + '>' + CHANNELS[key].label + '</option>';
        }).join('') +
        '</select></label>' +
        '<label class="field"><span>更新日志</span><textarea class="edit-changelog">' + esc(v.changelog || '') + '</textarea></label>' +
        '<button class="btn sm primary" data-save-version="' + esc(v.id) + '">保存</button>' +
        '</div></div>'
      );
    }).join('');

    var memberRows = data.members.map(function (m) {
      var roleSelect = isOwner && m.role !== 'owner'
        ? '<select class="member-role" data-user="' + esc(m.id) + '" style="width:auto">' +
          ['admin', 'member'].map(function (r) {
            return '<option value="' + r + '"' + (m.role === r ? ' selected' : '') + '>' + ROLE_LABEL[r] + '</option>';
          }).join('') + '</select>'
        : '<span class="badge ghost">' + ROLE_LABEL[m.role] + '</span>';
      var remove = m.role !== 'owner'
        ? '<button class="btn sm danger" data-remove-member="' + esc(m.id) + '">移除</button>'
        : '';
      return '<tr><td>' + esc(m.username) + '</td><td>' + roleSelect + '</td><td>' + remove + '</td></tr>';
    }).join('');

    app.innerHTML =
      '<div class="section-head"><h2>管理 · ' + esc(p.name) + '</h2>' +
      '<a class="btn sm" href="#/p/' + esc(p.slug) + '">查看项目页</a></div>' +

      '<div class="panel"><h2>基本信息</h2>' +
      '<form id="form-basic">' +
      '<label class="field"><span>名称</span><input type="text" name="name" value="' + esc(p.name) + '" maxlength="60"></label>' +
      '<label class="field"><span>一句话简介</span><input type="text" name="summary" value="' + esc(p.summary) + '" maxlength="200"></label>' +
      '<label class="field"><span>详细介绍</span><textarea name="description">' + esc(p.description) + '</textarea></label>' +
      '<label class="field"><span>图标地址（可选）</span><input type="url" name="iconUrl" value="' + esc(p.iconUrl) + '" placeholder="https://..."></label>' +
      '<label class="field"><span>可见性</span><select name="visibility">' +
      Object.keys(VISIBILITY).map(function (key) {
        return '<option value="' + key + '"' + (p.visibility === key ? ' selected' : '') + '>' +
          VISIBILITY[key].label + ' - ' + VISIBILITY[key].desc + '</option>';
      }).join('') +
      '</select></label>' +
      '<button class="btn primary" type="submit">保存修改</button>' +
      '</form></div>' +

      '<div class="panel"><h2>发布新版本</h2>' +
      '<form id="form-version">' +
      '<div class="row">' +
      '<label class="field"><span>版本号</span><input type="text" name="version" required placeholder="0.1.0 或 0.2.0-beta.1"></label>' +
      '<label class="field"><span>发布渠道</span><select name="channel">' +
      '<option value="release">正式版</option><option value="beta">测试版</option><option value="alpha">预发布版</option>' +
      '</select></label>' +
      '</div>' +
      '<label class="field"><span>扩展文件（.js，最大 ' + (MAX_BYTES / 1024 / 1024).toFixed(0) + ' MB）</span><input type="file" name="file" accept=".js,text/javascript" required></label>' +
      '<label class="field"><span>更新日志</span><textarea name="changelog" placeholder="本次改了什么，支持换行"></textarea></label>' +
      '<button class="btn primary" type="submit">上传并发布</button>' +
      '<div class="progress" id="upload-progress" hidden><i></i></div>' +
      '<p class="hint" id="upload-hint"></p>' +
      '</form></div>' +

      '<div class="panel"><h2>版本列表</h2>' + (data.versions.length ? versionRows : '<div class="empty">还没有版本</div>') + '</div>' +

      '<div class="panel"><h2>管理组</h2>' +
      '<table class="list"><thead><tr><th>成员</th><th>角色</th><th></th></tr></thead><tbody>' + memberRows + '</tbody></table>' +
      '<form id="form-member" class="row" style="margin-top:14px">' +
      '<label class="field" style="margin:0"><span>用户名</span><input type="text" name="username" placeholder="对方注册时的用户名"></label>' +
      '<label class="field" style="margin:0"><span>角色</span><select name="role"><option value="member">成员</option>' +
      (isOwner ? '<option value="admin">管理员</option>' : '') + '</select></label>' +
      '<div style="display:flex;align-items:flex-end"><button class="btn" type="submit">添加成员</button></div>' +
      '</form></div>' +

      '<div class="panel"><h2>危险操作</h2>' +
      '<div class="actions">' +
      '<button class="btn" id="btn-archive">' + (p.status === 'archived' ? '取消归档' : '归档项目') + '</button>' +
      (isOwner ? '<button class="btn danger" id="btn-delete">删除项目</button>' : '') +
      '</div>' +
      '<p class="hint">归档后项目不再出现在首页，历史版本仍可下载。删除为软删除，记录保留但不再公开。</p>' +
      '</div>';

    // 基本信息
    $('#form-basic').addEventListener('submit', async function (event) {
      event.preventDefault();
      var form = event.target;
      var btn = form.querySelector('button');
      btn.disabled = true;
      try {
        await api('/api/projects/' + encodeURIComponent(slug), {
          method: 'PATCH',
          body: {
            name: form.name.value.trim(),
            summary: form.summary.value.trim(),
            description: form.description.value,
            iconUrl: form.iconUrl.value.trim(),
            visibility: form.visibility.value,
          },
        });
        toast('已保存');
        router();
      } catch (err) {
        toast(err.message, true);
      } finally {
        btn.disabled = false;
      }
    });

    // 发布版本
    $('#form-version').addEventListener('submit', async function (event) {
      event.preventDefault();
      var form = event.target;
      var btn = form.querySelector('button');
      var file = form.file.files[0];
      if (!file) return toast('请选择扩展文件', true);
      if (!/\.js$/i.test(file.name)) return toast('只支持 .js 文件', true);
      if (file.size > MAX_BYTES) return toast('文件超过 ' + (MAX_BYTES / 1024 / 1024).toFixed(0) + ' MB', true);

      btn.disabled = true;
      var bar = $('#upload-progress');
      var barInner = bar.querySelector('i');
      var hint = $('#upload-hint');
      bar.hidden = false;
      barInner.style.width = '0%';
      hint.textContent = '正在获取上传地址...';
      try {
        var ticket = await api('/api/projects/' + encodeURIComponent(slug) + '/versions/upload-url', {
          method: 'POST',
          body: { size: file.size, fileName: file.name },
        });
        hint.textContent = '正在上传...';
        await uploadWithProgress(ticket.uploadUrl, file, function (percent) {
          barInner.style.width = percent + '%';
          hint.textContent = '正在上传 ' + percent + '%';
        });
        hint.textContent = '正在登记版本...';
        await api('/api/projects/' + encodeURIComponent(slug) + '/versions', {
          method: 'POST',
          body: {
            version: form.version.value.trim(),
            channel: form.channel.value,
            changelog: form.changelog.value,
            key: ticket.key,
            fileName: file.name,
          },
        });
        toast('版本已发布');
        router();
      } catch (err) {
        toast(err.message, true);
        hint.textContent = '';
        bar.hidden = true;
      } finally {
        btn.disabled = false;
      }
    });

    // 版本编辑 / 删除
    $$('[data-edit]', app).forEach(function (btn) {
      btn.addEventListener('click', function () {
        var box = $('#edit-' + btn.getAttribute('data-edit'));
        box.hidden = !box.hidden;
      });
    });
    $$('[data-save-version]', app).forEach(function (btn) {
      btn.addEventListener('click', async function () {
        var id = btn.getAttribute('data-save-version');
        var box = $('#edit-' + id);
        btn.disabled = true;
        try {
          await api('/api/projects/' + encodeURIComponent(slug) + '/versions/' + id, {
            method: 'PATCH',
            body: {
              channel: box.querySelector('.edit-channel').value,
              changelog: box.querySelector('.edit-changelog').value,
            },
          });
          toast('已更新');
          router();
        } catch (err) {
          toast(err.message, true);
        } finally {
          btn.disabled = false;
        }
      });
    });
    $$('[data-del-version]', app).forEach(function (btn) {
      btn.addEventListener('click', async function () {
        if (!confirm('删除后该版本的脚本文件也会被清理，确定删除？')) return;
        try {
          await api('/api/projects/' + encodeURIComponent(slug) + '/versions/' + btn.getAttribute('data-del-version'), { method: 'DELETE' });
          toast('版本已删除');
          router();
        } catch (err) {
          toast(err.message, true);
        }
      });
    });

    // 成员
    $('#form-member').addEventListener('submit', async function (event) {
      event.preventDefault();
      var form = event.target;
      try {
        await api('/api/projects/' + encodeURIComponent(slug) + '/members', {
          method: 'POST',
          body: { username: form.username.value.trim(), role: form.role.value },
        });
        toast('已添加成员');
        router();
      } catch (err) {
        toast(err.message, true);
      }
    });
    $$('.member-role', app).forEach(function (select) {
      select.addEventListener('change', async function () {
        try {
          await api('/api/projects/' + encodeURIComponent(slug) + '/members/' + select.getAttribute('data-user'), {
            method: 'PATCH',
            body: { role: select.value },
          });
          toast('角色已更新');
        } catch (err) {
          toast(err.message, true);
        }
      });
    });
    $$('[data-remove-member]', app).forEach(function (btn) {
      btn.addEventListener('click', async function () {
        if (!confirm('确定移除该成员？')) return;
        try {
          await api('/api/projects/' + encodeURIComponent(slug) + '/members/' + btn.getAttribute('data-remove-member'), { method: 'DELETE' });
          toast('已移除');
          router();
        } catch (err) {
          toast(err.message, true);
        }
      });
    });

    // 归档 / 删除
    $('#btn-archive').addEventListener('click', async function () {
      var next = p.status === 'archived' ? 'active' : 'archived';
      if (!confirm(next === 'archived' ? '归档后项目不再公开显示，确定？' : '取消归档？')) return;
      try {
        await api('/api/projects/' + encodeURIComponent(slug), { method: 'PATCH', body: { status: next } });
        toast('状态已更新');
        router();
      } catch (err) {
        toast(err.message, true);
      }
    });
    var delBtn = $('#btn-delete');
    if (delBtn) {
      delBtn.addEventListener('click', async function () {
        if (!confirm('确定删除该项目？删除后不可恢复（软删除）。')) return;
        try {
          await api('/api/projects/' + encodeURIComponent(slug), { method: 'DELETE', body: { hard: false } });
          toast('项目已删除');
          go('#/me');
        } catch (err) {
          toast(err.message, true);
        }
      });
    }
  }

  function uploadWithProgress(url, file, onProgress) {
    return new Promise(function (resolve, reject) {
      var xhr = new XMLHttpRequest();
      xhr.open('PUT', url, true);
      xhr.setRequestHeader('Content-Type', 'text/javascript; charset=utf-8');
      xhr.upload.onprogress = function (event) {
        if (event.lengthComputable) {
          onProgress(Math.round((event.loaded / event.total) * 100));
        }
      };
      xhr.onload = function () {
        if (xhr.status >= 200 && xhr.status < 300) {
          onProgress(100);
          resolve();
        } else {
          reject(new Error('上传失败 (' + xhr.status + ')，请检查存储桶跨域配置'));
        }
      };
      xhr.onerror = function () { reject(new Error('上传网络错误，请检查存储桶 CORS')); };
      xhr.send(file);
    });
  }

  // ---------- 启动 ----------
  async function bootstrap() {
    $('#brand-text').textContent = CFG.siteName || 'Extension Store';
    $('#ver').textContent = 'V' + (CFG.version || '0.1.0');
    var input = $('#search-input');
    $('#search-form').addEventListener('submit', function (event) {
      event.preventDefault();
      var q = input.value.trim();
      location.hash = q ? '#/?q=' + encodeURIComponent(q) : '#/';
    });

    if (getToken()) {
      try {
        var data = await api('/api/auth/me');
        state.user = data.user;
        state.githubLinked = data.githubLinked;
        state.hasPassword = data.hasPassword;
      } catch (err) {
        localStorage.removeItem(TOKEN_KEY);
      }
    }
    renderNav();
    router();
  }

  window.addEventListener('hashchange', router);
  document.addEventListener('DOMContentLoaded', bootstrap);
})();
