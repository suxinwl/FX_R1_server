'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

const SERVER_JS = path.resolve(__dirname, '..', 'server.js');

// 生成一段 128KB 的伪造 MP3 测试流（供 Range/206 与中途断开测试用）
const MOCK_AUDIO = Buffer.alloc(128 * 1024);
MOCK_AUDIO.write('ID3', 0, 'ascii');
for (let i = 3; i < MOCK_AUDIO.length; i++) MOCK_AUDIO[i] = i % 251;

/**
 * 启动一台模拟的小柒音乐（XiaoQi_Music / suxin-music）服务节点。
 */
function startMockXiaoQi(label) {
  const state = {
    fail502: false,
    searchCalls: [],
    resolveCalls: [],
    lyricCalls: [],
  };

  const abEpisodesPage1 = Array.from({ length: 50 }, (_, i) => ({
    source: 'kw',
    id: 'ab_ep_' + (i + 1),
    mid: 'ab_ep_' + (i + 1),
    name: `道诡异仙 第${i + 1}集 章节${i + 1}`,
    artists: ['方片K'],
    artistText: '方片K',
    album: '道诡异仙 | 精品声音剧',
    albumId: 'ab_888',
    durationSeconds: 600,
    coverUrl: 'https://example.invalid/ab.jpg',
  }));
  const abEpisodesPage2 = Array.from({ length: 15 }, (_, i) => ({
    source: 'kw',
    id: 'ab_ep_' + (51 + i),
    mid: 'ab_ep_' + (51 + i),
    name: `道诡异仙 第${51 + i}集 章节${51 + i}`,
    artists: ['方片K'],
    artistText: '方片K',
    album: '道诡异仙 | 精品声音剧',
    albumId: 'ab_888',
    durationSeconds: 620,
    coverUrl: 'https://example.invalid/ab.jpg',
  }));

  const srv = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://127.0.0.1');
    const p = u.pathname;
    const prefix = '/plugins/suxin-music';
    const sub = p.startsWith(prefix) ? p.slice(prefix.length) : p;

    const json = (obj, code = 200) => {
      const b = Buffer.from(JSON.stringify(obj), 'utf8');
      res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': b.length });
      res.end(b);
    };

    if (sub === '/healthz') {
      if (state.fail502) return json({ error: 'down' }, 502);
      return json({ status: 'ok', node: label });
    }

    if (state.fail502) {
      return json({ code: 1, message: label + ' simulated 502' }, 502);
    }

    if (sub === '/api/v1/config') {
      return json({
        code: 0,
        data: { siteTitle: '小柒音乐-' + label, playerAuthMode: 'open', accessUnlocked: true, defaultQuality: '320k' },
      });
    }

    if (sub === '/api/v1/discover/hot') {
      return json({ code: 0, data: ['晴天', '七里香'] });
    }

    if (sub === '/api/v1/discover/leaderboards') {
      const src = u.searchParams.get('source') || 'tx';
      const bySrc = {
        wy: [{ id: '19723756', name: '云音乐飙升榜', source: 'wy' }, { id: '3778678', name: '云音乐热歌榜', source: 'wy' }],
        tx: [{ id: '26', name: '热歌榜', source: 'tx' }, { id: '62', name: '飙升榜', source: 'tx' }],
        kg: [{ id: '8888', name: '酷狗TOP500', source: 'kg' }, { id: '52144', name: '抖音热歌榜', source: 'kg' }],
        kw: [{ id: '16', name: '酷我热歌榜', source: 'kw' }, { id: '158', name: '抖音热歌榜', source: 'kw' }],
        mg: [{ id: '27553319', name: '尖叫热歌榜', source: 'mg' }],
        qs: [{ id: 'qs_hot', name: '汽水热歌榜', source: 'qs' }],
      };
      return json({ code: 0, data: bySrc[src] || [] });
    }

    if (sub.startsWith('/api/v1/discover/leaderboards/')) {
      const seg = sub.split('/');
      const src = seg[5] || 'tx';
      const bangId = seg[6] || '26';
      const page = parseInt(u.searchParams.get('page') || '1', 10);
      if (page > 1) {
        return json({ code: 0, data: { source: src, bangId, page, pageSize: 20, total: 12, items: [] } });
      }
      const items = Array.from({ length: 12 }, (_, i) => ({
        source: src,
        id: `${src}_${bangId}_${i + 1}`,
        mid: `mid_${src}_${bangId}_${i + 1}`,
        name: `榜单歌曲_${src}_${bangId}_${i + 1}`,
        artists: ['测试歌手'],
        artistText: '测试歌手',
        album: '热门专辑',
        durationSeconds: 240,
        coverUrl: `${prefix}/media/cover?id=${src}_${i + 1}`,
      }));
      return json({ code: 0, data: { source: src, bangId, page: 1, pageSize: 20, total: items.length, items } });
    }

    if (sub === '/api/v1/library/playlists') {
      return json({
        code: 0,
        data: [
          { id: 'up1', name: '深夜开车必听', trackCount: 5 },
        ],
      });
    }

    if (sub === '/api/v1/library/playlists/up1/tracks') {
      const tracks = Array.from({ length: 5 }, (_, i) => ({
        source: 'wy',
        id: `up1_tr_${i + 1}`,
        mid: `up1_mid_${i + 1}`,
        name: `开车金曲_${i + 1}`,
        artists: ['夜行歌手'],
        artistText: '夜行歌手',
        album: '深夜专车',
        durationSeconds: 215,
      }));
      return json({ code: 0, data: { playlist: { id: 'up1', name: '深夜开车必听' }, tracks } });
    }

    if (sub === '/api/v1/search') {
      const q = u.searchParams.get('q') || '';
      const src = u.searchParams.get('source') || 'all';
      const page = parseInt(u.searchParams.get('page') || '1', 10);
      const pageSize = parseInt(u.searchParams.get('pageSize') || '20', 10);
      state.searchCalls.push({ q, src, page, pageSize });

      if (q.includes('道诡异仙')) {
        const items = page === 1 ? abEpisodesPage1 : (page === 2 ? abEpisodesPage2 : []);
        return json({
          code: 0,
          data: {
            source: 'kw', query: q, page, pageSize,
            total: 65, hasMore: page === 1, items,
          },
        });
      }

      const items = [
        {
          source: 'tx',
          id: 'tx_1001',
          numericId: 1001,
          mid: '0039MnYb0qxYhV',
          name: q.includes('备节点') ? '备节点测试曲' : '晴天',
          artists: ['周杰伦'],
          artistText: '周杰伦',
          album: '叶惠美',
          albumMid: '000MkMni19ClKG',
          durationSeconds: 269,
          coverUrl: `${prefix}/media/cover?id=tx_1001`,
          availableQualities: ['flac', '320k', '128k'],
        },
        {
          source: 'wy',
          id: 'wy_2002',
          numericId: 2002,
          mid: 'wy_2002',
          name: '七里香',
          artists: ['周杰伦'],
          artistText: '周杰伦',
          album: '七里香',
          durationSeconds: 299,
          coverUrl: 'https://p1.music.126.net/test.jpg',
          availableQualities: ['320k', '128k'],
        },
      ];
      return json({ code: 0, data: { source: src, query: q, page, pageSize, total: items.length, hasMore: false, items } });
    }

    if (sub === '/api/v1/playback/resolve' && req.method === 'POST') {
      let body = '';
      req.on('data', c => { body += c; });
      req.on('end', () => {
        const parsed = JSON.parse(body || '{}');
        state.resolveCalls.push(parsed);
        const tr = parsed.track || {};
        return json({
          code: 0,
          data: {
            source: tr.source || 'tx',
            trackId: tr.id || 'tx_1001',
            available: true,
            url: 'https://upstream-cdn.example.invalid/audio.mp3',
            proxyUrl: `${prefix}/media/stream/audio.mp3?tk=mock_${label}_${tr.id || 'x'}`,
            quality: parsed.quality || '128k',
            resolvedSource: tr.source || 'tx',
            resolvedProvider: 'oomusic-' + label,
            fromCache: false,
            probeState: 'ok',
            latencyMs: 12,
          },
        });
      });
      return;
    }

    if (sub === '/api/v1/lyrics' && req.method === 'POST') {
      let body = '';
      req.on('data', c => { body += c; });
      req.on('end', () => {
        const parsed = JSON.parse(body || '{}');
        state.lyricCalls.push(parsed);
        return json({
          code: 0,
          data: {
            source: parsed.source || 'tx',
            trackId: parsed.id || '',
            lyric: '[00:12.50]故事的小黄花\n[00:18.00]从出生那年就飘着',
            lines: [
              { timeMs: 12500, text: '故事的小黄花' },
              { timeMs: 18000, text: '从出生那年就飘着' },
            ],
          },
        });
      });
      return;
    }

    if (sub.startsWith('/media/stream/')) {
      const range = req.headers.range || '';
      const m = /bytes=(\d*)-(\d*)/.exec(range);
      if (m) {
        const s = m[1] ? parseInt(m[1], 10) : 0;
        const e = m[2] ? Math.min(parseInt(m[2], 10), MOCK_AUDIO.length - 1) : MOCK_AUDIO.length - 1;
        const slice = MOCK_AUDIO.subarray(s, e + 1);
        res.writeHead(206, {
          'Content-Type': 'audio/mpeg',
          'Accept-Ranges': 'bytes',
          'Content-Range': `bytes ${s}-${e}/${MOCK_AUDIO.length}`,
          'Content-Length': slice.length,
        });
        return res.end(req.method === 'HEAD' ? undefined : slice);
      }
      res.writeHead(200, {
        'Content-Type': 'audio/mpeg',
        'Accept-Ranges': 'bytes',
        'Content-Length': MOCK_AUDIO.length,
      });
      return res.end(req.method === 'HEAD' ? undefined : MOCK_AUDIO);
    }

    if (sub === '/media/cover') {
      const fakeJpg = Buffer.from([0xff, 0xd8, 0xff, 0xd9]);
      res.writeHead(200, { 'Content-Type': 'image/jpeg', 'Content-Length': fakeJpg.length });
      return res.end(fakeJpg);
    }

    return json({ code: 1, message: 'not found: ' + sub }, 404);
  });

  return new Promise(resolve => {
    srv.listen(0, '127.0.0.1', () => {
      const port = srv.address().port;
      resolve({
        server: srv,
        state,
        base: `http://127.0.0.1:${port}/plugins/suxin-music`,
        close: () => new Promise(r => srv.close(r)),
      });
    });
  });
}

