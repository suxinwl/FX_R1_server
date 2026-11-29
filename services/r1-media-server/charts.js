'use strict';
/**
 * charts.js —— 小柒音乐 6 平台榜单与云端歌单目录 / 语义匹配 / 曲目解析引擎（V3.0.0）
 *
 * 覆盖全部 6 大平台：
 *   wy（网易云）、tx（QQ音乐）、kg（酷狗）、kw（酷我）、mg（咪咕）、qs（汽水）
 * 同时对接会员云端歌单（/api/v1/library/playlists）与平台歌单广场（/api/v1/discover/songlists）。
 */
const xqrelay = require('./xqrelay');
const S = require('./sdk/sources');

const PLATFORMS = xqrelay.PLATFORMS || ['wy', 'tx', 'kg', 'kw', 'mg', 'qs'];
const PLATFORM_NAMES = xqrelay.PLATFORM_NAMES || {
  wy: '网易云',
  tx: 'QQ音乐',
  kg: '酷狗',
  kw: '酷我',
  mg: '咪咕',
  qs: '汽水',
};

/** 6 平台官方核心榜单静态兜底表（上游某平台临时超时时仍可被语音/网页命中） */
const STATIC_BOARDS = [
  // 网易云 wy
  { source: 'wy', id: '19723756', bangId: '19723756', name: '网易云飙升榜', update: '每日更新' },
  { source: 'wy', id: '3778678', bangId: '3778678', name: '网易云热歌榜', update: '每周四更新' },
  { source: 'wy', id: '3779629', bangId: '3779629', name: '网易云新歌榜', update: '每日更新' },
  { source: 'wy', id: '2884035', bangId: '2884035', name: '网易云原创榜', update: '每周四更新' },
  { source: 'wy', id: '2250011882', bangId: '2250011882', name: '抖音排行榜', update: '每日更新' },
  { source: 'wy', id: '7785066739', bangId: '7785066739', name: '黑胶VIP热歌榜', update: '每日更新' },
  { source: 'wy', id: '991319590', bangId: '991319590', name: '网易云中文说唱榜', update: '每日更新' },
  { source: 'wy', id: '1978921795', bangId: '1978921795', name: '网易云电音榜', update: '每周五更新' },
  { source: 'wy', id: '71385702', bangId: '71385702', name: '网易云ACG榜', update: '每周四更新' },
  { source: 'wy', id: '5059642708', bangId: '5059642708', name: '网易云国风榜', update: '每日更新' },
  { source: 'wy', id: '5059633707', bangId: '5059633707', name: '网易云摇滚榜', update: '每日更新' },
  { source: 'wy', id: '5059661515', bangId: '5059661515', name: '网易云民谣榜', update: '每日更新' },
  { source: 'wy', id: '2809513713', bangId: '2809513713', name: '云音乐欧美热歌榜', update: '每日更新' },
  { source: 'wy', id: '21845217', bangId: '21845217', name: 'KTV唛榜', update: '每周更新' },
  // QQ音乐 tx
  { source: 'tx', id: '26', bangId: '26', name: 'QQ热歌榜', update: '每日更新' },
  { source: 'tx', id: '62', bangId: '62', name: 'QQ飙升榜', update: '每日更新' },
  { source: 'tx', id: '27', bangId: '27', name: 'QQ新歌榜', update: '每日更新' },
  { source: 'tx', id: '4', bangId: '4', name: '流行指数榜', update: '每日更新' },
  { source: 'tx', id: '60', bangId: '60', name: 'QQ抖音排行榜', update: '每日更新' },
  { source: 'tx', id: '67', bangId: '67', name: '听歌识曲榜', update: '每日更新' },
  { source: 'tx', id: '5', bangId: '5', name: '内地榜', update: '每周更新' },
  { source: 'tx', id: '59', bangId: '59', name: '香港地区榜', update: '每周更新' },
  // 酷狗 kg
  { source: 'kg', id: '8888', bangId: '8888', name: '酷狗TOP500', update: '每日更新' },
  { source: 'kg', id: '52144', bangId: '52144', name: '酷狗抖音热歌榜', update: '每日更新' },
  { source: 'kg', id: '6666', bangId: '6666', name: '酷狗飙升榜', update: '每日更新' },
  { source: 'kg', id: '74534', bangId: '74534', name: '酷狗新歌榜', update: '每日更新' },
  { source: 'kg', id: '31308', bangId: '31308', name: '酷狗内地榜', update: '每日更新' },
  { source: 'kg', id: '100530', bangId: '100530', name: '视频号热歌榜', update: '每日更新' },
  { source: 'kg', id: '85897', bangId: '85897', name: '国潮音乐榜', update: '每周更新' },
  { source: 'kg', id: '51341', bangId: '51341', name: '酷狗民谣榜', update: '每周更新' },
  // 酷我 kw
  { source: 'kw', id: '16', bangId: '16', name: '酷我热歌榜', update: '每日更新' },
  { source: 'kw', id: '93', bangId: '93', name: '酷我飙升榜', update: '每日更新' },
  { source: 'kw', id: '17', bangId: '17', name: '酷我新歌榜', update: '每日更新' },
  { source: 'kw', id: '158', bangId: '158', name: '抖音热歌榜', update: '每日更新' },
  { source: 'kw', id: '278', bangId: '278', name: '快手热歌榜', update: '每日更新' },
  { source: 'kw', id: '145', bangId: '145', name: '怀旧金曲榜', update: '每日更新' },
  { source: 'kw', id: '176', bangId: '176', name: 'DJ嗨歌榜', update: '每周更新' },
  { source: 'kw', id: '64', bangId: '64', name: '影视金曲榜', update: '每周更新' },
  // 咪咕 mg
  { source: 'mg', id: '27186466', bangId: '27186466', name: '咪咕尖叫热歌榜', update: '每日更新' },
  { source: 'mg', id: '27553319', bangId: '27553319', name: '咪咕尖叫新歌榜', update: '每日更新' },
  { source: 'mg', id: '27553408', bangId: '27553408', name: '咪咕尖叫原创榜', update: '每周更新' },
  { source: 'mg', id: '23603703', bangId: '23603703', name: '咪咕音乐榜', update: '每日更新' },
  { source: 'mg', id: '23603721', bangId: '23603721', name: '咪咕影视榜', update: '每周更新' },
  { source: 'mg', id: '23603926', bangId: '23603926', name: '咪咕港台榜', update: '每周更新' },
  // 汽水 qs
  { source: 'qs', id: 'qs_hot', bangId: 'qs_hot', name: '汽水热歌榜', update: '每日更新' },
];

