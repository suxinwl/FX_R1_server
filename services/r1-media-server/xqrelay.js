'use strict';
/**
 * xqrelay.js —— 小柒音乐（XiaoQi_Music / suxin-music）云端中继客户端
 *
 * 特性：
 * 1. 双路主备容灾：优先走主节点（云端同机回环如 http://host.docker.internal:8604/plugins/suxin-music
 *    或 https://xq.fz86.cn/plugins/suxin-music），断连/超时/502-504 自动故障转移到备节点
 *    （如 https://xq.suxinwl.com/plugins/suxin-music），冷却窗口后自动探活 /healthz 回切。
 * 2. 完整兼容小柒音乐三种鉴权模式：open / passcode（X-Music-Passcode） / member（X-Music-Token，
 *    支持配置账号密码并在 401 时自动调用 /api/v1/auth/login 续签）。
 * 3. 精确适配小柒音乐源码约束：
 *    - /api/v1/search 单页 pageSize 强制钳制在 1..50（小柒音乐 kuwo/client.go:159 超过 50 会回退为 20）；
 *    - /api/v1/playback/resolve 支持透传 maxBitrateKbps（128/192/320）保护云端带宽，
 *      并优先使用服务端签发的 /media/stream proxyUrl（自带 Referer/Cookie/汽水 MP4 解密/缓存）；
 *    - /api/v1/lyrics 自动将 timeMs（毫秒）换算为 R1 客户端期望的秒级浮点。
 */
const fs = require('fs');
const path = require('path');

const FILES_DIR = process.env.FILES_DIR || path.join(__dirname, 'files');
const CFG_FILE = process.env.XQ_CONFIG_FILE || path.join(FILES_DIR, 'my_xq.json');
const LEGACY_LX_FILE = path.join(FILES_DIR, 'my_lx');

const REQ_TIMEOUT = parseInt(process.env.XQ_TIMEOUT_MS || '12000', 10) || 12000;
const SEARCH_TIMEOUT = parseInt(process.env.XQ_SEARCH_TIMEOUT_MS || '8000', 10) || 8000;
const HEALTH_TIMEOUT = parseInt(process.env.XQ_HEALTH_TIMEOUT_MS || '5000', 10) || 5000;
const FAILOVER_COOLDOWN_MS = parseInt(process.env.XQ_FAILOVER_COOLDOWN_MS || '30000', 10) || 30000;
const UA = 'R1XiaoZhi-MediaServer/3.0 (XiaoQi-Adapter)';

const PLATFORMS = ['wy', 'tx', 'kg', 'kw', 'mg', 'qs'];
const PLATFORM_NAMES = {
  wy: '网易云',
  tx: 'QQ音乐',
  kg: '酷狗',
  kw: '酷我',
  mg: '咪咕',
  qs: '汽水',
};

const state = {
  primaryDownUntil: 0,
  lastActiveNode: '',      // 'primary' | 'standby'
  lastActiveBase: '',
  lastSwitchReason: '',
  lastSwitchAt: 0,
  probingPrimary: false,
  memberTokens: new Map(), // base -> token
};

function normalizeBase(raw) {
  const s = String(raw || '').trim().replace(/\/+$/, '');
  return /^https?:\/\//i.test(s) ? s : '';
}

function normalizeAuthMode(raw) {
  const v = String(raw || '').trim().toLowerCase();
  if (v === 'passcode' || v === 'member' || v === 'open') return v;
  return 'open';
}

function readDiskConfig() {
  try {
    if (!fs.existsSync(CFG_FILE)) return null;
    const j = JSON.parse(fs.readFileSync(CFG_FILE, 'utf8'));
    if (j && typeof j === 'object') return j;
  } catch { /* ignore broken file */ }
  return null;
}

/** 兼容旧版 files/my_lx（仅当新版配置与环境变量均为空时回退参考） */
function readLegacyBase() {
  try {
    if (!fs.existsSync(LEGACY_LX_FILE)) return '';
    const line = fs.readFileSync(LEGACY_LX_FILE, 'utf8').split(/\r?\n/)[0];
    return normalizeBase(line);
  } catch {
    return '';
  }
}

/**
 * 读取有效的小柒音乐上游配置：
 *   files/my_xq.json（后台页面保存）优先，缺省字段回退环境变量。
 *   若磁盘显式保存了 disabled:true，则视作管理员手动停用。
 */
