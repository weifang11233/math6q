#!/usr/bin/env node
/* ============================================================================
 * model_pool.js —— 数学乐园「三网关模型池」探测 + 筛选 + 分组 + 日志引擎
 * ----------------------------------------------------------------------------
 * 职责：
 *   1. 用三个网关 Key（env 注入，脚本不落明文）拉取 /v1/models 模型清单
 *   2. 并发实测每个模型：必须能输出严格判分 JSON 才算有效（不是只看列表）
 *   3. 按每组 5 个分组，生成不少于 10 组（有效模型足够时尽量多分）
 *   4. 记录三类日志：模型有效性、分组结果、失效切换（后者由前端上报写入）
 *   5. 输出 data/model_groups.json（供服务端 /api/model-groups 与前端读取）
 *
 * 用法：
 *   node scripts/model_pool.js run            # 完整探测+分组（定时任务调用）
 *   node scripts/model_pool.js run --quick    # 快速模式（每组抽样探测，部署自检用）
 *   node scripts/model_pool.js report         # 打印当前分组报告
 *   node scripts/model_pool.js switch <json>  # 前端上报一次失效切换，追加日志
 *
 * 环境变量（真实 Key 只从 env 读，绝不写入仓库/脚本）：
 *   QD6_GW_A2A_BASE / QD6_GW_A2A_KEY   Agent2API
 *   QD6_GW_FL_BASE  / QD6_GW_FL_KEY    FreeLLMAPI
 *   QD6_GW_OFM_BASE / QD6_GW_OFM_KEY   OFM
 *   QD6_DATA                            数据目录（默认 __dirname/../data）
 * ==========================================================================*/
'use strict';
const fs = require('fs');
const path = require('path');

const DATA = process.env.QD6_DATA || path.resolve(__dirname, '..', 'data');
const GROUPS_FILE = path.join(DATA, 'model_groups.json');
const LOG_FILE = path.join(DATA, 'model_pool.log');
const GROUP_SIZE = 5;
const MIN_GROUPS = 10;
const PROBE_TIMEOUT = parseInt(process.env.QD6_PROBE_TIMEOUT || '9000', 10);
const PROBE_CONC = parseInt(process.env.QD6_PROBE_CONC || '8', 10);

/* 网关定义：base 与 key 优先从 env 读，回退到 data/gateways.json（不入库）；未配置则跳过该网关 */
function gateways() {
  let fileCfg = {};
  try { fileCfg = JSON.parse(fs.readFileSync(path.join(DATA, 'gateways.json'), 'utf8')) || {}; } catch (e) { }
  const gv = (id, envKey) => process.env[envKey] || (fileCfg[id] && fileCfg[id].key) || '';
  const bs = (id, envBase, dflt) => process.env[envBase] || (fileCfg[id] && fileCfg[id].base) || dflt;
  const defs = [
    { id: 'a2a', name: 'Agent2API', base: bs('a2a', 'QD6_GW_A2A_BASE', 'http://192.168.31.88:3065'), key: gv('a2a', 'QD6_GW_A2A_KEY') },
    { id: 'fl', name: 'FreeLLMAPI', base: bs('fl', 'QD6_GW_FL_BASE', 'http://192.168.31.88:3201'), key: gv('fl', 'QD6_GW_FL_KEY') },
    { id: 'ofm', name: 'OFM', base: bs('ofm', 'QD6_GW_OFM_BASE', 'http://192.168.31.88:19901'), key: gv('ofm', 'QD6_GW_OFM_KEY') },
  ];
  return defs.filter(g => g.key);
}

function nowStr() {
  const d = new Date();
  const p = n => String(n).padStart(2, '0');
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' +
    p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds());
}
function appendLog(line) {
  try {
    fs.mkdirSync(DATA, { recursive: true });
    fs.appendFileSync(LOG_FILE, '[' + nowStr() + '] ' + line + '\n', 'utf8');
  } catch (e) { /* 日志失败不影响主流程 */ }
}

/* ---------- HTTP 工具（零依赖，用 node 内置 fetch） ---------- */
async function getJSON(url, headers, ms) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), ms || PROBE_TIMEOUT);
  try {
    const r = await fetch(url, { headers, signal: ctl.signal });
    const txt = await r.text();
    if (!r.ok) return { ok: false, status: r.status, text: txt.slice(0, 300) };
    try { return { ok: true, data: JSON.parse(txt) }; }
    catch (e) { return { ok: false, status: 200, text: 'bad json' }; }
  } catch (e) {
    return { ok: false, status: 0, text: e && e.name === 'AbortError' ? 'timeout' : (e && e.message) || 'network' };
  } finally { clearTimeout(t); }
}

