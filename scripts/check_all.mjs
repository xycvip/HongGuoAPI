import fs from 'node:fs';
import vm from 'node:vm';
import crypto from 'node:crypto';
import { loadRawCode, DISCOVERY_GENRES, EDGE_LOOK, sleep, resolveTarget } from './lib.mjs';

// 接口体检（首页检测异常排查的扩展版）：
//   对每台身份逐一检测 HongguoAPI 暴露的全部「依赖设备身份、发真实网络请求、返回可判定」的接口。
//   每个接口最多检测 2 次（失败重试 1 次），任一次成功即判该接口正常。
//   身份 ok = 所有「可靠」接口都正常；首页四类校验是核心判据，永不降级。
//
//   接口级稳定性兜底（FAIL_POLICY 默认 calibrated）：
//     以首页结果作「身份好坏」基准——只有首页正常的身份才算基准身份。
//     某非核心接口若在基准身份上的失败率 > UNRELIABLE_RATIO，说明是接口本身抖动/限流
//     （与身份好坏无关，如 search/tab/v 偶发空正文），自动降级为「仅报告、不参与剔除」，
//     避免把正常身份误删、清空整个设备池。
//     FAIL_POLICY=home → 只用首页剔除；=strict → 所有接口一律参与剔除（不降级）。

const CHECK_FILE = process.env.CHECK_FILE || 'new_id.json';
const RANK_N = Number(process.env.RANK_N || 0);
const ATTEMPTS = Math.max(1, Number(process.env.PROBE_ATTEMPTS || 2));   // 每接口最多次数（失败重试1次=2）
const DELAY = Number(process.env.PROBE_DELAY_MS || 180);                 // 同接口重试间隔(ms)
const INTERFACE_DELAY = Number(process.env.INTERFACE_DELAY_MS || 60);    // 接口之间间隔(ms)
const PROBE_TIMEOUT = Number(process.env.PROBE_TIMEOUT_MS || 15000);     // 单接口超时(ms)
const UNRELIABLE_RATIO = Number(process.env.UNRELIABLE_RATIO || 0.5);    // 非核心接口失败率超过该值→仅报告
const FAIL_POLICY = process.env.FAIL_POLICY || 'calibrated';             // calibrated=基准校准(默认); home=仅首页; strict=所有接口一律参与
const SELF_CHECK = process.env.SELF_CHECK === '1';
const OUT = process.env.HOME_OUT || 'data/home_check.json';
const TARGET_FILE = process.env.TARGET_FILE || 'data/target.json';

fs.mkdirSync('data', { recursive: true });
const code = loadRawCode();

// 稳定种子（sid/vid/榜单 id）：优先读 data/target.json，缺失时给出可判定回退。
let TARGET = { sid: '', vid: '', boardId: 'hongguo-app:all:ranklist_hot_play_sc' };
try {
  const t = JSON.parse(fs.readFileSync(TARGET_FILE, 'utf8'));
  TARGET = { sid: String(t.sid || ''), vid: String(t.vid || ''), boardId: String(t.boardId || TARGET.boardId) };
} catch (e) {
  console.warn(`读取 ${TARGET_FILE} 失败，依赖种子的接口（detail/danmaku 等）将判为不可用: ${e.message}`);
}

// 详情检测种子：动态取热播榜第一名的剧（不固定任何 sid），只测这一部，省请求。
// 打开 resolveTarget 时它内部取榜单第 RANK_INDEX 名（默认0=第一）的第1集，返回 sid。
let DETAIL_SID = '';
try {
  const t = await resolveTarget(code); // RANK_INDEX 默认 0 → 热播榜第一
  DETAIL_SID = String(t.sid || '');
  console.log(`详情检测种子(热播榜第一): ${DETAIL_SID} ${t.title || ''}`);
} catch (e) {
  console.warn(`动态取热播榜第一失败，detail 判据将跳过: ${e.message}`);
}