function getConfig() {
  const disk = readDiskConfig();
  const envPrimary = normalizeBase(process.env.XQ_PRIMARY_BASE || process.env.XQ_BASE || '');
  const envStandby = normalizeBase(process.env.XQ_STANDBY_BASE || '');
  const envMode = normalizeAuthMode(
    process.env.XQ_AUTH_MODE ||
    (process.env.XQ_TOKEN || (process.env.XQ_USERNAME && process.env.XQ_PASSWORD) ? 'member' :
      (process.env.XQ_PASSCODE ? 'passcode' : 'open'))
  );

  if (disk) {
    if (disk.disabled) {
      return {
        disabled: true,
        primaryBase: '',
        standbyBase: '',
        authMode: 'open',
        passcode: '',
        token: '',
        username: '',
        password: '',
      };
    }
    const primaryBase = normalizeBase(disk.primaryBase != null ? disk.primaryBase : envPrimary);
    const standbyBase = normalizeBase(disk.standbyBase != null ? disk.standbyBase : envStandby);
    const authMode = normalizeAuthMode(disk.authMode != null ? disk.authMode : envMode);
    return {
      disabled: false,
      primaryBase,
      standbyBase,
      authMode,
      passcode: String(disk.passcode != null ? disk.passcode : (process.env.XQ_PASSCODE || '')).trim(),
      token: String(disk.token != null ? disk.token : (process.env.XQ_TOKEN || '')).trim(),
      username: String(disk.username != null ? disk.username : (process.env.XQ_USERNAME || '')).trim(),
      password: String(disk.password != null ? disk.password : (process.env.XQ_PASSWORD || '')).trim(),
    };
  }

  return {
    disabled: false,
    primaryBase: envPrimary || readLegacyBase(),
    standbyBase: envStandby,
    authMode: envMode,
    passcode: String(process.env.XQ_PASSCODE || '').trim(),
    token: String(process.env.XQ_TOKEN || '').trim(),
    username: String(process.env.XQ_USERNAME || '').trim(),
    password: String(process.env.XQ_PASSWORD || '').trim(),
  };
}

/** 持久化保存小柒音乐配置（密码/口令/Token 留空时默认保留旧值，传 clearSecret:true 可清空） */
function saveConfig(patch) {
  const cur = getConfig();
  const p = patch || {};
  const primaryBase = normalizeBase(p.primaryBase !== undefined ? p.primaryBase : cur.primaryBase);
  const standbyBase = normalizeBase(p.standbyBase !== undefined ? p.standbyBase : cur.standbyBase);
  const disabled = !primaryBase && !standbyBase;
  const next = {
    disabled,
    primaryBase,
    standbyBase,
    authMode: normalizeAuthMode(p.authMode !== undefined ? p.authMode : cur.authMode),
    passcode: p.clearSecrets ? '' : (p.passcode !== undefined && String(p.passcode).trim() !== ''
      ? String(p.passcode).trim() : cur.passcode),
    token: p.clearSecrets ? '' : (p.token !== undefined && String(p.token).trim() !== ''
      ? String(p.token).trim() : cur.token),
    username: p.username !== undefined ? String(p.username).trim() : cur.username,
    password: p.clearSecrets ? '' : (p.password !== undefined && String(p.password).trim() !== ''
      ? String(p.password).trim() : cur.password),
  };
  fs.mkdirSync(path.dirname(CFG_FILE), { recursive: true });
  fs.writeFileSync(CFG_FILE, JSON.stringify(next, null, 2) + '\n', 'utf8');
  resetFailover();
  state.memberTokens.clear();
  return next;
}

function publicConfig() {
  const c = getConfig();
  return {
    primaryBase: c.primaryBase,
    standbyBase: c.standbyBase,
    has: !!(c.primaryBase || c.standbyBase),
    authMode: c.authMode,
    hasPasscode: !!c.passcode,
    hasToken: !!c.token,
    username: c.username,
    hasPassword: !!c.password,
    activeNode: state.lastActiveNode || (c.primaryBase ? 'primary' : (c.standbyBase ? 'standby' : '')),
    activeBase: state.lastActiveBase || c.primaryBase || c.standbyBase || '',
    primaryCoolingDown: state.primaryDownUntil > Date.now(),
    lastSwitchReason: state.lastSwitchReason,
    lastSwitchAt: state.lastSwitchAt,
  };
}

function base() {
  const c = getConfig();
  return c.primaryBase || c.standbyBase || null;
}