/* 拉取单网关模型 id 列表 */
async function fetchModels(gw) {
  const r = await getJSON(gw.base.replace(/\/$/, '') + '/v1/models',
    { Authorization: 'Bearer ' + gw.key }, 15000);
  if (!r.ok) return { ok: false, reason: 'HTTP ' + r.status + ' ' + r.text, ids: [] };
  const ids = (r.data.data || []).map(m => m.id).filter(Boolean);
  return { ok: true, ids };
}

/* 判分探测 prompt：模型必须输出严格 JSON 才算有效 */
const PROBE_PROMPT = '判断作答。题目：一个长方形长8厘米宽5厘米，求周长。标准答案：26厘米。学生作答：40厘米。' +
  '只输出一行 JSON：{"correct":true或false,"feedback":"简短点评"}，不要任何其他文字。';

function validScoringJson(text) {
  if (!text || typeof text !== 'string') return false;
  const m = text.match(/\{[\s\S]*\}/);
  if (!m) return false;
  try {
    const o = JSON.parse(m[0]);
    return typeof o.correct === 'boolean' && typeof o.feedback === 'string';
  } catch (e) { return false; }
}

/* 探测单模型 chat：返回 {model, ok, kind, ms} */
async function probeModel(gw, model) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), PROBE_TIMEOUT);
  const start = Date.now();
  try {
    const r = await fetch(gw.base.replace(/\/$/, '') + '/v1/chat/completions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + gw.key },
      body: JSON.stringify({ model, messages: [{ role: 'user', content: PROBE_PROMPT }], temperature: 0, max_tokens: 200 }),
      signal: ctl.signal,
    });
    const ms = Date.now() - start;
    const txt = await r.text();
    if (!r.ok) {
      let kind = 'http_' + r.status;
      if (r.status === 429) kind = 'rate_limit';
      else if (r.status === 401 || r.status === 403) kind = 'auth';
      return { model, ok: false, kind, ms };
    }
    let j;
    try { j = JSON.parse(txt); } catch (e) { return { model, ok: false, kind: 'format', ms }; }
    const content = j && j.choices && j.choices[0] && j.choices[0].message && j.choices[0].message.content;
    if (!content) return { model, ok: false, kind: 'empty', ms };
    if (!validScoringJson(content)) return { model, ok: false, kind: 'bad_json', ms };
    return { model, ok: true, kind: 'ok', ms };
  } catch (e) {
    return { model, ok: false, kind: e && e.name === 'AbortError' ? 'timeout' : 'network', ms: Date.now() - start };
  } finally { clearTimeout(t); }
}