function loadDevs() {
  const KNOWN_BAD = [
    { iid: '173042956775771', device_id: '173042956771675' },
    { iid: '3867402028733962', device_id: '3867402028729866' },
  ];
  if (SELF_CHECK) {
    console.log('【自检模式】2 台已知坏身份 + 1 台正常身份，验证多接口判定能正确区分');
    return [...KNOWN_BAD, { iid: '30845346592143485', device_id: '46492817557522494' }];
  }
  let devs;
  try { devs = JSON.parse(fs.readFileSync(CHECK_FILE, 'utf8')); }
  catch (e) { throw new Error(`读取身份清单失败: ${CHECK_FILE} (${e.message})`); }
  console.log(`清单共 ${devs.length} 个身份（来源 ${CHECK_FILE}）`);
  if (RANK_N > 0) {
    const top = devs.slice(0, RANK_N);
    console.log(`已指定排名 N=${RANK_N} → 只检测前 ${top.length} 名`);
    devs = top;
  }
  return devs;
}

const devs = loadDevs();

// ---- 沙箱：注入身份，hook tab/v 原始响应用于首页四类校验 ----
function makeSandbox(dev, captureTabV) {
  const kv = {};
  const realFetch = fetch;
  const hooked = async (u, o) => {
    const url = String((u && u.url) || u || '');
    const res = await realFetch(u, o);
    if (captureTabV && url.includes('/bookmall/tab/v')) {
      try { captureTabV.tabv = await res.clone().json(); }
      catch (e) { captureTabV.tabvErr = String(e); }
    }
    return res;
  };
  const sb = {
    console: { log() {}, warn() {}, error() {}, info() {}, debug() {} },
    fetch: hooked,
    setTimeout, clearTimeout,
    TextEncoder, TextDecoder, URL, URLSearchParams, Buffer,
    crypto: { getRandomValues: a => { crypto.randomFillSync(a); return a; } },
    Date, Math, JSON, Promise, Set, Map, RegExp, Error, Object, Array, String, Number, Boolean,
    Int8Array, Uint8Array, Uint8ClampedArray, ArrayBuffer, DataView,
    module: { exports: {} }, exports: {},
  };
  sb.globalThis = sb;
  sb.__hongguoCachedDevice = {
    ...dev,
    version_name: '7.3.9.32', version_code: '73932', os_version: '16', os_api: '36',
    device_type: EDGE_LOOK.model, device_brand: EDGE_LOOK.brand, dpi: EDGE_LOOK.dpi,
    resolution: EDGE_LOOK.res, channel: 'update_64', app_name: 'novelread', aid: '8662',
  };
  sb.host = {
    cacheGet: k => kv[k] ?? null,
    cacheSet: (k, v) => { kv[k] = String(v); return null; },
    utf8Encode: s => Array.from(Buffer.from(String(s), 'utf8')),
    utf8Decode: a => Buffer.from(a).toString('utf8'),
    base64Encode: a => Buffer.from(a).toString('base64'),
    base64Decode: s => Array.from(Buffer.from(String(s), 'base64')),
    randomBytes: n => Array.from(crypto.randomBytes(n)),
  };
  return sb;
}

const needSeed = ok => ok && !!TARGET.sid && !!TARGET.vid;

