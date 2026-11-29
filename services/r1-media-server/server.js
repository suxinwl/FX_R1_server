#!/usr/bin/env node
'use strict';
/**
 * server.js —— R1XiaoZhi_MediaServer v2.0.0（小柒音乐云端适配版）
 *
 * 用法：node server.js [--port 8100]
 *
 * 核心变更（v2.0.0）：
 * 1. 上游媒体后端由自建 lxserver（9527）全面切换至小柒音乐（XiaoQi_Music / suxin-music），
 *    支持 20M 主机（如本机回环 host.docker.internal:8604/plugins/suxin-music）+
 *    5M 备机（https://xq.suxinwl.com/plugins/suxin-music）双路自动容灾。
 * 2. 云端安全边界：
 *    · R1 路径密钥鉴权：http://<域名>/r1/<r1Key>/index.json，后台支持一键重置；
 *    · Web 后台管理员密码登录（R1_ADMIN_PASSWORD），挂在 HTTPS /r1-admin/；
 *    · 未鉴权请求拦截（401 或 R1_HIDE_UNAUTH=1 时 404），仅 /healthz 放行给 Docker 探活。
 * 3. 带宽保护与 Android 5.1 零刷机兼容：
 *    · 云端默认音质 128k（可选 128k/192k/320k）并透传 maxBitrateKbps 封顶；
 *    · 完整保留 R1 V2.0.5 APK 协议契约（/index.json、/online.json、/r/ping、/r/<src>/<rid>、
 *      /s/<i>、/api/search、/api/url、/api/lyric、/api/pic、/api/ab/*、/api/abl/*）；
 *    · 保留 v1.2.3 两段式流超时（20s 等头 + 60s 空闲看门狗 + 暂停背压保护），防止进程退出。
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { Readable } = require('stream');

let S;
try {
  S = require('./sdk/sources');
} catch (e) {
  console.error('\n[r1-media] 启动失败：依赖不完整 —— ' + (e && e.message || e));
  console.error('[r1-media] 请部署完整 services/r1-media-server 目录。当前目录: ' + __dirname + '\n');
  process.exit(1);
}

const xqrelay = require('./xqrelay');
const charts = require('./charts');
const pool = require('./pool');
const radioproxy = require('./radioproxy');
const local = require('./local');
const ablocal = require('./ablocal');

const argv = process.argv.slice(2);
const pIdx = argv.indexOf('--port');
const PORT = pIdx > -1 ? parseInt(argv[pIdx + 1], 10) : parseInt(process.env.PORT || '8100', 10);
const HOST = process.env.HOST || '0.0.0.0';

const MS_VER = '3.0.0';
const WEB = path.join(__dirname, 'web');
const FILES_DIR = process.env.FILES_DIR || path.join(__dirname, 'files');

const CLOUD_MODE = String(process.env.CLOUD_MODE || '0') === '1';
const R1_AUTH_REQUIRED = process.env.R1_AUTH_REQUIRED !== undefined
  ? String(process.env.R1_AUTH_REQUIRED) === '1'
  : (CLOUD_MODE || !!String(process.env.R1_ACCESS_KEY || '').trim());
const R1_HIDE_UNAUTH = String(process.env.R1_HIDE_UNAUTH || '0') === '1';
const PUBLIC_BASE = String(process.env.PUBLIC_BASE || '').trim().replace(/\/+$/, '');
const STANDBY_PUBLIC_BASE = String(process.env.STANDBY_PUBLIC_BASE || '').trim().replace(/\/+$/, '');
const RADIO_PROXY = String(process.env.RADIO_PROXY || '0') === '1';
const AB_MAX_PAGES = Math.min(Math.max(parseInt(process.env.AB_MAX_PAGES || '30', 10) || 30, 2), 60);

const XQ_SRCS = String(process.env.XQ_SEARCH_SOURCES || 'wy,tx,kw,kg,mg,qs')
  .split(',').map(s => s.trim().toLowerCase()).filter(Boolean);

// ---------------------------------------------------------------- 进程级兜底

process.on('uncaughtException', e => {
  console.error('[r1-media] 未捕获异常（已兜住，服务继续）：' + String(e && e.stack || e));
});
process.on('unhandledRejection', e => {
  console.error('[r1-media] 未处理的 Promise 拒绝（已兜住）：' + String(e && e.stack || e));
});

// ---------------------------------------------------------------- 安全与鉴权（路径密钥 + 后台管理员）

const R1_KEY_FILE = path.join(FILES_DIR, 'r1_key');
const ADMIN_PASS_FILE = path.join(FILES_DIR, 'admin_pass');
const ADMIN_SECRET_FILE = path.join(FILES_DIR, 'admin_secret');
const KEY_RE = /^[A-Za-z0-9_-]{8,128}$/;

function ensureFilesDir() {
  try { fs.mkdirSync(FILES_DIR, { recursive: true }); } catch { /* ignore */ }
}

function safeEqual(a, b) {
  const ba = Buffer.from(String(a || ''), 'utf8');
  const bb = Buffer.from(String(b || ''), 'utf8');
  if (!ba.length || ba.length !== bb.length) return false;
  return crypto.timingSafeEqual(ba, bb);
}

function generateRandomKey() {
  return crypto.randomBytes(18).toString('base64url'); // 24 chars, URL-safe
}

let cachedR1Key = '';
function loadOrInitR1Key() {
  try {
    if (fs.existsSync(R1_KEY_FILE)) {
      const k = fs.readFileSync(R1_KEY_FILE, 'utf8').trim();
      if (KEY_RE.test(k)) { cachedR1Key = k; return k; }
    }
  } catch { /* ignore */ }
  const envKey = String(process.env.R1_ACCESS_KEY || '').trim();
  if (KEY_RE.test(envKey)) {
    cachedR1Key = envKey;
    try { ensureFilesDir(); fs.writeFileSync(R1_KEY_FILE, envKey + '\n', { mode: 0o600 }); } catch { /* ignore */ }
    return envKey;
  }
  if (R1_AUTH_REQUIRED) {
    const gen = generateRandomKey();
    cachedR1Key = gen;
    try { ensureFilesDir(); fs.writeFileSync(R1_KEY_FILE, gen + '\n', { mode: 0o600 }); } catch { /* ignore */ }
    console.log('[r1-media] 已自动生成 R1 路径访问密钥（可在管理员后台查看与重置，存放于 files/r1_key）');
    return gen;
  }
  cachedR1Key = '';
  return '';
}

function currentR1Key() {
  return cachedR1Key || loadOrInitR1Key();
}

function r1KeyEnabled() {
  return R1_AUTH_REQUIRED && !!currentR1Key();
}

function resetR1Key(custom) {
  const next = String(custom || '').trim() || generateRandomKey();
  if (!KEY_RE.test(next)) {
    return { ok: false, error: '密钥格式须为 8~128 位字母、数字、下划线或短横线' };
  }
  cachedR1Key = next;
  try {
    ensureFilesDir();
    fs.writeFileSync(R1_KEY_FILE, next + '\n', { mode: 0o600 });
  } catch (e) {
    return { ok: false, error: '写入 files/r1_key 失败：' + String(e && e.message || e) };
  }
  return { ok: true, key: next };
}

function getAdminPassword() {
  try {
    if (fs.existsSync(ADMIN_PASS_FILE)) {
      const s = fs.readFileSync(ADMIN_PASS_FILE, 'utf8').trim();
      if (s) return s;
    }
  } catch { /* ignore */ }
  return String(process.env.R1_ADMIN_PASSWORD || '').trim();
}

function adminRequired() {
  return !!getAdminPassword();
}

let cachedAdminSecret = '';
function getAdminSecret() {
  if (cachedAdminSecret) return cachedAdminSecret;
  try {
    if (fs.existsSync(ADMIN_SECRET_FILE)) {
      const s = fs.readFileSync(ADMIN_SECRET_FILE, 'utf8').trim();
      if (s.length >= 32) { cachedAdminSecret = s; return s; }
    }
  } catch { /* ignore */ }
  const gen = crypto.randomBytes(32).toString('hex');
  cachedAdminSecret = gen;
  try { ensureFilesDir(); fs.writeFileSync(ADMIN_SECRET_FILE, gen + '\n', { mode: 0o600 }); } catch { /* ignore */ }
  return gen;
}

function hmacAdmin(payload) {
  return crypto.createHmac('sha256', getAdminSecret()).update(String(payload)).digest('hex');
}

function issueAdminToken() {
  const exp = Math.floor(Date.now() / 1000) + 7 * 86400;
  return exp + '.' + hmacAdmin('r1admin:' + exp);
}

function verifyAdminToken(tok) {
  const parts = String(tok || '').trim().split('.');
  if (parts.length !== 2) return false;
  const exp = parseInt(parts[0], 10);
  if (!Number.isFinite(exp) || exp <= Math.floor(Date.now() / 1000)) return false;
  return safeEqual(parts[1], hmacAdmin('r1admin:' + exp));
}

function parseCookies(req) {
  const out = {};
  const raw = String((req && req.headers && req.headers.cookie) || '');
  if (!raw) return out;
  for (const part of raw.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    if (k) out[k] = decodeURIComponent(v);
  }
  return out;
}

function isAdminAuthed(req) {
  if (!adminRequired()) return true;
  const hdr = String((req.headers && req.headers['x-r1-admin-token']) || '').trim();
  if (hdr && verifyAdminToken(hdr)) return true;
  const ck = parseCookies(req).r1_admin_token || '';
  return !!(ck && verifyAdminToken(ck));
}

// 初始化路径密钥
loadOrInitR1Key();

// ---------------------------------------------------------------- 缓存 / 状态统计

const cache = new Map();
const SONGINFO = new Map();
const SI_MAX = 4000;
const siKey = (src, rid) => String(src || 'kw').toLowerCase() + ':' + String(rid);