function resetFailover() {
  state.primaryDownUntil = 0;
  state.lastSwitchReason = '';
  state.lastSwitchAt = 0;
}

/** 构造本次请求的节点候选列表（含智能主备切换逻辑） */
function nodeCandidates(cfg, forcePrimary) {
  const list = [];
  if (cfg.primaryBase) list.push({ role: 'primary', base: cfg.primaryBase });
  if (cfg.standbyBase && cfg.standbyBase !== cfg.primaryBase) {
    list.push({ role: 'standby', base: cfg.standbyBase });
  }
  if (list.length <= 1 || forcePrimary) return list;

  const now = Date.now();
  if (state.primaryDownUntil > now) {
    // 冷却期内优先用备节点；备节点也挂时才退回再试主节点
    return [list[1], list[0]];
  }
  // 冷却刚结束时仍由主节点起手（若恢复则自然回切）
  return list;
}

function markPrimaryDown(reason) {
  state.primaryDownUntil = Date.now() + FAILOVER_COOLDOWN_MS;
  state.lastSwitchReason = String(reason || 'primary unavailable').slice(0, 120);
  state.lastSwitchAt = Date.now();
}

function markNodeUsed(node) {
  state.lastActiveNode = node.role;
  state.lastActiveBase = node.base;
  if (node.role === 'primary') {
    state.primaryDownUntil = 0;
  } else if (state.primaryDownUntil > 0 && Date.now() >= state.primaryDownUntil) {
    schedulePrimaryProbe();
  }
}

function schedulePrimaryProbe() {
  if (state.probingPrimary) return;
  const cfg = getConfig();
  if (!cfg.primaryBase) return;
  state.probingPrimary = true;
  probeHealth(cfg.primaryBase)
    .then(r => {
      if (r && r.ok) {
        state.primaryDownUntil = 0;
        state.lastSwitchReason = '';
      } else {
        state.primaryDownUntil = Date.now() + FAILOVER_COOLDOWN_MS;
      }
    })
    .catch(() => { state.primaryDownUntil = Date.now() + FAILOVER_COOLDOWN_MS; })
    .finally(() => { state.probingPrimary = false; });
}

function buildAuthHeaders(cfg, nodeBase, extra) {
  const h = Object.assign({ 'User-Agent': UA }, extra || {});
  if (cfg.authMode === 'passcode' && cfg.passcode) {
    h['X-Music-Passcode'] = cfg.passcode;
  }
  const tk = state.memberTokens.get(nodeBase) || cfg.token;
  if (tk) {
    h['X-Music-Token'] = tk;
  }
  return h;
}

async function loginMember(cfg, nodeBase) {
  if (!cfg.username || !cfg.password) return '';
  try {
    const r = await fetch(nodeBase + '/api/v1/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'User-Agent': UA },
      body: JSON.stringify({ username: cfg.username, password: cfg.password }),
      signal: AbortSignal.timeout(HEALTH_TIMEOUT),
    });
    const j = await r.json().catch(() => null);
    const tk = j && j.code === 0 && j.data && j.data.token ? String(j.data.token) : '';
    if (tk) state.memberTokens.set(nodeBase, tk);
    return tk;
  } catch {
    return '';
  }
}

function isFailoverStatus(status) {
  return status === 0 || status === 502 || status === 503 || status === 504;
}

/**
 * 带自动主备故障转移与会员 401 自动登录续签的通用 JSON 请求器。
 */