// ---- 接口清单：每项 check(api, cap) → {ok, info, err?, ...} ----
const PROBES = [
  {
    key: 'home', label: '首页分类', core: true,
    async check(api, cap) {
      await api.catalogPage(1, 'short_play');
      const tab = (cap.tabv?.data?.tab_item || []).find(x => Number(x.tab_type) === 8);
      const cell = Array.isArray(tab?.cell_data) ? tab.cell_data[0] : null;
      const items = cell?.cell_selector?.outer_row?.items || [];
      const got = items.filter(i => DISCOVERY_GENRES.includes(i.selector_item_id) && String(i.show_name || '').trim()).map(i => i.selector_item_id);
      const missing = DISCOVERY_GENRES.filter(g => !got.includes(g));
      return {
        ok: got.length === DISCOVERY_GENRES.length && missing.length === 0,
        info: '四类=' + (got.join(',') || '空'),
        err: missing.length ? '缺:' + missing.join(',') : null,
        code: cap.tabv?.code ?? null, got, missing,
      };
    },
  },
  { key: 'feed', label: '首页信息流', async check(api) { const r = await api.feed(1, 'all'); const n = r?.items?.length || 0; return { ok: n > 0, info: 'items=' + n, err: n > 0 ? null : '空信息流' }; } },
  { key: 'newSeries', label: '新剧', async check(api) { const r = await api.newSeries(1, 1); const n = r?.items?.length || 0; return { ok: n > 0, info: 'items=' + n, err: n > 0 ? null : '空新剧' }; } },
  { key: 'search', label: '搜索', async check(api) { const r = await api.search(1, '重生'); const n = r?.items?.length || 0; return { ok: n > 0, info: 'items=' + n, err: n > 0 ? null : '空搜索' }; } },
  { key: 'suggestions', label: '搜索建议', async check(api) { const r = await api.suggestions('重生'); const n = Array.isArray(r) ? r.length : 0; return { ok: n > 0, info: 'n=' + n, err: n > 0 ? null : '空建议' }; } },
  { key: 'theaterFilters', label: '剧场筛选', async check(api) { const r = await api.theaterFilters('all'); const n = r?.items?.length || 0; return { ok: n > 0, info: 'items=' + n, err: n > 0 ? null : '空筛选' }; } },
  { key: 'theater', label: '剧场', async check(api) { const r = await api.theater(1, 'all', {}); const n = r?.items?.length || 0; return { ok: n > 0, info: 'items=' + n, err: n > 0 ? null : '空剧场' }; } },
  { key: 'rankingBoards', label: '榜单列表', async check(api) { const r = await api.rankingBoards(); const n = r?.items?.length || 0; return { ok: n > 0, info: 'items=' + n, err: n > 0 ? null : '空榜单' }; } },
  { key: 'rankingPage', label: '榜单页', async check(api) { const r = await api.rankingPage(TARGET.boardId, 1); const n = r?.items?.length || 0; return { ok: n > 0, info: 'items=' + n, err: n > 0 ? null : '空榜单页' }; } },
  { key: 'actorRanking', label: '演员榜', async check(api) { const r = await api.actorRanking({}); const n = r?.items?.length || 0; return { ok: n > 0, info: 'items=' + n, err: n > 0 ? null : '空演员榜' }; } },
  {
    key: 'detail', label: '详情',
    async check(api) {
      if (!DETAIL_SID) return { ok: false, info: '无榜单种子', err: '热播榜第一获取失败' };
      let n = 0, err = null;
      try { const r = await api.detail(DETAIL_SID); n = r?.chapters?.length || 0; }
      catch (e) { err = String(e?.message || e).slice(0, 60); }
      const ok = n > 0 && !err;
      return { ok, info: '热播榜第一 chapters=' + n, err: ok ? null : (err || '详情为空'), sid: DETAIL_SID, chapters: n };
    },
  },
  {
    key: 'seasons', label: '季列表',
    async check(api) {
      if (!TARGET.sid) return { ok: false, info: '无种子', err: '缺 target.json 的 sid' };
      const r = await api.seasons(TARGET.sid); const n = Array.isArray(r) ? r.length : 0;
      return { ok: n > 0, info: 'n=' + n, err: n > 0 ? null : '空季列表' };
    },
  },
  {
    key: 'related', label: '相关推荐',
    async check(api) {
      if (!TARGET.sid) return { ok: false, info: '无种子', err: '缺 target.json 的 sid' };
      const r = await api.related(TARGET.sid, 'all', 6); const n = r?.items?.length || 0;
      return { ok: n > 0, info: 'items=' + n, err: n > 0 ? null : '空相关推荐' };
    },
  },
  {
    key: 'recommendations', label: '推荐',
    async check(api) { const r = await api.recommendations('all', null, null); const n = r?.items?.length || 0; return { ok: n > 0, info: 'items=' + n, err: n > 0 ? null : '空推荐' }; },
  },
  {
    key: 'danmaku', label: '弹幕',
    async check(api) {
      if (!needSeed(true)) return { ok: false, info: '无种子', err: '缺 target.json 的 sid/vid' };
      const r = await api.danmaku(TARGET.sid, TARGET.vid, 0, 180000); const n = r?.items?.length || 0;
      return { ok: n > 0, info: 'items=' + n, err: n > 0 ? null : '空弹幕' };
    },
  },
];