function siPut(src, rid, track) {
  if (!track || !rid) return;
  const k = siKey(src, rid);
  SONGINFO.delete(k);
  SONGINFO.set(k, track);
  if (SONGINFO.size > SI_MAX) {
    let n = SONGINFO.size - SI_MAX;
    for (const k2 of SONGINFO.keys()) {
      SONGINFO.delete(k2);
      if (--n <= 0) break;
    }
  }
}

function siGet(src, rid) {
  return rid ? (SONGINFO.get(siKey(src, rid)) || null) : null;
}

function clearUrlCache() {
  for (const k of [...cache.keys()]) {
    if (k.startsWith('u:') || k.startsWith('xq:')) cache.delete(k);
  }
  xqrelay.resetFailover();
  charts.clearCache();
}

const xqLast = { ok: 0, bad: 0, badErr: '', node: '', provider: '' };
const xqMarkOk = (node, provider) => {
  xqLast.ok = Date.now();
  if (node) xqLast.node = node;
  if (provider) xqLast.provider = provider;
};
const xqMarkBad = err => {
  xqLast.bad = Date.now();
  xqLast.badErr = String(err || '').slice(0, 140);
};

// ---------------------------------------------------------------- 曲库可见性开关

const FLAGS_FILE = path.join(FILES_DIR, 'media_flags.json');

function defaultMediaFlags() {
  if (CLOUD_MODE) {
    // 云端纯在线模式：默认关闭本地音乐与本地有声书扫盘
    return { local: false, online: true, radio: true, audiobook: true, abLocal: false };
  }
  return { local: true, online: true, radio: true, audiobook: true, abLocal: true };
}

function mediaFlags() {
  const def = defaultMediaFlags();
  try {
    const j = JSON.parse(fs.readFileSync(FLAGS_FILE, 'utf8'));
    return {
      local: j.local !== undefined ? !!j.local : def.local,
      online: j.online !== undefined ? !!j.online : def.online,
      radio: j.radio !== undefined ? !!j.radio : def.radio,
      audiobook: j.audiobook !== undefined ? !!j.audiobook : def.audiobook,
      abLocal: j.abLocal !== undefined ? !!j.abLocal : def.abLocal,
    };
  } catch {
    return def;
  }
}

function setMediaFlags(o) {
  const cur = mediaFlags();
  const next = {
    local: o && o.local !== undefined ? !!o.local : cur.local,
    online: o && o.online !== undefined ? !!o.online : cur.online,
    radio: o && o.radio !== undefined ? !!o.radio : cur.radio,
    audiobook: o && o.audiobook !== undefined ? !!o.audiobook : cur.audiobook,
    abLocal: o && o.abLocal !== undefined ? !!o.abLocal : cur.abLocal,
  };
  try {
    ensureFilesDir();
    fs.writeFileSync(FLAGS_FILE, JSON.stringify(next));
  } catch { /* ignore */ }
  return next;
}

// ---------------------------------------------------------------- 默认音质（云端默认 128k 省带宽）

const QFILE = path.join(FILES_DIR, 'quality.json');
const QALL = ['128k', '192k', '320k'];
const QDEF = QALL.includes(String(process.env.DEFAULT_QUALITY || '').trim())
  ? String(process.env.DEFAULT_QUALITY).trim()
  : '128k';

function defQuality() {
  try {
    const j = JSON.parse(fs.readFileSync(QFILE, 'utf8'));
    const q = String((j && j.default) || '').trim();
    if (QALL.includes(q)) return q;
  } catch { /* ignore */ }
  return QDEF;
}

function setDefQuality(q) {
  const v = QALL.includes(String(q || '').trim()) ? String(q).trim() : QDEF;
  try {
    ensureFilesDir();
    fs.writeFileSync(QFILE, JSON.stringify({ default: v }));
  } catch { /* ignore */ }
  clearUrlCache();
  return v;
}

// ---------------------------------------------------------------- 工具函数

async function cached(key, fn, ttl = 600000, skipIf = null) {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.t < ttl) return hit.v;
  const v = await fn();
  if (skipIf && skipIf(v)) return v;
  cache.set(key, { t: Date.now(), v });
  return v;
}
const hasList = v => !v || !v.list || !v.list.length;
const clampN = (v, d) => Math.min(Math.max(parseInt(v || d, 10) || d, 1), 300);

async function probeUrl(u, extraHeaders) {
  if (!u || !/^https?:\/\//.test(u)) {
    return { ok: false, size: -1, ct: '', status: 0, finalUrl: '', err: '非 http(s) 地址' };
  }
  let last = { ok: false, size: -1, ct: '', status: 0, finalUrl: '', err: '' };
  const baseH = Object.assign({ 'User-Agent': 'Mozilla/5.0' }, extraHeaders || {});
  delete baseH.host; delete baseH.Host;

  for (const headers of [Object.assign({ Range: 'bytes=0-1' }, baseH), baseH]) {
    try {
      const r = await fetch(u, { method: 'GET', headers, redirect: 'follow', signal: AbortSignal.timeout(12000) });
      const ct = String(r.headers.get('content-type') || '').toLowerCase();
      const status = r.status;
      const finalUrl = r.url || u;
      if (!r.ok && status !== 206) {
        last = { ok: false, size: -1, ct, status, finalUrl, err: 'HTTP ' + status };
        try { if (r.body) await r.body.cancel(); } catch { /* ignore */ }
        if (status >= 400 && status !== 404 && status !== 403) continue;
        return last;
      }
      if (/^text\/|json/.test(ct)) {
        try { if (r.body) await r.body.cancel(); } catch { /* ignore */ }
        return { ok: false, size: -1, ct, status, finalUrl, err: '返回的是文本/JSON，不是音频' };
      }
      const m = String(r.headers.get('content-range') || '').match(/\/(\d+)/);
      const size = m ? Number(m[1]) : Number(r.headers.get('content-length') || -1);
      try { if (r.body) await r.body.cancel(); } catch { /* ignore */ }
      return { ok: true, size, ct, status, finalUrl, err: '' };
    } catch (e) {
      last = { ok: false, size: -1, ct: '', status: 0, finalUrl: '', err: String((e && e.message) || e).slice(0, 120) };
    }
  }
  return last;
}

const lazyFile = t => 'r/' + (t.source || 'kw') + '/' + t.rid;
const lazyUrl = (self, t) => self + '/' + lazyFile(t)
  + '?title=' + encodeURIComponent(t.title || '')
  + '&artist=' + encodeURIComponent(t.artist || '');

function requestProto(req) {
  const fp = String((req.headers && req.headers['x-forwarded-proto']) || '').split(',')[0].trim().toLowerCase();
  return fp === 'https' ? 'https' : 'http';
}

function requestHost(req) {
  return String((req.headers && (req.headers['x-forwarded-host'] || req.headers.host)) || ('127.0.0.1:' + PORT))
    .split(',')[0].trim().replace(/\/+$/, '');
}

/**
 * 推导对外可访问基址：
 *   · 优先尊重 files/my_base 手工覆盖；
 *   · 否则按请求头（X-Forwarded-Proto + Host）+ 外层路径前缀（如 /r1/<r1Key> 或 /r1-admin）拼装。
 */