/* 并发池 */
async function mapLimit(items, limit, fn) {
  const out = new Array(items.length);
  let idx = 0;
  async function worker() {
    while (idx < items.length) {
      const i = idx++;
      out[i] = await fn(items[i], i);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

/* 视觉模型启发式：名单 + 关键词（探测本报告用，运行时前端 VISION_MODELS 为准） */
function isVision(model) {
  return /vl|vision|gemini|4\.6v|5v|gpt-4o|qwen.*vl|mimo.*vl|nemotron.*vl|auto-vision|kimi-k3/i.test(model);
}

/* ---------- 主流程：探测 + 分组 ---------- */
async function run(quick) {
  const gws = gateways();
  if (!gws.length) { appendLog('RUN FAIL 未配置任何网关 Key（env QD6_GW_*_KEY）'); throw new Error('无网关 Key'); }
  appendLog('=== PROBE START 网关=' + gws.map(g => g.id).join(',') + (quick ? ' (quick)' : '') + ' ===');

  // 1) 拉清单
  const lists = await Promise.all(gws.map(async g => {
    const r = await fetchModels(g);
    appendLog('LIST ' + g.id + ' ' + (r.ok ? r.ids.length + ' 模型' : '失败 ' + r.reason));
    return { gw: g, ...r };
  }));

  // 2) 探测（quick 模式每网关只探前 30 个）
  const allValid = [];
  const validity = [];
  const gwStats = {};
  for (const entry of lists) {
    if (!entry.ok) { gwStats[entry.gw.id] = { listed: 0, probed: 0, valid: 0, reason: entry.reason }; continue; }
    const ids = quick ? entry.ids.slice(0, 30) : entry.ids;
    const results = await mapLimit(ids, PROBE_CONC, m => probeModel(entry.gw, m));
    let valid = 0;
    results.forEach(r => {
      validity.push({ m: r.model, gw: entry.gw.id, ok: r.ok, kind: r.kind, ms: r.ms });
      if (r.ok) {
        valid++;
        allValid.push({ m: r.model, gw: entry.gw.id, ep: entry.gw.id === 'a2a' ? '/ai/chat/completions' : (entry.gw.id === 'fl' ? '/ai/fl/chat/completions' : '/ai/ofm/chat/completions'), v: isVision(r.model) ? 1 : 0, ms: r.ms });
      }
    });
    gwStats[entry.gw.id] = { listed: entry.ids.length, probed: ids.length, valid };
    appendLog('PROBE ' + entry.gw.id + ' 探' + ids.length + ' 有效' + valid + ' 无效' + (ids.length - valid));
  }

  // 3) 分组：有效模型按网关轮询穿插分组，每组 5 个
  //    优先用快模型；有效数不足 MIN_GROUPS*GROUP_SIZE 时按实际数量分组（不造假）
  const sorted = allValid.slice().sort((a, b) => a.ms - b.ms);
  // 网关轮询穿插，保证每组尽量混合网关（容灾意义更大）
  const byGw = {};
  sorted.forEach(x => { (byGw[x.gw] || (byGw[x.gw] = [])).push(x); });
  const queues = Object.keys(byGw).map(k => byGw[k]);
  const interleaved = [];
  while (queues.some(q => q.length)) {
    for (const q of queues) if (q.length) interleaved.push(q.shift());
  }
  const groups = [];
  for (let i = 0; i < interleaved.length; i += GROUP_SIZE) {
    groups.push({ idx: groups.length, models: interleaved.slice(i, i + GROUP_SIZE) });
  }

  const report = {
    ver: 1,
    ts: Date.now(),
    time: nowStr(),
    quick: !!quick,
    groupSize: GROUP_SIZE,
    minGroups: MIN_GROUPS,
    groupCount: groups.length,
    modelCount: interleaved.length,
    sufficient: groups.length >= MIN_GROUPS,
    groups,
    validity,
    gwStats,
    note: 'runtimeOrder: 按 groups 顺序用；组内失效切下一个，整组失效切下一组；ep 为对应网关反代路径。'
  };

  fs.mkdirSync(DATA, { recursive: true });
  const tmp = GROUPS_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(report), 'utf8');
  fs.renameSync(tmp, GROUPS_FILE);
  appendLog('GROUP 生成 ' + groups.length + ' 组 / ' + interleaved.length + ' 模型（要求≥' + MIN_GROUPS + '组 ' + (report.sufficient ? '达标' : '未达标-有效模型不足') + '）');
  appendLog('=== PROBE DONE ' + report.time + ' ===');
  return report;
}

function report() {
  try {
    const r = JSON.parse(fs.readFileSync(GROUPS_FILE, 'utf8'));
    console.log('分组报告 ' + r.time + '：' + r.groupCount + ' 组 / ' + r.modelCount + ' 模型 / ' + (r.sufficient ? '达标' : '未达标'));
    console.log('网关统计：' + JSON.stringify(r.gwStats));
    r.groups.forEach(g => console.log('  组' + (g.idx + 1) + ': ' + g.models.map(m => m.m + '(' + m.gw + (m.v ? ',👁' : '') + ')').join(' → ')));
  } catch (e) { console.log('无分组报告，请先 run'); }
}

function switchLog(json) {
  try {
    const o = JSON.parse(json);
    appendLog('SWITCH group=' + (o.group == null ? '?' : o.group + 1) + ' model=' + (o.model || '?') +
      ' kind=' + (o.kind || '?') + ' action=' + (o.action || '?') + (o.gw ? ' gw=' + o.gw : ''));
    console.log('ok');
  } catch (e) { console.log('bad json'); process.exitCode = 1; }
}

(async () => {
  const cmd = process.argv[2] || 'report';
  try {
    if (cmd === 'run') {
      const r = await run(process.argv.includes('--quick'));
      console.log('RUN OK ' + r.groupCount + '组/' + r.modelCount + '模型 sufficient=' + r.sufficient);
      process.exitCode = r.sufficient ? 0 : 0; // 有效模型不足不视为失败（网关限额时常见），由日志说明
    } else if (cmd === 'report') report();
    else if (cmd === 'switch') switchLog(process.argv[3] || '{}');
    else { console.log('用法: run | report | switch <json>'); process.exitCode = 1; }
  } catch (e) {
    console.error('RUN FAIL ' + (e && e.message));
    process.exitCode = 1;
  }
})();

module.exports = { run, report, gateways };
