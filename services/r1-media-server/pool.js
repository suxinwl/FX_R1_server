'use strict';
/**
 * pool.js —— 「随机 100 首」在线曲库池（v2.0.0 优先小柒音乐多平台榜单）
 *
 * 设计要点：
 * 1. 优先从小柒音乐（xqrelay）的多平台热门榜单（QQ / 网易云 / 酷我）与热搜聚合，
 *    去重洗牌生成 400 首热歌池；同时保留每条完整 `_track` 元数据（mid/numericId/albumMid），
 *    落盘 files/pool.json，容器重启不丢失。
 * 2. 若小柒音乐暂未配置或不可达，优雅回落到内置酷我榜单 + 热搜（sdk/sources），
 *    上游全挂时保留旧池，绝不把曲库清空。
 * 3. 支持 60s 冷却间隔（FRESH_GAP）：冷却期内点击「换一批」仅在内存池内重洗，
 *    不重复冲击上游接口。
 */
const fs = require('fs');
const path = require('path');
const S = require('./sdk/sources');
const xqrelay = require('./xqrelay');

const FILES_DIR = process.env.FILES_DIR || path.join(__dirname, 'files');
const FILE = process.env.POOL_FILE || path.join(FILES_DIR, 'pool.json');
/** 池容量（洗牌后保留这么多，取用时再截 n 首） */
const CAP = 400;

/** 精选高可播率榜单（覆盖 6 大平台：QQ / 网易云 / 酷狗 / 酷我 / 咪咕 / 汽水） */
const XQ_BOARDS = [
  { source: 'tx', bangId: '26', name: 'QQ热歌榜' },
  { source: 'tx', bangId: '62', name: 'QQ飙升榜' },
  { source: 'wy', bangId: '3778678', name: '网易云热歌榜' },
  { source: 'wy', bangId: '19723756', name: '网易云飙升榜' },
  { source: 'kg', bangId: '8888', name: '酷狗TOP500' },
  { source: 'kg', bangId: '52144', name: '酷狗抖音热歌榜' },
  { source: 'kw', bangId: '16', name: '酷我热歌榜' },
  { source: 'mg', bangId: '27186466', name: '咪咕尖叫热歌榜' },
  { source: 'qs', bangId: 'qs_hot', name: '汽水热歌榜' },
];