function selfBase(req) {
  let origin = '';
  try {
    const f = path.join(FILES_DIR, 'my_base');
    if (fs.existsSync(f)) {
      const s = fs.readFileSync(f, 'utf8').trim();
      if (/^https?:\/\//i.test(s)) origin = s.replace(/\/+$/, '');
    }
  } catch { /* ignore */ }
  if (!origin) {
    origin = requestProto(req) + '://' + requestHost(req);
  }
  const pfx = (req && (req._r1Prefix || req._adminPrefix)) || '';
  if (pfx && !origin.endsWith(pfx)) {
    return origin + pfx;
  }
  return origin;
}

/** 构造可供 R1 直接填入音乐源的主/备 /index.json 地址 */
function r1IndexUrls(req) {
  const key = currentR1Key();
  const suffix = (r1KeyEnabled() && key) ? ('/r1/' + key + '/index.json') : '/r1/index.json';
  const primaryOrigin = PUBLIC_BASE || ('http://' + requestHost(req));
  const primaryIndexUrl = primaryOrigin + suffix;
  const standbyIndexUrl = STANDBY_PUBLIC_BASE ? (STANDBY_PUBLIC_BASE + suffix) : '';
  return { primaryIndexUrl, standbyIndexUrl };
}

function isInternalHost(u) {
  try {
    const h = new URL(u).hostname.toLowerCase();
    return h === 'localhost' || h === '127.0.0.1' || h === '::1' || h === 'host.docker.internal';
  } catch {
    return false;
  }
}

/** 若封面地址指向容器内回环主机（如 host.docker.internal），转为外部可访问的 /api/cover 代理 */
function externalCoverUrl(self, rawUrl) {
  const s = String(rawUrl || '').trim();
  if (!s) return '';
  if (isInternalHost(s)) {
    return self + '/api/cover?u=' + encodeURIComponent(s);
  }
  return s;
}

const radioUrl = (self, u) => self + '/radio/' + radioproxy.encTarget(u);

// ---------------------------------------------------------------- 取链并发节流闸

const GATE_MAX = Math.max(parseInt(process.env.RESOLVE_CONCURRENCY || '4', 10) || 4, 1);
const GATE_GAP = Math.max(parseInt(process.env.RESOLVE_GAP_MS || '100', 10) || 100, 0);
const GATE_CAP = 60;
let gateIn = 0;
let gateLast = 0;
const gateWait = [];
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function gateRun(fn) {
  if (gateIn >= GATE_MAX) {
    if (gateWait.length >= GATE_CAP) {
      throw new Error('取链排队已满（' + GATE_CAP + '），请稍后再试');
    }
    await new Promise(res => gateWait.push(res));
  }
  gateIn++;
  try {
    const w = gateLast + GATE_GAP - Date.now();
    if (w > 0) await sleep(w);
    gateLast = Date.now();
    return await fn();
  } finally {
    gateIn--;
    const nx = gateWait.shift();
    if (nx) nx();
  }
}

// ---------------------------------------------------------------- 小柒音乐五步自检

async function xqSelfTest() {
  const cfg = xqrelay.getConfig();
  const steps = [];
  if (!cfg.primaryBase && !cfg.standbyBase) {
    return { ok: false, ver: MS_VER, msg: '未配置小柒音乐上游地址（请先在后台填写主节点地址）', steps };
  }
  const push = (name, ok, ms, extra) => steps.push(Object.assign({ name, ok: !!ok, ms }, extra || {}));

  // ① 主节点健康
  if (cfg.primaryBase) {
    const h1 = await xqrelay.probeHealth(cfg.primaryBase);
    push('① 主节点 /healthz', h1.ok, h1.ms,
      h1.ok ? { detail: cfg.primaryBase + ' (HTTP ' + h1.status + ')' } : { status: h1.status, err: h1.err });
  } else {
    push('① 主节点 /healthz', false, 0, { err: '未配置主节点' });
  }

  // ② 备节点健康（可选，未配置时跳过提示但不判总失败）
  if (cfg.standbyBase) {
    const h2 = await xqrelay.probeHealth(cfg.standbyBase);
    push('② 备节点 /healthz', h2.ok, h2.ms,
      h2.ok ? { detail: cfg.standbyBase + ' (HTTP ' + h2.status + ')' } : { status: h2.status, err: h2.err });
  } else {
    push('② 备节点 /healthz', true, 0, { detail: '未配置备节点（单节点模式）' });
  }

  // ③ 鉴权与配置校验
  const cRes = await xqrelay.fetchConfig(cfg.primaryBase || cfg.standbyBase);
  const unlocked = !!(cRes.ok && cRes.data && cRes.data.accessUnlocked !== false);
  push('③ 鉴权与配置', cRes.ok && unlocked, cRes.ms,
    cRes.ok
      ? (unlocked
          ? { detail: '模式 ' + String(cRes.data.playerAuthMode || 'open') + ' · 已放行' }
          : { err: '小柒音乐鉴权未解锁（mode=' + String(cRes.data.playerAuthMode || '?') + '），请检查口令或会员 Token' })
      : { status: cRes.status, err: cRes.err });

  // ④ 聚合搜索实测
  let hit = null;
  const sRes = await xqrelay.search({ source: 'all', name: '晴天', limit: 3, page: 1 });
  hit = (sRes && sRes.ok && sRes.list && sRes.list[0]) || null;
  push('④ 多源搜索实测', !!hit, (sRes && sRes.ms) || 0,
    hit ? { detail: hit.source + ' · ' + hit.title + ' - ' + hit.artist + ' [' + (sRes.node || 'primary') + ']' }
        : { err: String((sRes && sRes.err) || '搜索返回空').slice(0, 100) });

  // ⑤ 播放解析 + 流验真
  const q = defQuality();
  const target = hit || { source: 'kw', rid: '659200234', title: '晴天', artist: '周杰伦', _track: null };
  const pRes = await xqrelay.resolvePlayback({
    source: target.source,
    rid: target.rid,
    title: target.title,
    artist: target.artist,
    quality: q,
    maxBitrateKbps: xqrelay.qualityToMaxBitrate(q),
    track: target._track,
  });
  if (pRes && pRes.ok && pRes.url) {
    const t5 = Date.now();
    const pr = await probeUrl(pRes.url, pRes.headers);
    push('⑤ 取链与流验真', !!pr.ok, (pRes.ms || 0) + (Date.now() - t5),
      pr.ok
        ? { detail: pRes.resolvedSource + '/' + pRes.resolvedProvider + ' ' + pRes.quality
            + ' · HTTP ' + pr.status + (pr.size > 0 ? ' · ' + Math.round(pr.size / 1024) + 'KB' : '') }
        : { status: pr.status, err: pr.err });
    if (pr.ok) xqMarkOk(pRes.node, pRes.resolvedProvider);
    else xqMarkBad('自检⑤ ' + pr.err);
  } else {
    const err = String((pRes && pRes.err) || '未解析到可播链接');
    push('⑤ 取链与流验真', false, (pRes && pRes.ms) || 0, { err });
    xqMarkBad('自检⑤ ' + err);
  }

  const coreOk = !!(steps[2] && steps[2].ok && steps[3] && steps[3].ok && steps[4] && steps[4].ok);
  return {
    ok: coreOk,
    ver: MS_VER,
    msg: coreOk ? '链路通：r1-media-server → 小柒音乐 → 音频流 全程可用' : '链路存在异常，请按上方红叉项排查',
    steps,
  };
}

// ---------------------------------------------------------------- 搜索 / 歌词 / 取链核心

const PROG_ALBUM_RE = /声音剧|广播剧|有声书|有声小说|有声剧|听书|评书|评弹|相声|单播|单田芳|袁阔成/;
const PROG_TITLE_RE = /第\s*\d+\s*[集回话章]|第[一二三四五六七八九十百]+\s*[集回话章]/;
const PROG_ARTIST_RE = /单田芳|袁阔成|田连元|刘兰芳|张震讲|青雪|紫襟|头陀渊|郭德纲|于谦|岳云鹏|德云社|相声|评书|听书|有声|广播剧|声音剧/;

function detectKind(title, album, artist) {
  if (PROG_ALBUM_RE.test(album || '')) return 'program';
  if (PROG_ARTIST_RE.test(artist || '')) return 'program';
  if (PROG_ALBUM_RE.test(title || '')) return 'program';
  if (/《.+?》/.test(title || '') && PROG_TITLE_RE.test(title || '')) return 'program';
  return '';
}

function detectEp(title) {
  const m = /第\s*(\d+)\s*[集回话章]/.exec(title || '');
  return m ? parseInt(m[1], 10) : 0;
}

function enrichSearchItem(it) {
  const title = String(it.title || it.name || '');
  const album = String(it.album || it.albumName || '');
  const artist = String(it.artist || it.singer || '');
  if (it._track) siPut(it.source, it.rid, it._track);
  return {
    rid: String(it.rid || ''),
    source: String(it.source || 'kw'),
    title,
    artist,
    album,
    albumId: String(it.albumId || ''),
    duration: String(it.duration || ''),
    img: String(it.img || ''),
    via: it.via || 'xq',
    kind: detectKind(title, album, artist),
    ep: detectEp(title),
  };
}

async function xqSearchAll(q, n, srcParam, page) {
  if (!xqrelay.base()) return [];
  const lim = Math.min(Math.max(parseInt(n, 10) || 30, 1), 50);
  const pg = Math.max(parseInt(page, 10) || 1, 1);
  const rawSrc = String(srcParam || 'all').trim().toLowerCase();

  if (!rawSrc || rawSrc === 'all') {
    const r = await xqrelay.search({ source: 'all', name: q, limit: lim, page: pg });
    return (r && r.ok && Array.isArray(r.list)) ? r.list.map(enrichSearchItem) : [];
  }

  const srcs = rawSrc.split(',').map(s => s.trim()).filter(Boolean);
  if (srcs.length === 1) {
    const r = await xqrelay.search({ source: srcs[0], name: q, limit: lim, page: pg });
    return (r && r.ok && Array.isArray(r.list)) ? r.list.map(enrichSearchItem) : [];
  }

  const rs = await pool.mapLimit(
    srcs.map(s => () => xqrelay.search({ source: s, name: q, limit: lim, page: pg })),
    Math.min(srcs.length, 4),
    30
  );
  const out = [];
  for (const r of rs) {
    if (r && r.ok && Array.isArray(r.list)) {
      for (const it of r.list) out.push(enrichSearchItem(it));
    }
  }
  return out;
}

async function lyricOf(rid, src) {
  const empty = { lines: [], lrc: '' };
  const s = String(src || 'kw').toLowerCase();
  const track = siGet(s, rid) || (pool.byRid(s, rid) && pool.byRid(s, rid).track) || null;
  if (xqrelay.base()) {
    try {
      const r = await xqrelay.relayLyric({ source: s, rid, track });
      if (r && r.ok && r.lines && r.lines.length) {
        return { lines: r.lines, lrc: r.lrc || '', via: 'xq(' + (r.node || 'primary') + ')' };
      }
    } catch { /* fallback */ }
  }
  if (s === 'kw' || !src) {
    try {
      const r = await S.lyric(rid).catch(() => null);
      if (r && r.lines && r.lines.length) {
        return { lines: r.lines, lrc: r.lrc || '', via: 'kw-fallback' };
      }
    } catch { /* ignore */ }
  }
  return empty;
}

/**
 * 解析可播音频流地址（供 /r/<src>/<rid>、/s/<i> 与 /api/url 共用）。
 * 直接复用小柒音乐内建多级源解析、跨源匹配、汽水解密与音质降级。
 */
async function resolveUrl(opt) {
  const o = opt || {};
  const rid = String(o.rid || '').trim();
  const rsrc = String(o.source || 'kw').trim().toLowerCase();
  const defq = defQuality();
  const q = QALL.includes(String(o.q || '').trim()) ? String(o.q).trim() : defq;
  const title = String(o.title || '');
  const artist = String(o.artist || '');
  const steps = [];

  if (!xqrelay.base()) {
    return {
      code: 500,
      url: '',
      message: '尚未配置小柒音乐上游地址 —— 请登录后台填写主节点地址（如 https://xq.fz86.cn/plugins/suxin-music）',
      viaSource: '',
      trial: false,
      alt: false,
      song: null,
    };
  }

  const pt = pool.byRid(rsrc, rid);
  const track = o.track || siGet(rsrc, rid) || (pt && pt.track) || null;
  const cacheKey = 'xq:' + rsrc + ':' + rid + ':' + q;
  if (o.fresh) {
    cache.delete(cacheKey);
    xqrelay.resetFailover();
  }

  let r;
  try {
    r = await cached(
      cacheKey,
      () => gateRun(() => xqrelay.resolvePlayback({
        source: rsrc,
        rid,
        title: title || (pt && pt.title) || '',
        artist: artist || (pt && pt.artist) || '',
        quality: q,
        maxBitrateKbps: xqrelay.qualityToMaxBitrate(q),
        track,
        allowCrossSource: true,
      })),
      900000, // 15 分钟（远短于小柒音乐默认 2 小时能力令牌 TTL）
      v => !v || !v.ok || !v.url
    );
  } catch (e) {
    r = { err: String((e && e.message) || e) };
  }

  if (r && r.ok && r.url) {
    xqMarkOk(r.node, r.resolvedProvider);
    const via = 'xiaoqi(' + (r.node || 'primary') + '/' + (r.resolvedProvider || 'pool') + ') ' + (r.quality || q);
    steps.push({
      step: '小柒音乐',
      ok: true,
      node: r.node,
      provider: r.resolvedProvider,
      source: r.resolvedSource,
      quality: r.quality,
      fromCache: r.fromCache,
      ms: r.ms,
    });
    const out = {
      code: 200,
      url: r.url,
      headers: r.headers || null,
      message: '',
      viaSource: via,
      resolvedSource: r.resolvedSource,
      resolvedProvider: r.resolvedProvider,
      quality: r.quality || q,
      node: r.node || '',
      trial: false,
      alt: false,
      song: null,
    };
    if (o.debug) {
      out.debug = {
        src: rsrc, rid, quality: q, maxBitrateKbps: xqrelay.qualityToMaxBitrate(q),
        title, artist, xq: xqrelay.publicConfig(), steps, attempts: r.attempts || [],
      };
    }
    return out;
  }

  const errMsg = String((r && r.err) || '小柒音乐未返回可播地址');
  xqMarkBad(errMsg);
  steps.push({ step: '小柒音乐', ok: false, err: errMsg, ms: (r && r.ms) || 0, attempts: (r && r.attempts) || [] });
  const out = {
    code: 500,
    url: '',
    headers: null,
    message: '小柒音乐取链失败：' + errMsg,
    viaSource: '',
    trial: false,
    alt: false,
    song: null,
  };
  if (o.debug) {
    out.debug = {
      src: rsrc, rid, quality: q, maxBitrateKbps: xqrelay.qualityToMaxBitrate(q),
      title, artist, xq: xqrelay.publicConfig(), steps,
    };
  }
  return out;
}

// ---------------------------------------------------------------- 在线有声书（/api/ab/*）

function abQualify(items) {
  const arr = items || [];
  if (arr.some(x => PROG_ALBUM_RE.test(String(x.album || '')) || PROG_ARTIST_RE.test(String(x.artist || '')))) {
    return true;
  }
  if (arr.length >= 3) {
    const withEp = arr.filter(x => PROG_TITLE_RE.test(String(x.title || ''))).length;
    if (withEp * 2 >= arr.length) return true;
  }
  return false;
}

function abGroupBooks(list) {
  const groups = new Map();
  for (const it of list || []) {
    const key = (it.source || 'kw') + '|' + (it.albumId || it.album || it.title || '');
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(it);
  }
  const out = [];
  for (const [key, items] of groups) {
    if (!abQualify(items)) continue;
    const t0 = items[0] || {};
    const alb = String(t0.album || '');
    const seg = alb ? alb.split(/[|｜·]/)[0].trim() : '';
    const m = /《(.+?)》/.exec(String(t0.title || ''));
    const book = seg || (m && m[1]) || String(t0.title || '(未命名)');
    const rest = alb ? alb.split(/[|｜·]/).slice(1).join('·').trim() : '';
    const eps = items.map(x => ({ ep: x.ep || 0, title: x.title, rid: x.rid, duration: x.duration }));
    eps.sort((a, b) => {
      const ea = a.ep > 0, eb = b.ep > 0;
      if (ea !== eb) return ea ? -1 : 1;
      if (a.ep !== b.ep) return a.ep - b.ep;
      return String(a.title).localeCompare(String(b.title), 'zh-Hans-CN', { numeric: true });
    });
    out.push({
      key, book,
      narrator: String(t0.artist || ''),
      albumId: String(t0.albumId || ''),
      source: t0.source || 'kw',
      count: items.length,
      albumRest: rest,
      episodes: eps,
    });
  }
  out.sort((a, b) => b.count - a.count);
  return out;
}

function abNarratorHint(q, books) {
  const s = String(q || '');
  if (!s) return null;
  let best = null;
  for (const b of (books || [])) {
    const n = b.narrator || '';
    if (n && s.indexOf(n) >= 0) {
      if (!best || n.length > best.length) best = n;
    }
  }
  return best;
}

/**
 * 在线有声书初搜：
 *   严格遵守小柒音乐 pageSize <= 50 限制（避免 kuwo/client.go 回退为 20），
 *   并行查原词第 1/2 页及补词「有声」「单播」后去重汇总。
 */
async function abSearchRaw(q, src) {
  const TYPE_WORDS = /有声|单播|听书|评书|评弹|相声|广播剧|声音剧/;
  const queries = TYPE_WORDS.test(q)
    ? [{ q, page: 1 }, { q, page: 2 }]
    : [{ q, page: 1 }, { q, page: 2 }, { q: q + ' 有声', page: 1 }, { q: q + ' 单播', page: 1 }];

  const merged = [];
  const seen = new Set();
  const push = x => {
    const k = (x.source || '') + '|' + (x.rid || '');
    if (!x.rid || seen.has(k)) return;
    seen.add(k);
    merged.push(x);
  };

  if (xqrelay.base()) {
    const rs = await Promise.all(queries.map(item =>
      xqrelay.search({ source: src || 'kw', name: item.q, limit: 50, page: item.page })
        .then(r => (r && r.ok && r.list ? r.list.map(enrichSearchItem) : []))
        .catch(() => [])
    ));
    for (const list of rs) for (const x of list) push(x);
  }

  // 若小柒音乐返回为空且源是 kw，用内置 sdk/kw 兜底搜索
  if (!merged.length && (!src || src === 'kw')) {
    const rs = await Promise.all(queries.slice(0, 2).map(item =>
      S.search('kw', item.q, 50, item.page).catch(() => [])
    ));
    for (const list of rs) {
      for (const it of list || []) {
        push(enrichSearchItem(Object.assign({ source: 'kw', via: 'sd' }, it)));
      }
    }
  }
  return merged;
}

/**
 * 顺序分页枚举整本有声书（每页 50 条，遇 hasMore=false 或连续 2 页无目标 albumId 新增即早停）。
 */
async function abEnumerateBook(q2, src, wantAlbumId, fallbackAlbumName) {
  const seen = new Set();
  const list = [];
  const normAlb = a => String(a || '').replace(/\s+/g, '').toLowerCase();
  const wantAlbNorm = normAlb(fallbackAlbumName || '');
  let noNew = 0;

  for (let page = 1; page <= AB_MAX_PAGES && noNew < 2; page++) {
    if (page > 1) await sleep(30);
    const r = await xqrelay.search({ source: src || 'kw', name: q2, limit: 50, page });
    if (!r || !r.ok || !Array.isArray(r.list) || !r.list.length) break;

    let added = 0;
    for (const raw of r.list) {
      const it = enrichSearchItem(raw);
      const matchAlbum = wantAlbumId
        ? String(it.albumId || '') === String(wantAlbumId)
        : (wantAlbNorm && normAlb(it.album) === wantAlbNorm);
      if (!matchAlbum) continue;
      const k = it.source + '|' + it.rid;
      if (seen.has(k)) continue;
      seen.add(k);
      list.push({
        ep: it.ep || 0,
        title: it.title,
        rid: it.rid,
        duration: it.duration,
        artist: it.artist,
        source: it.source || src || 'kw',
      });
      added++;
    }
    if (added === 0) noNew++;
    else noNew = 0;
    if (!r.hasMore) break;
  }

  list.sort((a, b) => (a.ep > 0 ? a.ep : 1e9) - (b.ep > 0 ? b.ep : 1e9)
    || String(a.title).localeCompare(String(b.title), 'zh-Hans-CN', { numeric: true }));
  return list;
}

// ---------------------------------------------------------------- 流式转发与本地文件（保留 v1.2.3 稳定性修复）

const CONNECT_MS = 20000;
const IDLE_MS = 60000;

async function pipeAudio(res, req, upstream, extraHeaders) {
  const range = req.headers.range || '';
  const headers = Object.assign({ 'User-Agent': 'Mozilla/5.0' }, extraHeaders || {});
  delete headers.host; delete headers.Host;
  if (range) headers.Range = range;
  const ac = new AbortController();
  let connectTimer = setTimeout(() => ac.abort(), CONNECT_MS);
  const stopConnectTimer = () => { if (connectTimer) { clearTimeout(connectTimer); connectTimer = null; } };
  try {
    const up = await fetch(upstream, {
      method: req.method === 'HEAD' ? 'HEAD' : 'GET',
      headers, redirect: 'follow', signal: ac.signal,
    });
    stopConnectTimer();
    const h = {
      'Content-Type': up.headers.get('content-type') || 'audio/mpeg',
      'Accept-Ranges': 'bytes',
      'Cache-Control': 'no-cache',
    };
    const len = up.headers.get('content-length');
    if (len) h['Content-Length'] = len;
    const cr = up.headers.get('content-range');
    if (cr) h['Content-Range'] = cr;
    res.writeHead(up.status === 206 ? 206 : (up.ok ? 200 : up.status), h);
    if (req.method === 'HEAD' || !up.body) {
      res.end();
      try { if (up.body) await up.body.cancel(); } catch { /* ignore */ }
      return;
    }

    const src = Readable.fromWeb(up.body);
    let idleTimer = null;
    const stopIdle = () => { if (idleTimer) { clearTimeout(idleTimer); idleTimer = null; } };
    const bump = () => {
      stopIdle();
      idleTimer = setTimeout(() => {
        if (src.isPaused()) { bump(); return; }
        stopIdle();
        console.log('[r1-media] 上游 ' + IDLE_MS + 'ms 无数据，掐断：' + String(upstream).slice(0, 100));
        try { src.destroy(new Error('upstream idle')); } catch { /* ignore */ }
        try { res.destroy(); } catch { /* ignore */ }
      }, IDLE_MS);
    };
    src.on('error', e => {
      stopIdle();
      console.log('[r1-media] 转发流中断（单请求）：' + String((e && e.message) || e).slice(0, 120));
      try { res.destroy(); } catch { /* ignore */ }
    });
    res.on('error', () => { stopIdle(); try { src.destroy(); } catch { /* ignore */ } });
    res.on('close', () => { stopIdle(); try { src.destroy(); } catch { /* ignore */ } });
    src.on('end', stopIdle);
    src.on('data', bump);
    bump();
    src.pipe(res);
  } catch (e) {
    stopConnectTimer();
    try { res.writeHead(502, { 'Content-Type': 'text/plain; charset=utf-8' }); } catch { /* ignore */ }
    try { res.end('转发失败：' + String((e && e.message) || e)); } catch { /* ignore */ }
  }
}

const IMG_MIME = {
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png',
  '.webp': 'image/webp', '.gif': 'image/gif', '.bmp': 'image/bmp',
};
function mimeAny(rel) {
  const e = String(rel || '').toLowerCase().match(/\.[a-z0-9]+$/);
  const ext = e ? e[0] : '';
  return IMG_MIME[ext] || local.mimeOf(rel);
}

function sendLocalFile(res, req, abs, ct) {
  let size = 0;
  try { size = fs.statSync(abs).size; } catch {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    return res.end('读不到这个文件');
  }
  const range = req.headers.range || '';
  let s = 0, e = size - 1, code = 200;
  const m = /bytes=(\d*)-(\d*)/.exec(range);
  if (m) {
    s = m[1] ? parseInt(m[1], 10) : 0;
    e = m[2] ? parseInt(m[2], 10) : size - 1;
    if (!Number.isFinite(s)) s = 0;
    if (!Number.isFinite(e) || e >= size) e = size - 1;
    if (s > e || s >= size) {
      res.writeHead(416, {
        'Content-Type': ct, 'Content-Range': 'bytes */' + size, 'Accept-Ranges': 'bytes',
      });
      return res.end();
    }
    code = 206;
  }
  const h = { 'Content-Type': ct, 'Accept-Ranges': 'bytes', 'Cache-Control': 'no-cache' };
  if (code === 206) {
    h['Content-Range'] = 'bytes ' + s + '-' + e + '/' + size;
    h['Content-Length'] = e - s + 1;
  } else {
    h['Content-Length'] = size;
  }
  res.writeHead(code, h);
  if (req.method === 'HEAD') return res.end();
  const st = fs.createReadStream(abs, code === 206 ? { start: s, end: e } : {});
  st.on('error', () => { try { res.destroy(); } catch { /* ignore */ } });
  res.on('error', () => { try { st.destroy(); } catch { /* ignore */ } });
  res.on('close', () => { try { st.destroy(); } catch { /* ignore */ } });
  st.pipe(res);
}

const send = (res, obj, code = 200, extraHeaders) => {
  const b = Buffer.from(JSON.stringify(obj), 'utf8');
  res.writeHead(code, Object.assign({
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': b.length,
    'Cache-Control': 'no-store',
  }, extraHeaders || {}));
  res.end(b);
};

const readBody = req => new Promise((resolve, reject) => {
  let buf = '';
  req.on('data', c => { buf += c; if (buf.length > 4e6) { req.destroy(); reject(new Error('body too large')); } });
  req.on('end', () => resolve(buf));
  req.on('error', reject);
});

// ---------------------------------------------------------------- HTTP 服务路由

const ADMIN_ONLY_EXACT = new Set([
  '/api/r1key',
  '/api/r1key/reset',
  '/api/xq',
  '/api/xq/selftest',
  '/api/lx',
  '/api/lx/selftest',
  '/api/quality',
  '/api/media',
  '/api/radios',
  '/api/lib',
  '/api/pool',
  '/api/pool/add',
  '/api/pool/load-playlist',
  '/api/probe',
  '/reindex',
  '/api/abl/rescan',
  '/api/radio/stat',
]);

const server = http.createServer(async (req, res) => {
  const u = new URL(req.url, 'http://localhost');
  let rawPath = u.pathname;

  // Docker HEALTHCHECK 专用（免鉴权、零敏感信息）
  if (rawPath === '/healthz') {
    return send(res, { ok: true, ver: MS_VER });
  }

  // 支持 Nginx 透传或剥离 /r1-admin 前缀
  const fwdPrefix = String((req.headers && req.headers['x-forwarded-prefix']) || '').replace(/\/+$/, '');
  if (rawPath === '/r1-admin') {
    res.writeHead(301, { Location: '/r1-admin/' });
    return res.end();
  }
  if (rawPath.startsWith('/r1-admin/')) {
    rawPath = rawPath.slice('/r1-admin'.length) || '/';
    req._adminPrefix = '/r1-admin';
  } else if (fwdPrefix === '/r1-admin') {
    req._adminPrefix = '/r1-admin';
  }

  // 解析 /r1/<r1Key>/... 路径鉴权与前缀剥离
  const adminAuthed = isAdminAuthed(req);
  let r1Authed = false;
  let p = rawPath;

  const rejectR1Auth = () => send(
    res,
    { error: R1_HIDE_UNAUTH ? 'not found' : 'unauthorized: invalid or missing R1 access key' },
    R1_HIDE_UNAUTH ? 404 : 401
  );

  if (rawPath === '/r1' || rawPath.startsWith('/r1/')) {
    const after = rawPath.startsWith('/r1/') ? rawPath.slice(4) : '';
    const slash = after.indexOf('/');
    const seg = slash >= 0 ? after.slice(0, slash) : after;
    const rest = slash >= 0 ? (after.slice(slash) || '/') : '/';
    if (r1KeyEnabled()) {
      if (!seg || !safeEqual(seg, currentR1Key())) return rejectR1Auth();
      r1Authed = true;
      p = rest;
      req._r1Prefix = '/r1/' + seg;
    } else {
      r1Authed = true;
      p = '/' + after;
      req._r1Prefix = '/r1';
    }
  } else if (fwdPrefix === '/r1') {
    const after = rawPath.replace(/^\/+/, '');
    const slash = after.indexOf('/');
    const seg = slash >= 0 ? after.slice(0, slash) : after;
    const rest = slash >= 0 ? (after.slice(slash) || '/') : '/';
    if (r1KeyEnabled()) {
      if (!seg || !safeEqual(seg, currentR1Key())) return rejectR1Auth();
      r1Authed = true;
      p = rest;
      req._r1Prefix = '/r1/' + seg;
    } else {
      r1Authed = true;
      p = rawPath;
      req._r1Prefix = '/r1';
    }
  } else {
    r1Authed = !r1KeyEnabled() || adminAuthed;
  }

  try {
    // 1. Web 管理后台页面（免鉴权返回壳页面，由前端检查 /api/admin/me 决定是否弹出登录层）
    if ((p === '/' || p === '/index.html') && !req._r1Prefix) {
      const b = fs.readFileSync(path.join(WEB, 'index.html'));
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Content-Length': b.length,
        'Cache-Control': 'no-cache',
      });
      return res.end(b);
    }

    // 2. 管理员登录 / 状态 / 登出
    if (p === '/api/admin/me') {
      return send(res, {
        required: adminRequired(),
        loggedIn: adminAuthed,
        ver: MS_VER,
        cloudMode: CLOUD_MODE,
        r1AuthRequired: r1KeyEnabled(),
      });
    }
    if (p === '/api/admin/login' && req.method === 'POST') {
      if (!adminRequired()) return send(res, { ok: true, token: '' });
      const body = await readBody(req).then(JSON.parse).catch(() => ({}));
      const pass = String((body && body.password) || '');
      if (!safeEqual(pass, getAdminPassword())) {
        return send(res, { ok: false, error: '管理员密码错误' }, 401);
      }
      const token = issueAdminToken();
      const secure = requestProto(req) === 'https' ? '; Secure' : '';
      return send(res, { ok: true, token }, 200, {
        'Set-Cookie': 'r1_admin_token=' + encodeURIComponent(token)
          + '; Path=/; HttpOnly; SameSite=Lax; Max-Age=604800' + secure,
      });
    }
    if (p === '/api/admin/logout' && req.method === 'POST') {
      return send(res, { ok: true }, 200, {
        'Set-Cookie': 'r1_admin_token=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0',
      });
    }

    // 3. 管理员专属 API 鉴权拦截
    if (ADMIN_ONLY_EXACT.has(p)) {
      if (!adminAuthed) {
        return send(res, { ok: false, needLogin: true, error: '请先登录管理员后台' }, 401);
      }
    }

    // 4. R1 密钥查看与一键重置
    if (p === '/api/r1key') {
      const urls = r1IndexUrls(req);
      return send(res, {
        ok: true,
        authRequired: r1KeyEnabled(),
        key: currentR1Key(),
        primaryIndexUrl: urls.primaryIndexUrl,
        standbyIndexUrl: urls.standbyIndexUrl,
      });
    }
    if (p === '/api/r1key/reset' && req.method === 'POST') {
      const body = await readBody(req).then(JSON.parse).catch(() => ({}));
      const r = resetR1Key(body && body.key);
      if (!r.ok) return send(res, r, 400);
      const urls = r1IndexUrls(req);
      return send(res, {
        ok: true,
        authRequired: r1KeyEnabled(),
        key: r.key,
        primaryIndexUrl: urls.primaryIndexUrl,
        standbyIndexUrl: urls.standbyIndexUrl,
      });
    }

    // 5. 小柒音乐上游配置与五步自检（保留 /api/lx 与 /api/lx/selftest 兼容别名）
    if (p === '/api/xq/selftest' || p === '/api/lx/selftest') {
      return send(res, await xqSelfTest());
    }
    if (p === '/api/xq' || p === '/api/lx') {
      if (req.method === 'POST') {
        const body = await readBody(req).then(JSON.parse).catch(() => ({}));
        const primaryBase = body.primaryBase !== undefined ? body.primaryBase : body.base;
        const standbyBase = body.standbyBase !== undefined ? body.standbyBase : '';
        try {
          xqrelay.saveConfig({
            primaryBase,
            standbyBase,
            authMode: body.authMode,
            passcode: body.passcode,
            token: body.token,
            username: body.username !== undefined ? body.username : body.user,
            password: body.password,
            clearSecrets: !!body.clearSecrets,
          });
        } catch (e) {
          return send(res, { ok: false, error: '保存小柒音乐配置失败：' + String((e && e.message) || e) }, 500);
        }
        clearUrlCache();
        const cfgPub = xqrelay.publicConfig();
        if (!cfgPub.has) {
          return send(res, { ok: true, config: cfgPub, msg: '已停用小柒音乐上游' });
        }
        const test = await xqSelfTest();
        return send(res, { ok: true, config: cfgPub, test });
      }
      const pub = xqrelay.publicConfig();
      return send(res, Object.assign({
        ver: MS_VER,
        base: pub.primaryBase || pub.standbyBase || '',
        lastOk: xqLast.ok,
        lastBad: xqLast.bad,
        lastBadErr: xqLast.badErr,
        lastProvider: xqLast.provider,
      }, pub));
    }

    // 6. 默认音质 / 曲库开关 / 电台管理 / 曲库池管理
    if (p === '/api/quality') {
      if (req.method === 'POST') {
        const b = await readBody(req).then(JSON.parse).catch(() => ({}));
        const v = setDefQuality(b.default != null ? b.default : b.q);
        return send(res, { ok: true, default: v, maxBitrateKbps: xqrelay.qualityToMaxBitrate(v), list: QALL });
      }
      const cur = defQuality();
      return send(res, { default: cur, maxBitrateKbps: xqrelay.qualityToMaxBitrate(cur), list: QALL });
    }
    if (p === '/api/media') {
      if (req.method === 'POST') {
        const b = await readBody(req).then(JSON.parse).catch(() => ({}));
        return send(res, { ok: true, flags: setMediaFlags(b) });
      }
      return send(res, { flags: mediaFlags(), cloudMode: CLOUD_MODE });
    }
    if (p === '/api/radios') {
      if (req.method === 'POST') {
        const b = await readBody(req).then(JSON.parse).catch(() => ({}));
        const list = Array.isArray(b) ? b : (b.list || []);
        const r = local.saveRadios(list);
        return send(res, r.ok
          ? { ok: true, count: r.count, radios: local.radios() }
          : { ok: false, err: r.err || '写入失败' });
      }
      return send(res, { radios: local.radios() });
    }
    if (p === '/api/lib') {
      const F = mediaFlags();
      const n = clampN(u.searchParams.get('n'), 100);
      const fresh = u.searchParams.get('fresh') === '1';
      const [locals, poolList] = await Promise.all([
        F.local ? local.list().catch(() => []) : [],
        F.online ? pool.get(n, fresh) : [],
      ]);
      const self = selfBase(req);
      const enc = f => String(f).split('/').map(encodeURIComponent).join('/');
      return send(res, {
        updatedAt: new Date().toISOString(),
        cloudMode: CLOUD_MODE,
        off: { local: !F.local, online: !F.online, radio: !F.radio },
        counts: {
          local: locals.length,
          online: poolList.length,
          radio: F.radio ? local.radios().length : 0,
        },
        local: locals.map(t => ({
          src: 'local', title: t.title, artist: t.artist, album: t.album,
          file: 'm/' + t.file, url: self + '/m/' + enc(t.file),
        })),
        online: poolList.map(t => ({
          src: 'online', title: t.title, artist: t.artist, album: t.album,
          source: t.source, rid: t.rid,
          file: lazyFile(t), url: lazyUrl(self, t),
        })),
        radios: F.radio
          ? local.radios().map(r => ({
            src: 'radio', name: r.name, title: r.name,
            url: RADIO_PROXY ? radioUrl(self, r.url) : r.url,
          }))
          : [],
      });
    }
    if (p === '/api/pool') {
      const n = clampN(u.searchParams.get('n'), 100);
      const list = await pool.get(n, u.searchParams.get('fresh') === '1');
      return send(res, { total: list.length, poolSize: pool.size(), list });
    }
    if (p === '/api/pool/add' && req.method === 'POST') {
      const body = await readBody(req).then(JSON.parse).catch(() => ({}));
      const items = Array.isArray(body.items) ? body.items : [body];
      return send(res, pool.add(items));
    }
    if (p === '/api/pool/load-playlist' && req.method === 'POST') {
      const body = await readBody(req).then(JSON.parse).catch(() => ({}));
      const r = await charts.resolvePlaylist({
        q: body.q || body.name || '',
        source: body.source || '',
        id: body.id || body.bangId || '',
        kind: body.kind || '',
        name: body.name || '',
        n: Math.min(Math.max(parseInt(body.n, 10) || 100, 1), 100),
        fresh: !!body.fresh,
      });
      if (!r || !r.ok || !r.list || !r.list.length) {
        return send(res, { ok: false, error: (r && r.err) || '歌单/榜单加载失败' }, 404);
      }
      const rep = pool.replace(r.list, r.name);
      return send(res, Object.assign({
        name: r.name,
        source: r.source,
        id: r.id,
        kind: r.kind,
      }, rep));
    }
    if (p === '/api/probe') {
      const target = u.searchParams.get('u') || '';
      if (!target) return send(res, { error: '缺少 u 参数' }, 400);
      const t0 = Date.now();
      const pr = await probeUrl(target);
      return send(res, Object.assign({ url: target, ms: Date.now() - t0 }, pr));
    }
    if (p === '/reindex') {
      local.reindex();
      const l = await local.list().catch(() => []);
      return send(res, { ok: true, tracks: l.length, radios: local.radios().length });
    }
    if (p === '/api/abl/rescan') {
      ablocal.scan();
      const r = ablocal.books('');
      return send(res, { ok: true, total: r.total, at: r.at, dir: r.dir });
    }
    if (p === '/api/radio/stat') {
      return send(res, { ok: true, stats: radioproxy.stats(), warm: radioproxy.warmInfo() });
    }

    // 7. 以下全部为 R1 消费侧接口：必须通过路径密钥或管理员会话鉴权
    if (!r1Authed) return rejectR1Auth();

    if (p === '/api/sources') {
      return send(res, {
        list: [
          { id: 'wy', name: '网易云' },
          { id: 'tx', name: 'QQ音乐' },
          { id: 'kw', name: '酷我' },
          { id: 'kg', name: '酷狗' },
          { id: 'mg', name: '咪咕' },
          { id: 'qs', name: '汽水' },
        ],
      });
    }

    if (p === '/api/search') {
      const q = u.searchParams.get('q') || u.searchParams.get('k') || '';
      if (!q) return send(res, { total: 0, list: [], errors: [] });
      const rawN = parseInt(u.searchParams.get('n') || '30', 10) || 30;
      const n = Math.min(Math.max(rawN, 1), 50);
      const page = parseInt(u.searchParams.get('page') || '1', 10) || 1;
      const srcParam = (u.searchParams.get('source') || 'all').trim();
      const wantKind = (u.searchParams.get('kind') || '').trim();
      const noChart = u.searchParams.get('nochart') === '1';
      const self = selfBase(req);

      // 智能榜单/歌单意图识别：如「酷狗热歌榜」「网易云飙升榜」「汽水热歌榜」直接返回实时榜单曲目
      if (!noChart && !wantKind && page === 1) {
        const matched = await charts.matchQuery(q, srcParam, true).catch(() => null);
        if (matched) {
          const chartN = Math.min(Math.max(rawN, 50), 100);
          const pr = await charts.resolvePlaylist({
            kind: matched.kind,
            source: matched.source,
            id: matched.id,
            name: matched.name,
            n: chartN,
          }).catch(() => null);
          if (pr && pr.ok && pr.list && pr.list.length) {
            const list = pr.list.map(x => {
              const e = enrichSearchItem(x);
              return Object.assign({}, e, {
                img: externalCoverUrl(self, e.img),
                url: lazyUrl(self, e),
              });
            });
            return send(res, {
              total: list.length,
              list,
              errors: [],
              matchedPlaylist: {
                kind: pr.kind,
                source: pr.source,
                platformName: pr.platformName,
                id: pr.id,
                name: pr.name,
                update: pr.update || '',
              },
            });
          }
        }
      }

      const key = 's:' + srcParam + ':' + q + ':' + n + ':' + page + ':' + wantKind;
      const out = await cached(key, async () => {
        const xq = await xqSearchAll(q, n, srcParam, page);
        if (xq.length) return { list: xq, errors: [] };
        if (srcParam === 'all') return S.searchAll(q, n, page);
        const only = srcParam.split(',').map(s => s.trim()).filter(Boolean);
        if (only.length === 1 && S.ids().includes(only[0])) {
          return { list: await S.search(only[0], q, n, page), errors: [] };
        }
        return { list: [], errors: [] };
      }, 300000, hasList);

      const raws = wantKind
        ? (out.list || []).filter(x =>
            (x.kind || detectKind(String(x.title || ''), String(x.album || ''), String(x.artist || ''))) === wantKind)
        : (mediaFlags().audiobook
            ? (out.list || [])
            : (out.list || []).filter(x =>
                (x.kind || detectKind(String(x.title || ''), String(x.album || ''), String(x.artist || ''))) !== 'program'));

      const list = raws.map(x => Object.assign({}, x, {
        img: externalCoverUrl(self, x.img),
        url: x.url || lazyUrl(self, x),
      }));
      return send(res, { total: list.length, list, errors: out.errors || [] });
    }

    // 6 平台榜单目录 + 会员云端歌单（V3.0.0）
    if (p === '/api/playlists') {
      const src = (u.searchParams.get('source') || 'all').trim().toLowerCase();
      const fresh = u.searchParams.get('fresh') === '1';
      const self = selfBase(req);
      const cat = await charts.getCatalog(src, fresh);
      return send(res, {
        ok: true,
        platforms: cat.platforms,
        featured: cat.featured,
        boards: cat.boards.map(b => Object.assign({}, b, {
          coverUrl: externalCoverUrl(self, b.coverUrl),
        })),
        userPlaylists: (cat.userPlaylists || []).map(pl => Object.assign({}, pl, {
          coverUrl: externalCoverUrl(self, pl.coverUrl),
        })),
      });
    }

    // 6 平台精选歌单广场（V3.0.0）
    if (p === '/api/songlists') {
      const src = (u.searchParams.get('source') || 'all').trim().toLowerCase();
      const tagId = (u.searchParams.get('tagId') || '').trim();
      const page = parseInt(u.searchParams.get('page') || '1', 10) || 1;
      const self = selfBase(req);
      const list = xqrelay.base() ? await xqrelay.getSongLists(src, tagId, page).catch(() => []) : [];
      return send(res, {
        ok: true,
        source: src,
        page,
        total: list.length,
        list: list.map(it => Object.assign({}, it, { coverUrl: externalCoverUrl(self, it.coverUrl) })),
      });
    }

    // 榜单 / 云端歌单 / 精选歌单曲目解析（供语音 play_playlist 与 :8080 网页预览共用）
    if (p === '/api/playlist') {
      const q = (u.searchParams.get('q') || u.searchParams.get('name') || '').trim();
      const src = (u.searchParams.get('source') || '').trim().toLowerCase();
      const id = (u.searchParams.get('id') || u.searchParams.get('bangId') || '').trim();
      const kind = (u.searchParams.get('kind') || '').trim().toLowerCase();
      const n = Math.min(Math.max(parseInt(u.searchParams.get('n') || '100', 10) || 100, 1), 100);
      const fresh = u.searchParams.get('fresh') === '1';
      const r = await charts.resolvePlaylist({ q, source: src, id, kind, name: q, n, fresh });
      if (!r || !r.ok) {
        return send(res, {
          ok: false,
          error: (r && r.err) || '未找到对应榜单或歌单',
          total: 0,
          list: [],
        }, 404);
      }
      const self = selfBase(req);
      const list = (r.list || []).map(x => {
        const e = enrichSearchItem(x);
        return Object.assign({}, e, {
          img: externalCoverUrl(self, e.img),
          url: lazyUrl(self, e),
        });
      });
      return send(res, {
        ok: true,
        kind: r.kind,
        source: r.source,
        platformName: r.platformName,
        id: r.id,
        name: r.name,
        update: r.update || '',
        total: list.length,
        list,
      });
    }

    if (p === '/api/boards') {
      const cat = await charts.getCatalog(u.searchParams.get('source') || 'all', false);
      return send(res, { list: cat.boards.length ? cat.boards : S.boards() });
    }
    if (p === '/api/board') {
      const id = u.searchParams.get('id') || '93';
      const src = (u.searchParams.get('source') || 'kw').trim().toLowerCase();
      const r = await charts.resolvePlaylist({ kind: 'board', source: src, id, n: 100 });
      const self = selfBase(req);
      const list = (r && r.ok ? r.list : []).map(x => {
        const e = enrichSearchItem(x);
        return Object.assign({}, e, { img: externalCoverUrl(self, e.img), url: lazyUrl(self, e) });
      });
      return send(res, { total: list.length, name: (r && r.name) || '', list });
    }
    if (p === '/api/hot') {
      const list = await cached('hot', async () => {
        const h = await xqrelay.getHotSearch('tx');
        return h.length ? h : S.hotSearch();
      }, 1800000, v => !v || !v.length);
      return send(res, { list });
    }

    if (p === '/api/lyric') {
      const rid = u.searchParams.get('rid') || '';
      const src = u.searchParams.get('source') || '';
      if (!rid) return send(res, { lines: [], lrc: '' });
      const r = await cached('l:' + src + ':' + rid, () => lyricOf(rid, src), 3600000,
        v => !v || !v.lines || !v.lines.length);
      return send(res, r);
    }

    if (p === '/api/lyric/debug') {
      const rid = u.searchParams.get('rid') || '';
      const src = u.searchParams.get('source') || 'kw';
      const track = siGet(src, rid);
      const x = await xqrelay.relayLyric({ source: src, rid, track });
      return send(res, {
        rid,
        source: src,
        xq: x && x.ok ? { lines: x.lines.length, node: x.node, ms: x.ms } : { err: (x && x.err) || 'skip', ms: (x && x.ms) || 0 },
      });
    }

    if (p === '/api/pic') {
      const rid = u.searchParams.get('rid') || '';
      const src = (u.searchParams.get('source') || 'kw').toLowerCase();
      if (!rid) return send(res, { url: null });
      const self = selfBase(req);
      const url = await cached('p:' + src + ':' + rid, async () => {
        const tr = siGet(src, rid) || (pool.byRid(src, rid) && pool.byRid(src, rid).track);
        if (tr && tr.coverUrl) return tr.coverUrl;
        const c = await xqrelay.getTrackCover(src, rid);
        if (c) return c;
        if (src === 'kw') return S.pic(rid).catch(() => null);
        return null;
      }, 3600000, v => !v);
      return send(res, { url: url ? externalCoverUrl(self, url) : null });
    }

    // 仅允许代理已配置的小柒音乐主/备节点的封面（杜绝开放代理 SSRF）
    if (p === '/api/cover') {
      const target = u.searchParams.get('u') || '';
      if (!target) return send(res, { error: 'missing u' }, 400);
      const cfg = xqrelay.getConfig();
      const allowedOrigins = [cfg.primaryBase, cfg.standbyBase]
        .filter(Boolean)
        .map(b => { try { return new URL(b).origin; } catch { return ''; } })
        .filter(Boolean);
      let parsed;
      try { parsed = new URL(target); } catch { return send(res, { error: 'bad url' }, 400); }
      if (!allowedOrigins.includes(parsed.origin)) {
        return send(res, { error: 'forbidden cover origin' }, 403);
      }
      try {
        const r = await fetch(parsed.toString(), { signal: AbortSignal.timeout(10000) });
        if (!r.ok) { res.writeHead(r.status); return res.end(); }
        const buf = Buffer.from(await r.arrayBuffer());
        res.writeHead(200, {
          'Content-Type': r.headers.get('content-type') || 'image/jpeg',
          'Content-Length': buf.length,
          'Cache-Control': 'public, max-age=3600',
        });
        return res.end(buf);
      } catch {
        res.writeHead(502);
        return res.end();
      }
    }

    // /api/url：对外始终返回 R1 可直连的本服务代理播放地址（不泄露内网 host.docker.internal）
    if (p === '/api/url') {
      const rid = u.searchParams.get('rid') || '';
      const src = (u.searchParams.get('source') || 'kw').toLowerCase();
      const title = u.searchParams.get('title') || '';
      const artist = u.searchParams.get('artist') || '';
      const r = await resolveUrl({
        rid,
        source: src,
        q: u.searchParams.get('q') || defQuality(),
        title,
        artist,
        fresh: u.searchParams.get('fresh') === '1',
        debug: u.searchParams.get('debug') === '1',
      });
      if (r.code === 200 && r.url && u.searchParams.get('raw') !== '1') {
        const self = selfBase(req);
        const playable = lazyUrl(self, { source: src, rid, title, artist });
        return send(res, Object.assign({}, r, { url: playable }));
      }
      return send(res, r);
    }

    if (p === '/index.json') {
      const F = mediaFlags();
      const n = clampN(u.searchParams.get('n'), 100);
      const [locals, poolList] = await Promise.all([
        F.local ? local.list().catch(() => []) : [],
        F.online ? pool.get(n, false) : [],
      ]);
      const self = selfBase(req);
      const enc = f => String(f).split('/').map(encodeURIComponent).join('/');
      const tracks = locals.map(t => ({
        src: 'local',
        title: t.title, artist: t.artist, album: t.album,
        file: 'm/' + t.file, url: self + '/m/' + enc(t.file),
      }));
      const online = poolList.map(t => ({
        src: 'online',
        title: t.title, artist: t.artist, album: t.album,
        file: lazyFile(t), url: lazyUrl(self, t),
      }));
      return send(res, {
        base: '',
        source: 'xiaoqi-music',
        updatedAt: new Date().toISOString(),
        onlineFrom: tracks.length,
        localCount: tracks.length,
        onlineCount: online.length,
        radioCount: F.radio ? local.radios().length : 0,
        tracks: tracks.concat(online),
        radios: F.radio ? local.radios().map(r => ({
          src: 'radio', name: r.name,
          url: RADIO_PROXY ? radioUrl(self, r.url) : r.url,
        })) : [],
      });
    }

    if (p === '/online.json') {
      const F = mediaFlags();
      const n = clampN(u.searchParams.get('n'), 100);
      const list = F.online ? await pool.get(n, u.searchParams.get('fresh') === '1') : [];
      const self = selfBase(req);
      return send(res, {
        base: '',
        source: 'xiaoqi-music',
        updatedAt: new Date().toISOString(),
        onlineFrom: 0,
        off: !F.online,
        tracks: list.map(t => ({
          title: t.title, artist: t.artist, album: t.album,
          file: lazyFile(t), url: lazyUrl(self, t),
        })),
        radios: [],
      });
    }

    if (p.startsWith('/radio/')) {
      if (!mediaFlags().radio) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        return res.end('网络电台已关闭');
      }
      const b64 = p.slice(7).replace(/\/+$/, '');
      try {
        radioproxy.serve(b64, req, res, selfBase(req));
      } catch (e) {
        console.error('[radio] ' + e.message);
        try { res.end(); } catch { /* ignore */ }
      }
      return;
    }

    if (p.startsWith('/m/')) {
      if (!mediaFlags().local && !mediaFlags().abLocal) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        return res.end('本地媒体库已关闭');
      }
      let rel = '';
      try { rel = decodeURIComponent(p.slice(3)); } catch { rel = p.slice(3); }
      let abs = local.absOf(rel);
      if (!abs || !fs.existsSync(abs)) abs = ablocal.absOf(rel);
      if (!abs || !fs.existsSync(abs)) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        return res.end('本地曲库里没有这个文件：' + rel);
      }
      return sendLocalFile(res, req, abs, mimeAny(rel));
    }

    if (p.startsWith('/s/')) {
      const i = parseInt(p.slice(3), 10);
      const t = Number.isInteger(i) ? pool.at(i) : null;
      if (!t) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        return res.end('曲库里没有第 ' + i + ' 首');
      }
      const r = await resolveUrl({
        rid: t.rid, source: t.source, title: t.title, artist: t.artist, track: t.track,
        fresh: u.searchParams.get('fresh') === '1',
      });
      if (!r.url) {
        res.writeHead(502, { 'Content-Type': 'text/plain; charset=utf-8' });
        return res.end('取链失败：' + (r.message || '未知原因'));
      }
      console.log('[r1-media] /s/' + i + ' ' + t.title + ' — ' + t.artist + ' [' + r.viaSource + ']');
      return pipeAudio(res, req, r.url, r.headers);
    }

    if (p === '/r/ping') return send(res, { ok: true, lazy: true, v: 2 });

    if (p.startsWith('/r/')) {
      const seg = p.slice(3).split('/').filter(Boolean);
      const src = seg[0] || 'kw';
      const rid = seg[1] || '';
      if (!rid) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        return res.end('缺少 rid：/r/<source>/<rid>');
      }
      const pt = pool.byRid(src, rid);
      const title = u.searchParams.get('title') || (pt && pt.title) || '';
      const artist = u.searchParams.get('artist') || (pt && pt.artist) || '';
      const t0 = Date.now();
      const r = await resolveUrl({
        rid, source: src, title, artist, track: pt && pt.track,
        fresh: u.searchParams.get('fresh') === '1',
      });
      if (!r.url) {
        console.log('[r1-media] /r/' + src + '/' + rid + ' 取链失败：'
          + (r.message || '未知原因') + ' ' + (Date.now() - t0) + 'ms');
        res.writeHead(502, { 'Content-Type': 'text/plain; charset=utf-8' });
        return res.end('取链失败：' + (r.message || '未知原因'));
      }
      console.log('[r1-media] /r/' + src + '/' + rid + ' ' + title + ' — ' + artist
        + ' [' + r.viaSource + '] ' + (Date.now() - t0) + 'ms');
      return pipeAudio(res, req, r.url, r.headers);
    }

    // 本地有声书接口（云端模式默认 off:true，R1 WebSrv.java 原生兼容）
    if (p === '/api/abl/books') {
      if (!mediaFlags().abLocal) return send(res, { off: true, total: 0, books: [] });
      const r = ablocal.books(u.searchParams.get('q') || '');
      const self = selfBase(req);
      const ab = c => (c && c.charAt(0) === '/' ? self + c : c);
      for (const b of (r.books || [])) {
        b.cover = ab(b.cover);
        for (const sb of (b.subs || [])) sb.cover = ab(sb.cover);
      }
      return send(res, r);
    }
    if (p === '/api/abl/eps') {
      if (!mediaFlags().abLocal) return send(res, { off: true, error: '本地有声书库已关闭', episodes: [], total: 0 });
      const r = ablocal.episodes(u.searchParams.get('id') || '', {
        q: u.searchParams.get('q') || '',
        page: u.searchParams.get('page') || 1,
        size: u.searchParams.get('size') || 100,
        ep: u.searchParams.get('ep') || 0,
      });
      if (!r.error) {
        const self = selfBase(req);
        r.episodes = (r.episodes || []).map(e => Object.assign({}, e, { url: self + e.url }));
      }
      return send(res, r, r.error ? 404 : 200);
    }
    if (p === '/api/abl/pos') {
      let b = {};
      if (req.method === 'POST') b = await readBody(req).then(JSON.parse).catch(() => ({}));
      else b = { id: u.searchParams.get('id'), ep: u.searchParams.get('ep'),
                 pos: u.searchParams.get('pos'), title: u.searchParams.get('title') };
      return send(res, ablocal.setPos(b.id, b.ep, b.pos, b.title));
    }
    if (p === '/api/abl/pos/clear') {
      const b = await readBody(req).then(JSON.parse).catch(() => ({}));
      return send(res, ablocal.clearPos(b.id || ''));
    }

    // 在线有声书（/api/ab/search & /api/ab/episodes）
    if (p === '/api/ab/search') {
      const q = u.searchParams.get('q') || '';
      if (!q) return send(res, { books: [] });
      const src = (u.searchParams.get('source') || 'kw').trim();
      const raws = await cached('ab:' + src + ':' + q, () => abSearchRaw(q, src), 300000, a => !a || !a.length);
      const rawBooks = abGroupBooks(raws || []);
      const nhS = abNarratorHint(q, rawBooks);
      const books = rawBooks.sort((a, b) => {
        const ma = nhS && (a.narrator || '').indexOf(nhS) >= 0 ? 1 : 0;
        const mb = nhS && (b.narrator || '').indexOf(nhS) >= 0 ? 1 : 0;
        if (ma !== mb) return mb - ma;
        return b.count - a.count;
      }).map(b => ({
        book: b.book, narrator: b.narrator, albumId: b.albumId, source: b.source,
        count: b.count, preview: b.episodes.slice(0, 3).map(e => e.title),
      }));
      return send(res, { books });
    }
    if (p === '/api/ab/episodes') {
      const q = (u.searchParams.get('q') || '').trim();
      const wantAlbum = (u.searchParams.get('albumId') || '').trim();
      const src = (u.searchParams.get('source') || 'kw').trim();
      const page = Math.max(parseInt(u.searchParams.get('page') || '1', 10) || 1, 1);
      const size = Math.min(Math.max(parseInt(u.searchParams.get('size') || '50', 10) || 50, 10), 200);
      const ep0 = Math.max(parseInt(u.searchParams.get('ep') || '0', 10) || 0, 0);
      if (!q && !wantAlbum) return send(res, { error: '缺 q 或 albumId' }, 400);

      const full = await cached('abf:' + src + ':' + (wantAlbum || q), async () => {
        const q1 = q || wantAlbum;
        const base = await abSearchRaw(q1, src);
        const books0 = abGroupBooks(base || []);
        const nh = abNarratorHint(q1, books0);
        const g0 = wantAlbum ? books0.find(x => x.albumId === wantAlbum)
          : (nh ? books0.find(x => (x.narrator || '').indexOf(nh) >= 0) || books0[0] : books0[0]);
        if (!g0) return null;
        const q2 = ((g0.narrator || '') + ' ' + g0.book).trim() || g0.book || q1;
        let list = xqrelay.base() ? await abEnumerateBook(q2, g0.source || src, g0.albumId, g0.book) : [];
        if (!list.length && g0.episodes && g0.episodes.length) {
          list = g0.episodes.map(e => ({
            ep: e.ep || 0, title: e.title, rid: e.rid, duration: e.duration || '',
            artist: g0.narrator, source: g0.source || src || 'kw',
          }));
        }
        return {
          book: g0.book, narrator: g0.narrator, albumId: g0.albumId,
          source: g0.source || src, total: list.length, list,
        };
      }, 300000, a => !a || !a.list || !a.list.length);

      if (!full) return send(res, { error: '没找到这本书' }, 404);
      const total = full.list.length;
      let pg = page;
      if (ep0 > 0) {
        let idx = -1;
        for (let i2 = 0; i2 < total; i2++) { if (full.list[i2].ep >= ep0) { idx = i2; break; } }
        if (idx < 0) idx = total - 1;
        pg = Math.floor(idx / size) + 1;
      }
      pg = Math.min(pg, Math.max(1, Math.ceil(total / size)));
      const start = (pg - 1) * size;
      const slice = full.list.slice(start, start + size);
      const self = selfBase(req);
      const episodes = slice.map(e => {
        const t = { title: e.title, artist: full.narrator, source: full.source, rid: e.rid };
        return {
          ep: e.ep, title: e.title, artist: full.narrator,
          source: full.source, rid: e.rid, duration: e.duration, url: lazyUrl(self, t),
        };
      });
      return send(res, {
        book: full.book, narrator: full.narrator, albumId: full.albumId,
        source: full.source, total, page: pg, size,
        hasMore: start + size < total, episodes,
      });
    }

    if (p === '/api/health') {
      const pub = xqrelay.publicConfig();
      const F = mediaFlags();
      return send(res, {
        ok: true,
        ver: MS_VER,
        cloudMode: CLOUD_MODE,
        r1AuthRequired: r1KeyEnabled(),
        searchSources: XQ_SRCS,
        xiaoqi: pub,
        xqLastOk: xqLast.ok,
        xqLastBad: xqLast.bad,
        quality: defQuality(),
        maxBitrateKbps: xqrelay.qualityToMaxBitrate(defQuality()),
        qualityList: QALL,
        media: F,
        abl: F.abLocal
          ? (() => { try { const r = ablocal.books(''); return { on: true, dir: r.dir, books: r.total, at: r.at }; } catch (e) { return { err: String(e && e.message || e) }; } })()
          : { on: false, books: 0 },
        localCount: F.local ? (await local.list().catch(() => [])).length : 0,
      });
    }

    return send(res, { error: 'not found' }, 404);
  } catch (e) {
    return send(res, { error: String((e && e.message) || e) }, 500);
  }
});

server.on('error', e => {
  if (e && e.code === 'EADDRINUSE') {
    console.error('\n[r1-media] 启动失败：端口 ' + PORT + ' 已被占用。\n');
    process.exit(1);
  }
  throw e;
});

server.listen(PORT, HOST, () => {
  const addr = server.address();
  const actualPort = (addr && typeof addr === 'object') ? addr.port : PORT;
  const pub = xqrelay.publicConfig();
  console.log('[r1-media] v' + MS_VER + ' running on http://' + HOST + ':' + actualPort
    + ' (cloud=' + CLOUD_MODE + ', r1Auth=' + r1KeyEnabled() + ', adminAuth=' + adminRequired()
    + ', quality=' + defQuality() + ', xqPrimary=' + (pub.primaryBase || '未配置')
    + ', xqStandby=' + (pub.standbyBase || '无') + ')');
});