// ---- 单接口单次执行（带超时）----
async function runOnce(dev, probe) {
  const cap = {};
  const sb = makeSandbox(dev, probe.core ? cap : null);
  vm.createContext(sb);
  try { vm.runInContext(code, sb, { filename: 'main.js', timeout: 5000 }); }
  catch (e) { return { ok: false, err: 'load:' + String(e?.message || e) }; }
  let timer;
  const timeout = new Promise((_, rej) => { timer = setTimeout(() => rej(new Error('接口超时')), PROBE_TIMEOUT); });
  try {
    const r = await Promise.race([probe.check(sb.HongguoAPI, cap), timeout]);
    return r && typeof r === 'object' ? r : { ok: false, err: '无效返回' };
  } catch (e) {
    return { ok: false, err: String(e?.message || e) };
  } finally { clearTimeout(timer); }
}

// ---- 单接口多次执行：失败重试，任一成功即正常 ----
async function runProbe(dev, probe) {
  const tries = [];
  for (let i = 0; i < ATTEMPTS; i++) {
    const r = await runOnce(dev, probe);
    tries.push({ ok: !!r.ok, info: r.info || '', err: r.err || null });
    if (r.ok) break;
    if (i < ATTEMPTS - 1) await sleep(DELAY);
  }
  const first = tries[0] || {};
  const ok = tries.some(t => t.ok);
  // 首页把四类细节带出去，兼容下游字段
  const detail = {};
  if (probe.key === 'home') {
    const last = tries[tries.length - 1] || {};
    detail.code = last.code ?? first.code ?? null;
    detail.got = last.got || [];
    detail.missing = last.missing || DISCOVERY_GENRES.slice();
  }
  return { ok, tries, info: (tries.find(t => t.ok) || first).info || '', err: ok ? null : (first.err || ''), recovered: !tries[0]?.ok && ok, ...detail };
}

console.log(`检测接口 ${PROBES.length} 项: ${PROBES.map(p => p.key).join(', ')}`);
console.log(`每接口最多 ${ATTEMPTS} 次（失败重试 ${ATTEMPTS - 1} 次）；超时 ${PROBE_TIMEOUT}ms；不稳定接口阈值失败率>${UNRELIABLE_RATIO}\n`);

// ---- 逐身份、逐接口检测 ----
const results = [];
for (let i = 0; i < devs.length; i++) {
  const d = devs[i];
  const probes = {};
  for (const p of PROBES) {
    probes[p.key] = await runProbe(d, p);
    await sleep(INTERFACE_DELAY);
  }
  const home = probes.home || { ok: false, got: [], missing: DISCOVERY_GENRES.slice(), err: '无首页结果' };
  results.push({
    rank: d.rank ?? (i + 1), iid: d.iid, device_id: d.device_id,
    ok: false, // 下面按可靠性重算
    probes,
    // 兼容旧字段（finalize/merge 与各处读取 results[].ok / code / got / missing）
    code: home.code ?? null, got: home.got || [], missing: home.missing || [], err: home.err || null,
    recovered: !!home.recovered,
  });
  const line = PROBES.map(p => `${p.key}:${probes[p.key].ok ? 'OK' : '×'}`).join(' ');
  console.log(`${String(i + 1).padStart(3)} ${d.iid} => ${line}`);
}