async function requestJSON(pathname, opt) {
  const cfg = getConfig();
  const nodes = nodeCandidates(cfg, opt && opt.forcePrimary);
  if (!nodes.length) return { skip: true };

  const method = (opt && opt.method) || 'GET';
  const bodyObj = opt && opt.body;
  const timeout = (opt && opt.timeout) || REQ_TIMEOUT;
  const t0 = Date.now();
  let lastErr = '';
  let lastStatus = 0;

  for (let ni = 0; ni < nodes.length; ni++) {
    const node = nodes[ni];
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const headers = buildAuthHeaders(
          cfg,
          node.base,
          bodyObj !== undefined ? { 'Content-Type': 'application/json' } : null
        );
        const r = await fetch(node.base + pathname, {
          method,
          headers,
          body: bodyObj !== undefined ? JSON.stringify(bodyObj) : undefined,
          signal: AbortSignal.timeout(timeout),
        });
        const txt = await r.text();
        let j = null;
        try { j = JSON.parse(txt); } catch { /* non-json */ }

        if (r.status === 401 && attempt === 0 && cfg.username && cfg.password) {
          const refreshed = await loginMember(cfg, node.base);
          if (refreshed) continue;
        }

        if (!r.ok) {
          lastStatus = r.status;
          const msg = (j && (j.message || j.error)) || String(txt).slice(0, 120);
          lastErr = 'HTTP ' + r.status + ' ' + msg;
          if (isFailoverStatus(r.status)) {
            if (node.role === 'primary') markPrimaryDown(lastErr);
            break; // try standby
          }
          // 业务错误或鉴权错误（400/401/403/404/500）不误判主节点宕机
          markNodeUsed(node);
          return { err: lastErr, status: r.status, node: node.role, base: node.base, ms: Date.now() - t0 };
        }

        if (!j || typeof j !== 'object') {
          lastErr = '返回非 JSON: ' + String(txt).slice(0, 100);
          if (node.role === 'primary') markPrimaryDown(lastErr);
          break;
        }

        // 兼容 /api/v1/* 的 {code:0, data:...} 与 /api/* 的裸 JSON
        if (Object.prototype.hasOwnProperty.call(j, 'code') && j.code !== 0) {
          markNodeUsed(node);
          return {
            err: String(j.message || '小柒音乐返回错误 code=' + j.code),
            status: r.status,
            node: node.role,
            base: node.base,
            ms: Date.now() - t0,
          };
        }

        markNodeUsed(node);
        return {
          ok: true,
          data: Object.prototype.hasOwnProperty.call(j, 'data') ? j.data : j,
          node: node.role,
          base: node.base,
          ms: Date.now() - t0,
        };
      } catch (e) {
        lastStatus = 0;
        lastErr = String((e && e.message) || e).slice(0, 140);
        if (node.role === 'primary') markPrimaryDown(lastErr);
        break; // try standby
      }
    }
  }

  return { err: lastErr || '小柒音乐主备节点均不可达', status: lastStatus, ms: Date.now() - t0 };
}