/** 首页高频一键播放精选榜单（涵盖全部 6 平台） */
const FEATURED_BOARDS = [
  { source: 'kg', id: '8888', name: '酷狗热歌榜', sub: '酷狗TOP500' },
  { source: 'kg', id: '52144', name: '酷狗抖音热歌榜', sub: '酷狗' },
  { source: 'wy', id: '19723756', name: '网易云飙升榜', sub: '网易云' },
  { source: 'wy', id: '3778678', name: '网易云热歌榜', sub: '网易云' },
  { source: 'tx', id: '26', name: 'QQ热歌榜', sub: 'QQ音乐' },
  { source: 'tx', id: '62', name: 'QQ飙升榜', sub: 'QQ音乐' },
  { source: 'qs', id: 'qs_hot', name: '汽水热歌榜', sub: '汽水音乐' },
  { source: 'kw', id: '158', name: '抖音热歌榜', sub: '酷我' },
  { source: 'kw', id: '145', name: '怀旧金曲榜', sub: '酷我' },
  { source: 'mg', id: '27186466', name: '咪咕尖叫热歌榜', sub: '咪咕' },
];

/** 常见中文语音/口语别名映射（键均已归一化为小写无空格无标点） */
const ALIAS_RULES = [
  // 酷狗
  { keys: ['酷狗热歌榜', '酷狗热门榜', '酷狗热歌', '酷狗top500', '酷狗500', '酷狗排行榜', '酷狗音乐热歌榜'], source: 'kg', id: '8888', name: '酷狗TOP500' },
  { keys: ['酷狗抖音热歌榜', '酷狗抖音榜', '酷狗抖音'], source: 'kg', id: '52144', name: '酷狗抖音热歌榜' },
  { keys: ['酷狗飙升榜', '酷狗音乐飙升榜'], source: 'kg', id: '6666', name: '酷狗飙升榜' },
  { keys: ['酷狗新歌榜', '酷狗音乐新歌榜'], source: 'kg', id: '74534', name: '酷狗新歌榜' },
  { keys: ['酷狗内地榜'], source: 'kg', id: '31308', name: '酷狗内地榜' },
  { keys: ['酷狗民谣榜'], source: 'kg', id: '51341', name: '酷狗民谣榜' },
  { keys: ['视频号热歌榜', '视频号榜'], source: 'kg', id: '100530', name: '视频号热歌榜' },
  { keys: ['国潮音乐榜', '国潮榜'], source: 'kg', id: '85897', name: '国潮音乐榜' },
  // 网易云
  { keys: ['网易云飙升榜', '网易飙升榜', '云音乐飙升榜', '飙升榜'], source: 'wy', id: '19723756', name: '网易云飙升榜' },
  { keys: ['网易云热歌榜', '网易热歌榜', '云音乐热歌榜', '热歌榜'], source: 'wy', id: '3778678', name: '网易云热歌榜' },
  { keys: ['网易云新歌榜', '网易新歌榜', '云音乐新歌榜', '新歌榜'], source: 'wy', id: '3779629', name: '网易云新歌榜' },
  { keys: ['网易云原创榜', '网易原创榜', '云音乐原创榜', '原创榜'], source: 'wy', id: '2884035', name: '网易云原创榜' },
  { keys: ['网易云说唱榜', '中文说唱榜', '说唱榜'], source: 'wy', id: '991319590', name: '网易云中文说唱榜' },
  { keys: ['网易云电音榜', '电音榜'], source: 'wy', id: '1978921795', name: '网易云电音榜' },
  { keys: ['网易云acg榜', 'acg榜', '二次元榜'], source: 'wy', id: '71385702', name: '网易云ACG榜' },
  { keys: ['网易云国风榜', '国风榜'], source: 'wy', id: '5059642708', name: '网易云国风榜' },
  { keys: ['网易云摇滚榜', '摇滚榜'], source: 'wy', id: '5059633707', name: '网易云摇滚榜' },
  { keys: ['网易云民谣榜', '民谣榜'], source: 'wy', id: '5059661515', name: '网易云民谣榜' },
  { keys: ['欧美热歌榜', '欧美榜'], source: 'wy', id: '2809513713', name: '云音乐欧美热歌榜' },
  { keys: ['ktv唛榜', 'ktv榜'], source: 'wy', id: '21845217', name: 'KTV唛榜' },
  { keys: ['黑胶vip热歌榜', '黑胶热歌榜'], source: 'wy', id: '7785066739', name: '黑胶VIP热歌榜' },
  // QQ音乐
  { keys: ['qq热歌榜', 'qq音乐热歌榜', '腾讯热歌榜', 'qq热门榜'], source: 'tx', id: '26', name: 'QQ热歌榜' },
  { keys: ['qq飙升榜', 'qq音乐飙升榜', '腾讯飙升榜'], source: 'tx', id: '62', name: 'QQ飙升榜' },
  { keys: ['qq新歌榜', 'qq音乐新歌榜', '腾讯新歌榜'], source: 'tx', id: '27', name: 'QQ新歌榜' },
  { keys: ['流行指数榜', 'qq流行指数榜', '流行榜'], source: 'tx', id: '4', name: '流行指数榜' },
  { keys: ['qq抖音榜', 'qq抖音排行榜'], source: 'tx', id: '60', name: 'QQ抖音排行榜' },
  { keys: ['听歌识曲榜', '识曲榜'], source: 'tx', id: '67', name: '听歌识曲榜' },
  { keys: ['qq内地榜', '内地榜'], source: 'tx', id: '5', name: '内地榜' },
  { keys: ['香港地区榜', '香港榜', '港台榜'], source: 'tx', id: '59', name: '香港地区榜' },
  // 抖音 / 酷我
  { keys: ['抖音热歌榜', '抖音排行榜', '抖音榜', '抖音热门榜', '抖音神曲榜'], source: 'wy', id: '2250011882', name: '抖音排行榜', fallback: { source: 'kw', id: '158' } },
  { keys: ['酷我热歌榜', '酷我音乐热歌榜'], source: 'kw', id: '16', name: '酷我热歌榜' },
  { keys: ['酷我飙升榜', '酷我音乐飙升榜'], source: 'kw', id: '93', name: '酷我飙升榜' },
  { keys: ['酷我新歌榜', '酷我音乐新歌榜'], source: 'kw', id: '17', name: '酷我新歌榜' },
  { keys: ['快手热歌榜', '快手榜'], source: 'kw', id: '278', name: '快手热歌榜' },
  { keys: ['怀旧金曲榜', '怀旧老歌榜', '经典老歌榜', '老歌榜', '怀旧榜'], source: 'kw', id: '145', name: '怀旧金曲榜' },
  { keys: ['dj嗨歌榜', 'dj榜', '嗨歌榜'], source: 'kw', id: '176', name: 'DJ嗨歌榜' },
  { keys: ['影视金曲榜', '影视榜'], source: 'kw', id: '64', name: '影视金曲榜' },
  // 咪咕
  { keys: ['咪咕热歌榜', '咪咕尖叫热歌榜', '咪咕音乐热歌榜', '咪咕榜'], source: 'mg', id: '27186466', name: '咪咕尖叫热歌榜' },
  { keys: ['咪咕新歌榜', '咪咕尖叫新歌榜'], source: 'mg', id: '27553319', name: '咪咕尖叫新歌榜' },
  { keys: ['咪咕原创榜', '咪咕尖叫原创榜'], source: 'mg', id: '27553408', name: '咪咕尖叫原创榜' },
  { keys: ['咪咕音乐榜'], source: 'mg', id: '23603703', name: '咪咕音乐榜' },
  { keys: ['咪咕影视榜'], source: 'mg', id: '23603721', name: '咪咕影视榜' },
  { keys: ['咪咕港台榜'], source: 'mg', id: '23603926', name: '咪咕港台榜' },
  // 汽水
  { keys: ['汽水热歌榜', '汽水音乐热歌榜', '汽水榜', '汽水热门榜', '汽水排行榜', '汽水音乐榜'], source: 'qs', id: 'qs_hot', name: '汽水热歌榜' },
];