// ---- 接口级稳定性兜底 ----
// 基准身份 = 首页正常的身份（首页是唯一经实测确认能区分好坏身份的判据）。
// 非核心接口若在「基准身份」上的失败率 > 阈值 → 判定为抖动接口，仅报告不参与剔除。
// 这样能识别出「对正常身份也失败」的抖动接口，而不会把偶发抖动误当成坏身份。
const baseline = results.filter(r => r.probes.home?.ok);
const unreliable = [];
const reliableKeys = [];
for (const p of PROBES) {
  if (p.core) { reliableKeys.push(p.key); continue; }       // 首页核心判据，永不降级
  if (FAIL_POLICY === 'strict') { reliableKeys.push(p.key); continue; } // 严格模式：不降级
  if (FAIL_POLICY === 'home') continue;                      // 仅首页模式：非核心接口都不参与
  // calibrated：用基准身份衡量该接口的失败率
  if (baseline.length < 5) {
    // 基准身份不足5台（小N检测）：抖动接口失败率易卡在阈值下被误当成身份问题，
    // 无法可靠校准 → 非核心接口全部仅报告，身份判定只依据首页核心判据，避免误杀。
    // 全池扫描或 N≥5 时才启用多接口校准，才能可靠揪出"挑剧详情空"等怪身份。
    unreliable.push({ key: p.key, label: p.label, failRate: null, note: `基准身份仅${baseline.length}台` });
    continue;
  }
  const fail = baseline.filter(r => !r.probes[p.key]?.ok).length;
  const rate = fail / baseline.length;
  if (rate > UNRELIABLE_RATIO) {
    unreliable.push({ key: p.key, label: p.label, failRate: Number(rate.toFixed(3)) });
    console.log(`⚠ 接口 ${p.key}(${p.label}) 在基准身份中失败率 ${(rate * 100).toFixed(0)}% > ${(UNRELIABLE_RATIO * 100).toFixed(0)}% → 抖动接口，仅报告不剔除`);
  } else {
    reliableKeys.push(p.key);
  }
}
if (baseline.length < 5) console.log(`⚠ 首页正常的基准身份仅 ${baseline.length} 台（<5），非核心接口全部仅报告，身份判定只依据首页（全池扫描或 N≥5 才启用多接口校准）`);

// ---- 身份最终判定 ----
for (const r of results) {
  if (FAIL_POLICY === 'home') {
    r.ok = !!r.probes.home?.ok;
  } else {
    // home 是核心必过项；其余参与剔除的可靠接口也必须全过
    r.ok = !!r.probes.home?.ok && reliableKeys.every(k => !!r.probes[k]?.ok);
  }
  r.okKeys = reliableKeys.filter(k => !!r.probes[k]?.ok);
  r.badKeys = reliableKeys.filter(k => !r.probes[k]?.ok); // home 已在 reliableKeys 中，勿重复
}

const badCount = results.filter(r => !r.ok).length;
const summary = {
  total: devs.length, badCount, okCount: devs.length - badCount,
  source: SELF_CHECK ? 'self_check' : CHECK_FILE,
  checkedAt: new Date().toISOString(),
  attempts: ATTEMPTS, failPolicy: FAIL_POLICY, unreliableRatio: UNRELIABLE_RATIO,
  probeKeys: PROBES.map(p => p.key), unreliable,
  results,
};
fs.writeFileSync(OUT, JSON.stringify(summary, null, 2));
console.log(`\n=== 汇总: ${devs.length} 台，异常 ${badCount} 台，可靠接口 ${reliableKeys.length}/${PROBES.length}${unreliable.length ? '，不稳定仅报告 ' + unreliable.map(x => x.key).join(',') : ''} ===`);
if (badCount) {
  console.log('异常清单:');
  results.filter(x => !x.ok).forEach(x => console.log(`  ${x.iid}: 失败接口=[${x.badKeys.join(',')}]`));
}
console.log(`结果已写入 ${OUT}`);