function startMediaServer(env) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [SERVER_JS, '--port', '0'], {
      env: Object.assign({}, process.env, env),
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error('server start timeout. logs:\n' + out));
    }, 10000);

    const onData = chunk => {
      out += chunk.toString('utf8');
      const m = /running on http:\/\/[^:]+:(\d+)/.exec(out);
      if (m) {
        clearTimeout(timer);
        resolve({
          child,
          port: parseInt(m[1], 10),
          base: `http://127.0.0.1:${m[1]}`,
          stop: () => new Promise(res => {
            child.once('exit', () => res());
            child.kill();
          }),
        });
      }
    };
    child.stdout.on('data', onData);
    child.stderr.on('data', onData);
    child.once('exit', code => {
      clearTimeout(timer);
      reject(new Error('server exited early code=' + code + '\n' + out));
    });
  });
}

test('FX_R1_server v3.0.0 小柒音乐云端全链路集成测试', async t => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'r1-media-xq-test-'));
  const primary = await startMockXiaoQi('primary');
  const standby = await startMockXiaoQi('standby');

  const INITIAL_KEY = 'r1testkey_2026_cloud_ok';
  const ADMIN_PASS = 'StrongTestPass#2026';

  const ms = await startMediaServer({
    HOST: '127.0.0.1',
    FILES_DIR: tmpDir,
    RADIOS_FILE: path.join(tmpDir, 'radios.json'),
    LOCAL_CACHE: path.join(tmpDir, 'local_cache.json'),
    ABL_CACHE: path.join(tmpDir, 'ab_local.json'),
    ABL_POS: path.join(tmpDir, 'ab_local_pos.json'),
    CLOUD_MODE: '1',
    R1_AUTH_REQUIRED: '1',
    R1_HIDE_UNAUTH: '1',
    R1_ACCESS_KEY: INITIAL_KEY,
    R1_ADMIN_PASSWORD: ADMIN_PASS,
    PUBLIC_BASE: 'http://xq.fz86.cn',
    STANDBY_PUBLIC_BASE: 'http://xq.suxinwl.com',
    XQ_PRIMARY_BASE: primary.base,
    XQ_STANDBY_BASE: standby.base,
    XQ_AUTH_MODE: 'open',
    XQ_FAILOVER_COOLDOWN_MS: '5000',
    DEFAULT_QUALITY: '128k',
    POOL_FRESH_GAP: '0',
  });

  t.after(async () => {
    await ms.stop();
    await primary.close();
    await standby.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  await t.test('1. /healthz 放行与未鉴权路径拦截', async () => {
    const hz = await fetch(ms.base + '/healthz');
    assert.equal(hz.status, 200);
    const hzj = await hz.json();
    assert.equal(hzj.ok, true);
    assert.equal(hzj.ver, '3.0.0');

    const noKey = await fetch(ms.base + '/index.json');
    assert.equal(noKey.status, 404);

    const wrongKey = await fetch(ms.base + '/r1/wrong_key_123/index.json');
    assert.equal(wrongKey.status, 404);

    const noAdmin = await fetch(ms.base + '/api/xq');
    assert.equal(noAdmin.status, 401);
    const noAdminBody = await noAdmin.json();
    assert.equal(noAdminBody.needLogin, true);
  });

  await t.test('2. 路径密钥鉴权与 R1 V2.0.5 协议契约校验', async () => {
    const r = await fetch(`${ms.base}/r1/${INITIAL_KEY}/index.json`, {
      headers: {
        'X-Forwarded-Host': 'xq.fz86.cn',
        'X-Forwarded-Proto': 'http',
      },
    });
    assert.equal(r.status, 200);
    const j = await r.json();
    assert.equal(j.source, 'xiaoqi-music');
    assert.equal(j.localCount, 0);
    assert.ok(j.onlineCount > 0, '在线曲库池应从小柒音乐榜单生成');
    assert.ok(j.tracks[0].url.startsWith(`http://xq.fz86.cn/r1/${INITIAL_KEY}/r/`));
    // 验证 R1 PlayerBridge.java:5037 url.indexOf("/r/") 提取逻辑不受 /r1/ 前缀影响
    const sampleUrl = j.tracks[0].url;
    const pIdx = sampleUrl.indexOf('/r/');
    assert.ok(pIdx > 0);
    assert.ok(sampleUrl.slice(pIdx + 3).startsWith(`${j.tracks[0].file.slice(2)}`));

    const ping = await fetch(`${ms.base}/r1/${INITIAL_KEY}/r/ping`).then(x => x.json());
    assert.equal(ping.ok, true);
    assert.equal(ping.lazy, true);

    const abl = await fetch(`${ms.base}/r1/${INITIAL_KEY}/api/abl/books`).then(x => x.json());
    assert.equal(abl.off, true);
    assert.deepEqual(abl.books, []);
  });

  await t.test('3. 搜索(pageSize<=50)、歌词(ms->s)、封面外链化与 /api/url 防回环泄露', async () => {
    const sr = await fetch(`${ms.base}/r1/${INITIAL_KEY}/api/search?q=${encodeURIComponent('晴天')}&n=100`, {
      headers: { 'X-Forwarded-Host': 'xq.fz86.cn', 'X-Forwarded-Proto': 'http' },
    }).then(x => x.json());
    assert.ok(sr.list.length >= 2);
    // 确认传给小柒音乐的 pageSize 被钳制 <= 50
    const lastSearch = primary.state.searchCalls[primary.state.searchCalls.length - 1];
    assert.ok(lastSearch.pageSize <= 50, 'pageSize 必须 <= 50 避免小柒音乐回退 20');
    // 内部回环封面必须被外链代理重写，绝不泄露 127.0.0.1
    assert.ok(sr.list[0].img.startsWith(`http://xq.fz86.cn/r1/${INITIAL_KEY}/api/cover?u=`));
    assert.ok(sr.list[0].url.startsWith(`http://xq.fz86.cn/r1/${INITIAL_KEY}/r/tx/tx_1001`));

    // 歌词毫秒转秒
    const lyr = await fetch(`${ms.base}/r1/${INITIAL_KEY}/api/lyric?rid=tx_1001&source=tx`).then(x => x.json());
    assert.equal(lyr.lines.length, 2);
    assert.equal(lyr.lines[0].time, 12.5);
    assert.equal(lyr.lines[0].text, '故事的小黄花');

    // /api/url 验证透传 maxBitrateKbps=128、保留完整 mid 且对外返回可直连代理 URL
    const ur = await fetch(
      `${ms.base}/r1/${INITIAL_KEY}/api/url?rid=tx_1001&source=tx&title=${encodeURIComponent('晴天')}&artist=${encodeURIComponent('周杰伦')}`,
      { headers: { 'X-Forwarded-Host': 'xq.fz86.cn', 'X-Forwarded-Proto': 'http' } }
    ).then(x => x.json());
    assert.equal(ur.code, 200);
    assert.ok(ur.url.startsWith(`http://xq.fz86.cn/r1/${INITIAL_KEY}/r/tx/tx_1001`));
    assert.ok(!ur.url.includes('127.0.0.1'), '对外 /api/url 不得泄露本机回环地址');
    const lastResolve = primary.state.resolveCalls[primary.state.resolveCalls.length - 1];
    assert.equal(lastResolve.maxBitrateKbps, 128);
    assert.equal(lastResolve.track.mid, '0039MnYb0qxYhV');
  });

  await t.test('4. /r/<src>/<rid> 音频流转发与 Range/206 支持', async () => {
    const r = await fetch(`${ms.base}/r1/${INITIAL_KEY}/r/tx/tx_1001?title=${encodeURIComponent('晴天')}`, {
      headers: { Range: 'bytes=0-1023' },
    });
    assert.equal(r.status, 206);
    assert.equal(r.headers.get('content-type'), 'audio/mpeg');
    assert.equal(r.headers.get('content-range'), `bytes 0-1023/${MOCK_AUDIO.length}`);
    const buf = Buffer.from(await r.arrayBuffer());
    assert.equal(buf.length, 1024);
    assert.deepEqual(buf, MOCK_AUDIO.subarray(0, 1024));
  });

  await t.test('5. 在线有声书 (/api/ab/search & /api/ab/episodes 分页枚举)', async () => {
    const s = await fetch(`${ms.base}/r1/${INITIAL_KEY}/api/ab/search?q=${encodeURIComponent('道诡异仙')}`).then(x => x.json());
    assert.equal(s.books.length, 1);
    assert.equal(s.books[0].albumId, 'ab_888');
    assert.equal(s.books[0].book, '道诡异仙');

    const ep = await fetch(
      `${ms.base}/r1/${INITIAL_KEY}/api/ab/episodes?albumId=ab_888&q=${encodeURIComponent('道诡异仙')}&page=2&size=30`,
      { headers: { 'X-Forwarded-Host': 'xq.fz86.cn', 'X-Forwarded-Proto': 'http' } }
    ).then(x => x.json());
    assert.equal(ep.total, 65);
    assert.equal(ep.episodes.length, 30);
    assert.equal(ep.episodes[0].ep, 31);
    assert.ok(ep.episodes[0].url.startsWith(`http://xq.fz86.cn/r1/${INITIAL_KEY}/r/kw/ab_ep_31`));
  });

  await t.test('6. 主节点 502 自动故障转移至 5M 备节点', async () => {
    primary.state.fail502 = true;
    const sr = await fetch(`${ms.base}/r1/${INITIAL_KEY}/api/search?q=${encodeURIComponent('备节点')}`).then(x => x.json());
    assert.ok(sr.list.length > 0);
    assert.equal(sr.list[0].title, '备节点测试曲');
    assert.ok(standby.state.searchCalls.length > 0, '应已切到备节点完成搜索');

    const audioRes = await fetch(`${ms.base}/r1/${INITIAL_KEY}/r/wy/wy_2002?title=${encodeURIComponent('七里香')}`, {
      headers: { Range: 'bytes=0-255' },
    });
    assert.equal(audioRes.status, 206);
    assert.ok(standby.state.resolveCalls.length > 0, '应已切到备节点完成取链');
    primary.state.fail502 = false;
  });

  await t.test('7. 管理员登录、五步自检、电台管理、音质切换与一键重置密钥', async () => {
    const badLogin = await fetch(`${ms.base}/r1-admin/api/admin/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: 'wrong' }),
    });
    assert.equal(badLogin.status, 401);

    const goodLogin = await fetch(`${ms.base}/r1-admin/api/admin/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: ADMIN_PASS }),
    });
    assert.equal(goodLogin.status, 200);
    const { token } = await goodLogin.json();
    assert.ok(token);
    const authHdr = { 'X-R1-Admin-Token': token, 'Content-Type': 'application/json' };

    // 五步自检
    const st = await fetch(`${ms.base}/r1-admin/api/xq/selftest`, { headers: authHdr }).then(x => x.json());
    assert.equal(st.ok, true);
    assert.equal(st.steps.length, 5);
    assert.ok(st.steps.every(s => s.ok));

    // 电台保存与消费
    const radSave = await fetch(`${ms.base}/r1-admin/api/radios`, {
      method: 'POST',
      headers: authHdr,
      body: JSON.stringify([{ name: 'Hit FM', url: 'http://lhttp.qtfm.cn/live/339/64k.mp3' }]),
    }).then(x => x.json());
    assert.equal(radSave.ok, true);
    assert.equal(radSave.count, 1);

    // 音质改 192k
    const qRes = await fetch(`${ms.base}/r1-admin/api/quality`, {
      method: 'POST',
      headers: authHdr,
      body: JSON.stringify({ default: '192k' }),
    }).then(x => x.json());
    assert.equal(qRes.default, '192k');
    assert.equal(qRes.maxBitrateKbps, 192);

    // 一键重置 R1 路径密钥：旧密钥立即失效，新密钥立刻可用
    const reset = await fetch(`${ms.base}/r1-admin/api/r1key/reset`, {
      method: 'POST',
      headers: authHdr,
      body: '{}',
    }).then(x => x.json());
    assert.equal(reset.ok, true);
    assert.notEqual(reset.key, INITIAL_KEY);
    assert.equal(reset.primaryIndexUrl, `http://xq.fz86.cn/r1/${reset.key}/index.json`);
    assert.equal(reset.standbyIndexUrl, `http://xq.suxinwl.com/r1/${reset.key}/index.json`);

    const oldTry = await fetch(`${ms.base}/r1/${INITIAL_KEY}/index.json`);
    assert.equal(oldTry.status, 404);

    const newTry = await fetch(`${ms.base}/r1/${reset.key}/index.json`);
    assert.equal(newTry.status, 200);
    const newIdx = await newTry.json();
    assert.equal(newIdx.radios.length, 1);
    assert.equal(newIdx.radios[0].name, 'Hit FM');

    // 8. 封面代理（允许已配小柒源、拦截非法 SSRF 目标）与流中途断连进程保活
    const validCover = await fetch(
      `${ms.base}/r1/${reset.key}/api/cover?u=${encodeURIComponent(primary.base + '/media/cover?id=tx_1001')}`
    );
    assert.equal(validCover.status, 200);
    assert.equal(validCover.headers.get('content-type'), 'image/jpeg');

    const ssrfCover = await fetch(
      `${ms.base}/r1/${reset.key}/api/cover?u=${encodeURIComponent('http://169.254.169.254/latest/meta-data/')}`
    );
    assert.equal(ssrfCover.status, 403);

    // 模拟客户端中途掐断音频流，服务端不得崩退
    const ac = new AbortController();
    const abortPromise = fetch(`${ms.base}/r1/${reset.key}/r/tx/tx_1001?title=${encodeURIComponent('晴天')}`, {
      signal: ac.signal,
    }).then(async r => {
      const reader = r.body.getReader();
      await reader.read();
      ac.abort();
    }).catch(() => {});
    await abortPromise;

    const afterAbort = await fetch(ms.base + '/healthz');
    assert.equal(afterAbort.status, 200);

    // 9. V3.0.0 6平台榜单目录、口语别名匹配（酷狗/网易云/汽水/云端歌单）、/api/search 榜单识别与替换在线池
    const plCat = await fetch(`${ms.base}/r1/${reset.key}/api/playlists`).then(x => x.json());
    assert.equal(plCat.ok, true);
    assert.equal(plCat.platforms.length, 6, '必须包含全部 6 个音乐平台');
    assert.ok(Array.isArray(plCat.boards) && plCat.boards.length >= 6, '应返回 6 平台榜单目录');
    for (const p of ['wy', 'tx', 'kg', 'kw', 'mg', 'qs']) {
      assert.ok(plCat.boards.some(b => b.source === p), `平台 ${p} 应返回榜单`);
    }
    assert.ok(plCat.userPlaylists.some(u => u.name === '深夜开车必听'), '应包含小柒云端自建歌单');

    // 口语匹配：酷狗热歌榜 -> kg:8888
    const kgHot = await fetch(`${ms.base}/r1/${reset.key}/api/playlist?q=${encodeURIComponent('酷狗热歌榜')}&n=30`, {
      headers: { 'X-Forwarded-Host': 'xq.fz86.cn', 'X-Forwarded-Proto': 'http' },
    }).then(x => x.json());
    assert.equal(kgHot.ok, true);
    assert.equal(kgHot.source, 'kg');
    assert.equal(kgHot.id, '8888');
    assert.equal(kgHot.list.length, 12);
    assert.ok(kgHot.list[0].url.startsWith(`http://xq.fz86.cn/r1/${reset.key}/r/kg/`));

    // 口语匹配：网易云飙升榜 -> wy:19723756
    const wyRise = await fetch(`${ms.base}/r1/${reset.key}/api/playlist?q=${encodeURIComponent('网易云飙升榜')}&n=30`).then(x => x.json());
    assert.equal(wyRise.ok, true);
    assert.equal(wyRise.source, 'wy');
    assert.equal(wyRise.id, '19723756');
    assert.equal(wyRise.list.length, 12);

    // 口语匹配：汽水热歌榜 -> qs:qs_hot
    const qsHot = await fetch(`${ms.base}/r1/${reset.key}/api/playlist?q=${encodeURIComponent('汽水热歌榜')}&n=30`).then(x => x.json());
    assert.equal(qsHot.ok, true);
    assert.equal(qsHot.source, 'qs');
    assert.equal(qsHot.id, 'qs_hot');
    assert.equal(qsHot.list.length, 12);

    // 云端自建歌单口语匹配
    const userPl = await fetch(`${ms.base}/r1/${reset.key}/api/playlist?q=${encodeURIComponent('深夜开车必听')}`).then(x => x.json());
    assert.equal(userPl.ok, true);
    assert.equal(userPl.kind, 'user');
    assert.equal(userPl.list.length, 5);
    assert.equal(userPl.list[0].title, '开车金曲_1');

    // /api/search 智能榜单意图识别（兼容旧版 R1 固件直接搜榜名）
    const smartSearch = await fetch(`${ms.base}/r1/${reset.key}/api/search?q=${encodeURIComponent('网易云飙升榜')}&n=30`).then(x => x.json());
    assert.ok(smartSearch.matchedPlaylist, '/api/search 搜榜单名应返回 matchedPlaylist');
    assert.equal(smartSearch.matchedPlaylist.source, 'wy');
    assert.equal(smartSearch.matchedPlaylist.id, '19723756');
    assert.equal(smartSearch.list.length, 12);

    // 后台一键「设为默认在线池」
    const loadPool = await fetch(`${ms.base}/r1-admin/api/pool/load-playlist`, {
      method: 'POST',
      headers: authHdr,
      body: JSON.stringify({ q: '汽水热歌榜', count: 12 }),
    }).then(x => x.json());
    assert.equal(loadPool.ok, true);
    assert.equal(loadPool.source, 'qs');
    assert.equal(loadPool.total, 12);
    const idxAfter = await fetch(`${ms.base}/r1/${reset.key}/index.json`).then(x => x.json());
    assert.equal(idxAfter.onlineCount, 12);
    assert.ok(idxAfter.tracks[0].title.includes('qs_qs_hot'), '在线池首曲应已切换为汽水热歌榜');
  });
});