/** 去重用：把「歌名+歌手」压成一个可比较的串（忽略空格/括号/标点/大小写） */
const norm = s => String(s || '').replace(/[\s()（）\[\]【】{},，.。!！?？'"]/g, '').toLowerCase();
const keyOf = t => norm(t.title) + '|' + norm(t.artist);

function shuffle(a) {
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    const t = a[i]; a[i] = a[j]; a[j] = t;
  }
  return a;
}

/** 并发受限地跑一组任务（结果按原顺序回填，避免瞬时请求尖峰） */
async function mapLimit(jobs, lim, gap = 0) {
  const out = new Array(jobs.length);
  let idx = 0;
  const ws = [];
  for (let w = 0; w < Math.min(lim, jobs.length); w++) {
    ws.push((async () => {
      if (w && gap) await new Promise(r => setTimeout(r, w * gap));
      for (;;) {
        const i = idx++;
        if (i >= jobs.length) return;
        try {
          out[i] = await jobs[i]();
        } catch {
          out[i] = null;
        }
      }
    })());
  }
  await Promise.all(ws);
  return out;
}

function dedupeAndMap(batches) {
  const seen = new Set();
  const out = [];
  for (const r of batches) {
    if (!r || !Array.isArray(r.list)) continue;
    for (const it of r.list) {
      if (!it || !it.title || !it.rid) continue;
      const k = keyOf(it);
      if (seen.has(k)) continue;
      seen.add(k);
      const row = {
        rid: String(it.rid),
        title: String(it.title),
        artist: String(it.artist || ''),
        album: String(it.album || ''),
        duration: String(it.duration || ''),
        source: String(it.source || 'kw'),
        from: r.tag || '',
      };
      if (it.img) row.img = String(it.img);
      if (it._track) row.track = it._track;
      else if (it.track) row.track = it.track;
      if (it.types) row.types = it.types;
      out.push(row);
    }
  }
  return out;
}

/** 优先通道：从小柒音乐多平台榜单 + 热搜词聚合 */
async function gatherXiaoQi() {
  if (!xqrelay.base()) return [];
  const jobs = XQ_BOARDS.map(b => () =>
    xqrelay.getLeaderboardTracks(b.source, b.bangId, 1)
      .then(list => ({ tag: b.name, list }))
      .catch(() => ({ tag: b.name, list: [] }))
  );
  const hots = await xqrelay.getHotSearch('tx').catch(() => []);
  for (const h of (hots || []).slice(0, 6)) {
    jobs.push(() =>
      xqrelay.search({ source: 'all', name: h, limit: 10, page: 1 })
        .then(r => ({ tag: h, list: (r && r.list) || [] }))
        .catch(() => ({ tag: h, list: [] }))
    );
  }
  const rs = await mapLimit(jobs, 3, 100);
  return dedupeAndMap(rs);
}

/** 兜底通道：内置酷我榜单 + 热搜（仅小柒音乐不可用时启用） */
async function gatherFallback() {
  const jobs = [];
  for (const b of (S.boards() || [])) {
    jobs.push(() => S.board(b.bangid, 1, 40)
      .then(list => ({ tag: b.name, list }))
      .catch(() => ({ tag: b.name, list: [] })));
  }
  const hots = await S.hotSearch().catch(() => []);
  for (const h of (hots || []).slice(0, 8)) {
    jobs.push(() => S.search('kw', h, 8)
      .then(list => ({ tag: h, list }))
      .catch(() => ({ tag: h, list: [] })));
  }
  const rs = await mapLimit(jobs, 4, 120);
  return dedupeAndMap(rs);
}

async function gather() {
  const xqList = await gatherXiaoQi();
  if (xqList.length >= 20) return xqList;
  const fbList = await gatherFallback();
  if (xqList.length) return dedupeAndMap([{ tag: 'xiaoqi', list: xqList }, { tag: 'fallback', list: fbList }]);
  return fbList;
}

let POOL = null;
let building = null;
let lastBuild = 0;
const FRESH_GAP = parseInt(process.env.POOL_FRESH_GAP || '60000', 10);

function loadDisk() {
  try {
    const j = JSON.parse(fs.readFileSync(FILE, 'utf8'));
    if (Array.isArray(j) && j.length) {
      POOL = j;
      try {
        lastBuild = Math.max(lastBuild, fs.statSync(FILE).mtimeMs);
      } catch { /* ignore */ }
    }
  } catch { /* 没有就用空池，触发首次生成 */ }
}
function saveDisk() {
  try {
    fs.mkdirSync(path.dirname(FILE), { recursive: true });
    fs.writeFileSync(FILE, JSON.stringify(POOL));
  } catch { /* 只读环境也能跑 */ }
}

async function build() {
  const all = await gather();
  if (!all.length) return false;
  const idx = shuffle(all.map((_, i) => i)).slice(0, CAP);
  POOL = idx.map(i => all[i]);
  lastBuild = Date.now();
  saveDisk();
  return true;
}

/**
 * 取曲库（前 n 首）。
 * @param {number} n  要几首（默认 100）
 * @param {boolean} fresh  true = 重新洗一批（「换一批」按钮）
 */
async function get(n = 100, fresh = false) {
  if (!POOL) loadDisk();
  const needBuild = !POOL || !POOL.length;
  if (needBuild || (fresh && Date.now() - lastBuild >= FRESH_GAP)) {
    if (!building) {
      building = build()
        .then(okv => okv)
        .catch(() => false)
        .finally(() => { building = null; });
    }
    const okv = await building;
    if (!okv && (!POOL || !POOL.length)) return [];
  } else if (fresh && POOL && POOL.length > 1) {
    // 冷却期内只做本地重洗，不冲击上游接口
    POOL = shuffle(POOL.slice());
    saveDisk();
  }
  return POOL.slice(0, n).map((t, i) => Object.assign({ i }, t));
}

function size() { return (POOL || (loadDisk(), POOL || [])).length; }

function add(items) {
  if (!POOL) loadDisk();
  if (!POOL) POOL = [];
  const seen = new Set(POOL.map(keyOf));
  let added = 0;
  for (const it of (items || [])) {
    if (!it || !it.title || !it.rid) continue;
    const k = keyOf(it);
    if (seen.has(k)) continue;
    seen.add(k);
    const row = {
      rid: String(it.rid),
      title: String(it.title),
      artist: String(it.artist || ''),
      album: String(it.album || ''),
      duration: String(it.duration || ''),
      source: String(it.source || 'kw'),
      from: '手动添加',
    };
    if (it.img) row.img = String(it.img);
    if (it._track) row.track = it._track;
    else if (it.track) row.track = it.track;
    if (it.types) row.types = it.types;
    POOL.push(row);
    added++;
  }
  if (added) saveDisk();
  return { added, total: POOL.length };
}

/** 用指定榜单/歌单曲目整表替换在线默认曲库池并落盘 */
function replace(items, tag) {
  const next = dedupeAndMap([{ tag: tag || '歌单', list: items || [] }]).slice(0, CAP);
  if (!next.length) return { ok: false, total: size(), err: '曲目列表为空' };
  POOL = next;
  lastBuild = Date.now();
  saveDisk();
  return { ok: true, total: POOL.length };
}

function at(i) {
  if (!POOL) loadDisk();
  return (POOL && POOL[i]) || null;
}

function byRid(source, rid) {
  if (!POOL) loadDisk();
  if (!POOL || !rid) return null;
  const r = String(rid);
  const s = String(source || '');
  for (let i = 0; i < POOL.length; i++) {
    const t = POOL[i];
    if (!t) continue;
    if (String(t.rid) === r && (!s || String(t.source || 'kw') === s)) return t;
  }
  return null;
}

module.exports = { get, add, replace, at, byRid, size, CAP, FILE, mapLimit };