const PLATFORM_HINT_RE = [
  { src: 'wy', re: /网易云|网易|云音乐/i },
  { src: 'tx', re: /qq音乐|qq|腾讯/i },
  { src: 'kg', re: /酷狗/i },
  { src: 'kw', re: /酷我/i },
  { src: 'mg', re: /咪咕/i },
  { src: 'qs', re: /汽水/i },
];

const CHART_SIGNAL_RE = /榜|top\s*500|top500|排行榜|歌单/i;
const USER_PLAYLIST_RE = /^(我的|云端)?(歌单|收藏歌单|喜欢|我喜欢的歌|红心歌单)$/;

function normKey(s) {
  return String(s || '')
    .toLowerCase()
    .replace(/[\s·\-_—–()（）\[\]【】《》「」"'.,，。!！?？:：]/g, '');
}

function stripVoiceFillers(raw) {
  return String(raw || '')
    .trim()
    .replace(/^(请|帮我|给我|我要|我想|来点|来一首|打开|切换|切到|播放|放一下|放个|放点|听一下|听个|听)/, '')
    .replace(/(的歌|里的歌|里面的歌|音乐|歌曲)$/, '')
    .trim();
}

function detectPlatformHint(text, sourceHint) {
  const s = String(sourceHint || '').trim().toLowerCase();
  if (s && s !== 'all' && PLATFORMS.includes(s)) return s;
  for (const p of PLATFORM_HINT_RE) {
    if (p.re.test(text || '')) return p.src;
  }
  return '';
}

// ---------------------------------------------------------------- 目录缓存（30 分钟）

let catalogCache = { ts: 0, boards: null };
const CATALOG_TTL = 30 * 60 * 1000;
const trackCache = new Map(); // key -> { exp, data }
const TRACK_TTL = 15 * 60 * 1000;

function mergeBoards(liveBoards) {
  const out = [];
  const seen = new Set();
  const push = b => {
    if (!b || !b.source || !b.bangId || !b.name) return;
    const k = b.source + ':' + b.bangId;
    if (seen.has(k)) return;
    seen.add(k);
    out.push({
      source: b.source,
      platformName: PLATFORM_NAMES[b.source] || b.source,
      id: String(b.id || b.bangId),
      bangId: String(b.bangId),
      name: String(b.name),
      update: String(b.update || ''),
      coverUrl: String(b.coverUrl || ''),
    });
  };
  for (const b of (liveBoards || [])) push(b);
  for (const b of STATIC_BOARDS) push(b);
  return out;
}

async function getAllBoards(fresh) {
  const now = Date.now();
  if (!fresh && catalogCache.boards && (now - catalogCache.ts) < CATALOG_TTL) {
    return catalogCache.boards;
  }
  let live = [];
  if (xqrelay.base()) {
    live = await xqrelay.getLeaderboards('all').catch(() => []);
  }
  const merged = mergeBoards(live);
  catalogCache = { ts: now, boards: merged };
  return merged;
}

async function getCatalog(source, fresh) {
  const normSrc = String(source || 'all').trim().toLowerCase();
  const [boards, userPlaylists] = await Promise.all([
    getAllBoards(!!fresh),
    xqrelay.base() ? xqrelay.getUserPlaylists().catch(() => []) : Promise.resolve([]),
  ]);
  const filtered = (normSrc && normSrc !== 'all' && PLATFORMS.includes(normSrc))
    ? boards.filter(b => b.source === normSrc)
    : boards;

  return {
    platforms: PLATFORMS.map(id => ({ id, name: PLATFORM_NAMES[id] || id })),
    featured: FEATURED_BOARDS.map(f => ({
      kind: 'board',
      source: f.source,
      platformName: PLATFORM_NAMES[f.source] || f.source,
      id: f.id,
      bangId: f.id,
      name: f.name,
      sub: f.sub,
    })),
    boards: filtered,
    userPlaylists,
  };
}

/**
 * 语义匹配榜单或云端歌单。
 * @param {string} rawQuery  用户输入 / 语音文本
 * @param {string} sourceHint 可选平台限定（wy/tx/kg/kw/mg/qs/all）
 * @param {boolean} explicitOnly true = 用于 /api/search 自动识别（仅在明显像榜单/歌单时拦截）
 */
async function matchQuery(rawQuery, sourceHint, explicitOnly) {
  const cleaned = stripVoiceFillers(rawQuery);
  const nk = normKey(cleaned);
  if (!nk) return null;

  const isSignal = CHART_SIGNAL_RE.test(cleaned) || USER_PLAYLIST_RE.test(nk);

  // 1. 精确别名匹配（无论 explicitOnly 与否，命中别名即直接命中）
  const pHint = detectPlatformHint(cleaned, sourceHint);
  for (const rule of ALIAS_RULES) {
    for (const k of rule.keys) {
      if (nk === normKey(k)) {
        return {
          kind: 'board',
          source: rule.source,
          id: rule.id,
          name: rule.name,
          fallback: rule.fallback || null,
        };
      }
    }
  }

  // 若是 /api/search 自动识别，且既非精确别名又不含「榜/歌单/top500」特征，直接放行普通搜歌
  if (explicitOnly && !isSignal) return null;

  // 2. 会员云端歌单匹配（如「我的歌单」「收藏歌单」或具体云端歌单名）
  if (xqrelay.base()) {
    const wantUser = USER_PLAYLIST_RE.test(nk) || /歌单|收藏|喜欢/.test(cleaned);
    if (wantUser || !explicitOnly) {
      const upls = await xqrelay.getUserPlaylists().catch(() => []);
      if (upls.length) {
        const strippedPl = normKey(cleaned.replace(/^(我的|云端)?(歌单)?/, ''));
        for (const p of upls) {
          const pn = normKey(p.name);
          if (!pn) continue;
          if (pn === nk || (strippedPl && pn === strippedPl)) {
            return { kind: 'user', source: 'cloud', id: p.id, name: p.name };
          }
        }
        if (USER_PLAYLIST_RE.test(nk)) {
          const fav = upls.find(p => p.kind === 'favorite' || /喜欢|收藏/.test(p.name)) || upls[0];
          if (fav) return { kind: 'user', source: 'cloud', id: fav.id, name: fav.name };
        }
        if (wantUser && strippedPl.length >= 2) {
          const sub = upls.find(p => normKey(p.name).includes(strippedPl));
          if (sub) return { kind: 'user', source: 'cloud', id: sub.id, name: sub.name };
        }
      }
    }
  }

  // 3. 别名子串包含（如「请帮我播放酷狗热歌榜的歌」残留）
  for (const rule of ALIAS_RULES) {
    for (const k of rule.keys) {
      const rk = normKey(k);
      if (rk.length >= 3 && (nk.includes(rk) || (!explicitOnly && rk.includes(nk) && nk.length >= 3))) {
        if (!pHint || rule.source === pHint) {
          return {
            kind: 'board',
            source: rule.source,
            id: rule.id,
            name: rule.name,
            fallback: rule.fallback || null,
          };
        }
      }
    }
  }

  // 4. 动态 6 平台榜单目录模糊匹配（支持小柒音乐实时拉回的 6 平台扩展榜单，如汽水/网易场景榜）
  const boards = await getAllBoards(false);
  const candidates = pHint ? boards.filter(b => b.source === pHint) : boards;
  let best = null;
  let bestScore = 0;
  for (const b of candidates) {
    const bn = normKey(b.name);
    if (!bn) continue;
    let score = 0;
    if (bn === nk) score = 100;
    else if (bn.includes(nk) && nk.length >= 2) score = 70 + Math.min(20, nk.length * 3);
    else if (nk.includes(bn) && bn.length >= 3) score = 65 + Math.min(20, bn.length * 2);
    else {
      // 去掉平台名前缀再比对（如「网易云」+「国风」匹配「网易云国风榜」）
      const qCore = nk.replace(/^(网易云|网易|云音乐|qq音乐|qq|腾讯|酷狗|酷我|咪咕|汽水音乐|汽水)/, '');
      const bCore = bn.replace(/^(网易云|网易|云音乐|qq音乐|qq|腾讯|酷狗|酷我|咪咕|汽水音乐|汽水)/, '');
      if (qCore.length >= 2 && bCore.length >= 2) {
        if (bCore === qCore) score = 92;
        else if (bCore.includes(qCore) || qCore.includes(bCore)) score = 60;
      }
    }
    if (pHint && b.source === pHint && score > 0) score += 10;
    if (score > bestScore) {
      bestScore = score;
      best = b;
    }
  }
  if (best && bestScore >= (explicitOnly ? 70 : 60)) {
    return { kind: 'board', source: best.source, id: best.bangId, name: best.name, update: best.update };
  }

  // 5. 若明确指定了平台且含「热歌/飙升/新歌/排行榜」，兜底该平台首榜
  if (pHint && isSignal) {
    const first = boards.find(b => b.source === pHint);
    if (first) return { kind: 'board', source: first.source, id: first.bangId, name: first.name, update: first.update };
  }

  return null;
}

/**
 * 解析榜单 / 云端歌单 / 平台精选歌单的完整曲目列表（15 分钟缓存）。
 */
async function resolvePlaylist(opt) {
  const o = opt || {};
  const wantN = Math.min(Math.max(parseInt(o.n, 10) || 100, 1), 100);
  let kind = String(o.kind || '').trim().toLowerCase();
  let source = String(o.source || '').trim().toLowerCase();
  let id = String(o.id || o.bangId || '').trim();
  let name = String(o.name || '').trim();
  let fallback = null;
  let update = '';

  if (!id && o.q) {
    const matched = await matchQuery(o.q, source, false);
    if (!matched) {
      return { ok: false, err: '未匹配到对应的榜单或歌单：' + String(o.q) };
    }
    kind = matched.kind;
    source = matched.source;
    id = matched.id;
    name = matched.name;
    fallback = matched.fallback || null;
    update = matched.update || '';
  }

  if (!kind) kind = (source === 'cloud' || source === 'user') ? 'user' : 'board';
  if (kind === 'board' && (!source || !id)) {
    return { ok: false, err: '缺少榜单 source 或 id 参数' };
  }

  // 补齐展示名称
  if (kind === 'board' && !name) {
    const all = await getAllBoards(false);
    const hit = all.find(b => b.source === source && b.bangId === id);
    if (hit) {
      name = hit.name;
      update = hit.update || '';
    } else {
      name = (PLATFORM_NAMES[source] || source) + '榜单 #' + id;
    }
  }

  const cacheKey = kind + ':' + source + ':' + id + ':' + wantN;
  const now = Date.now();
  const cachedEnt = !o.fresh && trackCache.get(cacheKey);
  if (cachedEnt && cachedEnt.exp > now) {
    return cachedEnt.data;
  }

  let list = [];
  let resolvedName = name;

  if (kind === 'user') {
    const r = await xqrelay.getUserPlaylistTracks(id);
    if (r && r.ok) {
      list = r.list.slice(0, wantN);
      if (r.name) resolvedName = r.name;
    }
  } else if (kind === 'songlist') {
    const r = await xqrelay.getSongListDetail(source, id, 1);
    if (r && r.ok) {
      list = r.list.slice(0, wantN);
      if (r.name) resolvedName = r.name;
    }
  } else {
    // 官方榜单
    if (xqrelay.base()) {
      list = await xqrelay.getLeaderboardTracks(source, id, 1, wantN).catch(() => []);
      if (!list.length && fallback) {
        const fbList = await xqrelay.getLeaderboardTracks(fallback.source, fallback.id, 1, wantN).catch(() => []);
        if (fbList.length) {
          list = fbList;
          source = fallback.source;
          id = fallback.id;
        }
      }
    }
    // 兜底：若小柒未配且是酷我榜单，退回内置 sdk/kw
    if (!list.length && source === 'kw' && /^\d+$/.test(id)) {
      list = await S.board(Number(id), 1, wantN).catch(() => []);
    }
  }

  if (!list.length) {
    return {
      ok: false,
      kind,
      source,
      id,
      name: resolvedName,
      err: '榜单/歌单暂无曲目或上游暂时不可达',
      list: [],
    };
  }

  const result = {
    ok: true,
    kind,
    source,
    platformName: PLATFORM_NAMES[source] || (kind === 'user' ? '云端歌单' : source),
    id,
    name: resolvedName,
    update,
    total: list.length,
    list,
  };
  trackCache.set(cacheKey, { exp: now + TRACK_TTL, data: result });
  if (trackCache.size > 120) {
    const firstKey = trackCache.keys().next().value;
    if (firstKey) trackCache.delete(firstKey);
  }
  return result;
}

function clearCache() {
  catalogCache = { ts: 0, boards: null };
  trackCache.clear();
}

module.exports = {
  PLATFORMS,
  PLATFORM_NAMES,
  STATIC_BOARDS,
  FEATURED_BOARDS,
  getCatalog,
  matchQuery,
  resolvePlaylist,
  clearCache,
};