/** 将相对路径（如 /plugins/suxin-music/media/stream/...）按命中的小柒节点拼为绝对 URL */
function resolveAssetUrl(nodeBase, rawUrl) {
  const s = String(rawUrl || '').trim();
  if (!s) return '';
  if (/^https?:\/\//i.test(s)) return s;
  try {
    return new URL(s, nodeBase).toString();
  } catch {
    return s;
  }
}

function formatDuration(sec) {
  const n = Number(sec);
  if (!Number.isFinite(n) || n <= 0) return '';
  const m = Math.floor(n / 60);
  const s = Math.floor(n % 60);
  return String(m).padStart(2, '0') + ':' + String(s).padStart(2, '0');
}

function qualityToMaxBitrate(q) {
  switch (String(q || '').trim().toLowerCase()) {
    case '96aac': return 96;
    case '128k': return 128;
    case '192k': return 192;
    case '320k': return 320;
    default: return 0;
  }
}

/** 将小柒音乐 Track 规范化为 R1 内部统一条目（同时保留完整 _track 给取链/歌词复用） */
function mapTrack(t, nodeBase) {
  if (!t) return null;
  const rid = String(t.id || t.songmid || t.numericId || '').trim();
  if (!rid) return null;
  const src = String(t.source || 'kw').trim().toLowerCase();
  const artists = Array.isArray(t.artists) ? t.artists.filter(Boolean) : [];
  const artist = String(t.artistText || artists.join(' / ') || t.singer || '').trim();
  const cover = resolveAssetUrl(nodeBase, t.coverUrl || t.img || '');
  return {
    rid,
    source: src,
    title: String(t.name || t.title || '').trim(),
    artist,
    album: String(t.album || t.albumName || '').trim(),
    albumId: String(t.albumId || '').trim(),
    duration: formatDuration(t.durationSeconds),
    durationSeconds: Number(t.durationSeconds || 0) || 0,
    img: cover,
    via: 'xq',
    _track: Object.assign({}, t, {
      source: src,
      id: rid,
      artistText: artist,
      artists: artists.length ? artists : (artist ? [artist] : []),
    }),
  };
}

// ---------------------------------------------------------------- 对外业务 API

/** 探活指定节点 /healthz */
async function probeHealth(nodeBase) {
  const b = normalizeBase(nodeBase);
  if (!b) return { ok: false, status: 0, ms: 0, err: '未配置地址' };
  const t0 = Date.now();
  try {
    const r = await fetch(b + '/healthz', {
      headers: { 'User-Agent': UA },
      signal: AbortSignal.timeout(HEALTH_TIMEOUT),
    });
    const txt = await r.text();
    let j = null;
    try { j = JSON.parse(txt); } catch { /* ignore */ }
    const ok = r.ok && (!j || j.status === 'ok' || j.ok === true);
    return {
      ok,
      status: r.status,
      ms: Date.now() - t0,
      err: ok ? '' : ('HTTP ' + r.status + ' ' + String(txt).slice(0, 80)),
    };
  } catch (e) {
    return { ok: false, status: 0, ms: Date.now() - t0, err: String((e && e.message) || e).slice(0, 100) };
  }
}

/** 读取节点配置（校验鉴权状态 accessUnlocked） */
async function fetchConfig(nodeBase) {
  const cfg = getConfig();
  const b = normalizeBase(nodeBase) || base();
  if (!b) return { ok: false, err: '未配置小柒音乐地址', ms: 0 };
  const t0 = Date.now();
  try {
    if (cfg.authMode === 'member' && !cfg.token && !state.memberTokens.get(b) && cfg.username && cfg.password) {
      await loginMember(cfg, b);
    }
    const r = await fetch(b + '/api/v1/config', {
      headers: buildAuthHeaders(cfg, b),
      signal: AbortSignal.timeout(HEALTH_TIMEOUT),
    });
    const j = await r.json().catch(() => null);
    if (!r.ok || !j || j.code !== 0) {
      return { ok: false, status: r.status, ms: Date.now() - t0, err: (j && j.message) || ('HTTP ' + r.status) };
    }
    return { ok: true, status: r.status, data: j.data || {}, ms: Date.now() - t0 };
  } catch (e) {
    return { ok: false, status: 0, ms: Date.now() - t0, err: String((e && e.message) || e).slice(0, 100) };
  }
}

/** 搜索：强制 pageSize <= 50（规避小柒音乐 kuwo/registry 超过 50 回退 20 的限制） */
async function search(opt) {
  const o = opt || {};
  const q = String(o.name || o.q || o.keyword || '').trim();
  if (!q) return { skip: true };
  const src = String(o.source || 'all').trim() || 'all';
  const page = Math.max(parseInt(o.page, 10) || 1, 1);
  const pageSize = Math.min(Math.max(parseInt(o.limit || o.pageSize, 10) || 20, 1), 50);
  const qs = '/api/v1/search?q=' + encodeURIComponent(q)
    + '&source=' + encodeURIComponent(src)
    + '&page=' + page
    + '&pageSize=' + pageSize;
  const r = await requestJSON(qs, { timeout: o.timeout || SEARCH_TIMEOUT });
  if (!r.ok) return r;
  const d = r.data || {};
  const items = Array.isArray(d.items) ? d.items : [];
  const list = [];
  for (const it of items) {
    const m = mapTrack(it, r.base);
    if (m) list.push(m);
  }
  return {
    ok: true,
    list,
    total: Number(d.total || list.length) || list.length,
    hasMore: !!d.hasMore,
    page: Number(d.page || page) || page,
    pageSize: Number(d.pageSize || pageSize) || pageSize,
    node: r.node,
    base: r.base,
    ms: r.ms,
  };
}

/**
 * 向小柒音乐请求解析播放流（复用小柒音乐内建多级源、跨源匹配、汽水解密与音质降级）。
 * 优先返回 proxyUrl（由小柒音乐代理并自动注入 Referer/解密/命中本地缓存），否则返回直链 url + headers。
 */
async function resolvePlayback(opt) {
  const o = opt || {};
  if (!o.source || !o.rid) return { skip: true };
  const src = String(o.source).trim().toLowerCase();
  const rid = String(o.rid).trim();
  const track = Object.assign({}, o.track || {});
  track.source = src;
  track.id = rid;
  if (!track.mid) track.mid = rid;
  if (!track.name && o.title) track.name = String(o.title);
  if (!track.artistText && o.artist) track.artistText = String(o.artist);
  if (!Array.isArray(track.artists) || !track.artists.length) {
    track.artists = track.artistText ? [track.artistText] : [];
  }
  if (!track.numericId && /^\d+$/.test(rid)) {
    const n = Number(rid);
    if (Number.isSafeInteger(n) && n > 0) track.numericId = n;
  }

  const quality = String(o.quality || '128k').trim() || '128k';
  const maxBitrateKbps = o.maxBitrateKbps != null
    ? Number(o.maxBitrateKbps) || 0
    : qualityToMaxBitrate(quality);

  const payload = {
    track,
    quality,
    allowFallback: true,
    allowCrossSource: o.allowCrossSource !== false,
    preferCache: true,
  };
  if (maxBitrateKbps > 0) payload.maxBitrateKbps = maxBitrateKbps;

  const r = await requestJSON('/api/v1/playback/resolve', {
    method: 'POST',
    body: payload,
    timeout: o.timeout || REQ_TIMEOUT,
  });
  if (!r.ok) return r;

  const d = r.data || {};
  const proxyUrl = resolveAssetUrl(r.base, d.proxyUrl || '');
  const rawUrl = String(d.url || '').trim();
  // 优先走小柒音乐签发的 stream proxyUrl（支持汽水 MP4 解密、Referer 注入、Range 与本地缓存）
  const streamUrl = proxyUrl || rawUrl;
  if (!d.available || !streamUrl) {
    return {
      err: String(d.reason || '小柒音乐未找到可播资源'),
      node: r.node,
      base: r.base,
      attempts: d.attempts || [],
      ms: r.ms,
    };
  }
  return {
    ok: true,
    url: streamUrl,
    proxyUrl,
    rawUrl,
    headers: proxyUrl ? null : (d.headers || null),
    quality: String(d.quality || quality),
    resolvedSource: String(d.resolvedSource || src),
    resolvedProvider: String(d.resolvedProvider || 'xiaoqi'),
    matchedCrossSource: !!d.matchedCrossSource,
    fromCache: !!d.fromCache,
    probeState: String(d.probeState || ''),
    attempts: d.attempts || [],
    node: r.node,
    base: r.base,
    ms: r.ms,
  };
}

/** 歌词中继：POST /api/v1/lyrics，自动将 timeMs（毫秒）转为 R1 期望的秒级 float */
async function relayLyric(opt) {
  const o = opt || {};
  if (!o.source || !o.rid) return { skip: true };
  const track = Object.assign({}, o.track || {});
  track.source = String(o.source).trim().toLowerCase();
  track.id = String(o.rid).trim();
  if (!track.mid) track.mid = track.id;
  if (!track.name && o.title) track.name = String(o.title);
  if (!track.artistText && o.artist) track.artistText = String(o.artist);

  const r = await requestJSON('/api/v1/lyrics', {
    method: 'POST',
    body: track,
    timeout: SEARCH_TIMEOUT,
  });
  if (!r.ok) return r;
  const d = r.data || {};
  const raw = typeof d.lyric === 'string' ? d.lyric : '';
  let lines = [];
  if (Array.isArray(d.lines) && d.lines.length) {
    lines = d.lines
      .map(l => ({
        time: Number(((Number(l.timeMs || 0)) / 1000).toFixed(3)),
        text: String(l.text || '').trim(),
      }))
      .filter(l => Number.isFinite(l.time) && l.text);
  }
  if (!lines.length && raw) {
    lines = parseLrc(raw);
  }
  if (!lines.length) {
    return { err: '小柒音乐未返回歌词', node: r.node, ms: r.ms };
  }
  return { ok: true, lines, lrc: raw, node: r.node, ms: r.ms };
}

/** 按平台与 ID 查询歌曲详情（主要用于补全封面） */
async function getTrackCover(source, rid) {
  if (!source || !rid) return '';
  const r = await requestJSON(
    '/api/tracks?source=' + encodeURIComponent(source) + '&ids=' + encodeURIComponent(rid),
    { timeout: HEALTH_TIMEOUT }
  );
  if (!r.ok) return '';
  const items = (r.data && Array.isArray(r.data.items)) ? r.data.items : [];
  if (!items.length) return '';
  return resolveAssetUrl(r.base, items[0].coverUrl || '');
}

/** 规范化单条榜单元数据 */
function mapBoard(b, fallbackSrc, nodeBase) {
  if (!b || typeof b !== 'object') return null;
  const src = String(b.source || fallbackSrc || '').trim().toLowerCase();
  const bangId = String(b.bangId || b.bangid || b.id || '').trim();
  const name = String(b.name || b.title || '').trim();
  if (!src || !bangId || !name) return null;
  return {
    source: src,
    id: String(b.id || bangId),
    bangId,
    name,
    update: String(b.update || b.updateFrequency || '').trim(),
    coverUrl: resolveAssetUrl(nodeBase, b.coverUrl || b.cover || ''),
  };
}

/** 榜单列表（source=all 时并行拉取 6 平台全量官方榜单，规避单接口 20 条截断） */
async function getLeaderboards(source) {
  const norm = String(source || 'all').trim().toLowerCase();
  if (!norm || norm === 'all') {
    const settled = await Promise.all(
      PLATFORMS.map(src =>
        requestJSON('/api/v1/discover/leaderboards?source=' + encodeURIComponent(src), { timeout: SEARCH_TIMEOUT })
          .then(r => ({ src, r }))
          .catch(() => ({ src, r: null }))
      )
    );
    const out = [];
    const seen = new Set();
    for (const item of settled) {
      const r = item.r;
      if (!r || !r.ok || !Array.isArray(r.data)) continue;
      for (const raw of r.data) {
        const b = mapBoard(raw, item.src, r.base);
        if (!b) continue;
        const k = b.source + ':' + b.bangId;
        if (seen.has(k)) continue;
        seen.add(k);
        out.push(b);
      }
    }
    if (out.length) return out;
    // 兜底：若 6 平台分查均无结果，退回单次 source=all
    const fb = await requestJSON('/api/v1/discover/leaderboards?source=all', { timeout: SEARCH_TIMEOUT });
    if (!fb.ok || !Array.isArray(fb.data)) return [];
    return fb.data.map(raw => mapBoard(raw, '', fb.base)).filter(Boolean);
  }

  const r = await requestJSON(
    '/api/v1/discover/leaderboards?source=' + encodeURIComponent(norm),
    { timeout: SEARCH_TIMEOUT }
  );
  if (!r.ok || !Array.isArray(r.data)) return [];
  return r.data.map(raw => mapBoard(raw, norm, r.base)).filter(Boolean);
}

/** 榜单曲目（支持 limit 跨页聚合，最多连续拉 4 页、去重至多 100 首） */
async function getLeaderboardTracks(source, bangId, page, limit) {
  const src = String(source || '').trim().toLowerCase();
  const bid = String(bangId || '').trim();
  if (!src || !bid) return [];
  const startPage = Math.max(parseInt(page, 10) || 1, 1);
  const want = limit != null ? Math.min(Math.max(parseInt(limit, 10) || 30, 1), 100) : 0;
  const maxPages = want > 30 ? Math.min(Math.ceil(want / 25), 4) : 1;

  const out = [];
  const seen = new Set();
  for (let p = startPage; p < startPage + maxPages; p++) {
    const r = await requestJSON(
      '/api/v1/discover/leaderboards/' + encodeURIComponent(src) + '/' + encodeURIComponent(bid)
        + '?page=' + p,
      { timeout: SEARCH_TIMEOUT }
    );
    if (!r.ok) break;
    const items = (r.data && Array.isArray(r.data.items)) ? r.data.items : [];
    let added = 0;
    for (const it of items) {
      const m = mapTrack(it, r.base);
      if (!m) continue;
      const k = m.source + ':' + m.rid;
      if (seen.has(k)) continue;
      seen.add(k);
      out.push(m);
      added++;
      if (want > 0 && out.length >= want) return out;
    }
    if (!added || !(r.data && r.data.hasMore)) break;
  }
  return out;
}

/** 平台精选歌单广场（6 平台） */
async function getSongLists(source, tagId, page) {
  const src = String(source || 'all').trim().toLowerCase() || 'all';
  const pg = Math.max(parseInt(page, 10) || 1, 1);
  let qs = '/api/v1/discover/songlists?source=' + encodeURIComponent(src) + '&page=' + pg;
  if (tagId) qs += '&tagId=' + encodeURIComponent(String(tagId));
  const r = await requestJSON(qs, { timeout: SEARCH_TIMEOUT });
  if (!r.ok || !Array.isArray(r.data)) return [];
  return r.data
    .map(it => {
      if (!it || !it.id || !it.name) return null;
      return {
        source: String(it.source || (src === 'all' ? 'wy' : src)).toLowerCase(),
        id: String(it.id),
        name: String(it.name).trim(),
        author: String(it.author || '').trim(),
        playCount: String(it.playCount || '').trim(),
        coverUrl: resolveAssetUrl(r.base, it.coverUrl || ''),
      };
    })
    .filter(Boolean);
}

/** 平台歌单曲目详情 */
async function getSongListDetail(source, listId, page) {
  const src = String(source || '').trim().toLowerCase();
  const lid = String(listId || '').trim();
  if (!src || !lid) return { ok: false, list: [], name: '' };
  const pg = Math.max(parseInt(page, 10) || 1, 1);
  const r = await requestJSON(
    '/api/v1/discover/songlists/' + encodeURIComponent(src) + '/' + encodeURIComponent(lid) + '?page=' + pg,
    { timeout: REQ_TIMEOUT }
  );
  if (!r.ok) return { ok: false, err: r.err, list: [], name: '' };
  const d = r.data || {};
  const rawTracks = Array.isArray(d.tracks) ? d.tracks : (Array.isArray(d.items) ? d.items : []);
  const list = [];
  for (const it of rawTracks) {
    const m = mapTrack(it, r.base);
    if (m) list.push(m);
  }
  return {
    ok: true,
    name: String(d.name || '').trim(),
    total: Number(d.total || list.length) || list.length,
    list,
  };
}

/** 会员云端自建/收藏歌单列表 */
async function getUserPlaylists() {
  const r = await requestJSON('/api/v1/library/playlists', { timeout: HEALTH_TIMEOUT });
  if (!r.ok || !Array.isArray(r.data)) return [];
  return r.data
    .map(p => {
      if (!p || p.id == null) return null;
      return {
        id: String(p.id),
        name: String(p.name || '未命名歌单').trim(),
        kind: String(p.kind || 'custom'),
        trackCount: Number(p.trackCount || p.count || 0) || 0,
        coverUrl: resolveAssetUrl(r.base, p.coverUrl || ''),
      };
    })
    .filter(Boolean);
}

/** 会员云端歌单曲目 */
async function getUserPlaylistTracks(playlistId) {
  const pid = String(playlistId || '').trim();
  if (!pid) return { ok: false, list: [], name: '' };
  const r = await requestJSON('/api/v1/library/playlists/' + encodeURIComponent(pid) + '/tracks', {
    timeout: SEARCH_TIMEOUT,
  });
  if (!r.ok) return { ok: false, err: r.err, list: [], name: '' };
  const d = r.data || {};
  const pl = d.playlist || {};
  const rawTracks = Array.isArray(d.tracks) ? d.tracks : [];
  const list = [];
  for (const it of rawTracks) {
    const m = mapTrack(it, r.base);
    if (m) list.push(m);
  }
  return {
    ok: true,
    name: String(pl.name || '').trim(),
    kind: String(pl.kind || 'custom'),
    total: list.length,
    list,
  };
}

/** 热搜词 */
async function getHotSearch(source) {
  const r = await requestJSON(
    '/api/v1/discover/hot?source=' + encodeURIComponent(source || 'tx'),
    { timeout: HEALTH_TIMEOUT }
  );
  if (!r.ok) return [];
  const arr = Array.isArray(r.data) ? r.data : [];
  return arr.map(x => (typeof x === 'string' ? x : String((x && (x.word || x.key || x.name)) || ''))).filter(Boolean);
}

/** LRC 文本 -> [{time(秒), text}] */
function parseLrc(raw) {
  const out = [];
  if (!raw) return out;
  const re = /\[(\d{1,3}):(\d{1,2}(?:[.:]\d{1,3})?)\]/g;
  const lines = String(raw).split(/\r?\n/);
  for (const ln of lines) {
    const m = re.exec(ln);
    re.lastIndex = 0;
    if (!m) continue;
    const t = parseFloat(m[1]) * 60 + parseFloat(String(m[2]).replace(':', '.'));
    const text = ln.slice(m.index + m[0].length).trim();
    if (!isNaN(t) && text) out.push({ time: t, text });
  }
  out.sort((a, b) => a.time - b.time);
  return out;
}

module.exports = {
  CFG_FILE,
  PLATFORMS,
  PLATFORM_NAMES,
  getConfig,
  saveConfig,
  publicConfig,
  base,
  resetFailover,
  probeHealth,
  fetchConfig,
  search,
  resolvePlayback,
  relayLyric,
  getTrackCover,
  getLeaderboards,
  getLeaderboardTracks,
  getSongLists,
  getSongListDetail,
  getUserPlaylists,
  getUserPlaylistTracks,
  getHotSearch,
  resolveAssetUrl,
  formatDuration,
  qualityToMaxBitrate,
  parseLrc,
};
