/* v3.15 前端模型池切换单测：真实执行 aiRequest 验证
   ① 组内失效切下一个 ② 整组失效切下一组 ③ 全失败拒绝 ④ 首成功不切换
   ⑤ 分组拉取失败降级传统链 ⑥ 切换上报内容 ⑦ ep 按网关路径 ⑧ vision 过滤。 */
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const MAIN_HTML = fs.readFileSync(path.join(__dirname, '..', '..', 'index.html'), 'utf8');
let MAIN = '';
{ const re = /<script(?:\s+src="([^"]+)")?\s*>([\s\S]*?)<\/script>/g; let m; while ((m = re.exec(MAIN_HTML))) if (!m[1]) MAIN += m[2] + '\n'; }

/* 抽取从 FTKEY 定义到 aiRequest 结束的代码块（含 FT/熔断/HC变量/fetchOnce/模型池/aiRequest） */
const start = MAIN.indexOf('var FTKEY=');
const endMark = 'return fetchModelGroups().then(function(){\n    var seq=poolSequence(!!opt.vision);\n    return runSeq(seq||legacySeq());\n  });\n}';
const end = MAIN.indexOf(endMark, start);
assert.ok(start > 0 && end > start, 'AI 代码块未找到');
const CODE = MAIN.slice(start, end + endMark.length);

let pass = 0, fail = 0;
async function t(name, fn) {
  try { await fn(); console.log('  ✓ ' + name); pass++; }
  catch (e) { console.error('  ✗ ' + name + ' → ' + e.message); fail++; }
}

/* 构造沙箱；fetchImpl 可注入；返回所有 fetch 调用记录与上报记录 */
function makeSandbox(fetchImpl, opts) {
  opts = opts || {};
  const store = new Map();
  const calls = [], switches = [];
  const sandbox = {
    console: { log() {}, warn() {}, error() {} },
    Date, Math, JSON, Object, Array, String, Number, Boolean, RegExp, Error,
    setTimeout, clearTimeout, AbortController, Promise,
    lsGet: k => store.has(k) ? store.get(k) : null,
    lsSet: (k, v) => { store.set(k, String(v)); return true; },
    fetch: function (url, o) {
      calls.push({ url, body: o && o.body ? JSON.parse(o.body) : null });
      return fetchImpl(url, o);
    },
    aiHeaders: function () { return { 'Content-Type': 'application/json', Authorization: 'Bearer test' }; },
  };
  sandbox.window = sandbox; sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(CODE, sandbox);
  /* 覆盖 fetchModelGroups：直接注入测试分组（避免真实 fetch 干扰主链调用记录） */
  if (opts.groups !== undefined) {
    sandbox.MODEL_GROUPS = opts.groups;
    sandbox.MODEL_GROUPS_TS = Date.now();
    sandbox.fetchModelGroups = function () { return Promise.resolve(opts.groups || null); };
  }
  /* 覆盖 reportSwitch 记录上报 */
  sandbox.reportSwitch = function (rec) { switches.push(rec); };
  return { S: sandbox, calls, switches, store };
}
function okResp(content) { return Promise.resolve({ status: 200, ok: true, text: () => Promise.resolve(JSON.stringify({ choices: [{ message: { content } }] })) }); }
function errResp(status) { return Promise.resolve({ status: status, ok: false, text: () => Promise.resolve('{"error":"x"}') }); }

const GROUPS = [
  { idx: 0, models: [
    { m: 'g0m0', ep: '/ai/chat/completions', g: 0 },
    { m: 'g0m1', ep: '/ai/fl/chat/completions', g: 0 },
  ] },
  { idx: 1, models: [
    { m: 'g1m0', ep: '/ai/ofm/chat/completions', g: 1 },
    { m: 'g1m1', ep: '/ai/chat/completions', g: 1 },
  ] },
];

(async () => {
  console.log('=== v3.15 前端模型池切换单测 ===\n');

  await t('组内第一个失败→切第二个（action=next-in-group），成功返回', async () => {
    const { S, calls, switches } = makeSandbox((url, o) => {
      const m = JSON.parse(o.body).model;
      return m === 'g0m0' ? errResp(500) : okResp('答对了');
    }, { groups: GROUPS });
    const out = await S.aiRequest({ messages: [] }, {}, { endpoint: '/ai/chat/completions' });
    assert.strictEqual(out, '答对了');
    assert.strictEqual(switches.length, 1);
    assert.strictEqual(switches[0].model, 'g0m0');
    assert.strictEqual(switches[0].action, 'next-in-group');
    assert.strictEqual(switches[0].group, 0);
  });

  await t('整组失败→切下一组（action=next-group），成功返回', async () => {
    const { S, switches } = makeSandbox((url, o) => {
      const m = JSON.parse(o.body).model;
      return (m === 'g0m0' || m === 'g0m1') ? errResp(503) : okResp('组2成功');
    }, { groups: GROUPS });
    const out = await S.aiRequest({ messages: [] }, {}, { endpoint: '/ai/chat/completions' });
    assert.strictEqual(out, '组2成功');
    assert.strictEqual(switches.length, 2);
    assert.strictEqual(switches[0].action, 'next-in-group'); // g0m0→g0m1 同组
    assert.strictEqual(switches[1].action, 'next-group');    // g0m1→g1m0 跨组
    assert.strictEqual(switches[1].group, 0);
  });

  await t('全部失败→reject 且每次切换都上报', async () => {
    const { S, switches } = makeSandbox(() => errResp(500), { groups: GROUPS });
    let rejected = false;
    try { await S.aiRequest({ messages: [] }, {}, { endpoint: '/ai/chat/completions' }); }
    catch (e) { rejected = true; }
    assert.strictEqual(rejected, true);
    assert.strictEqual(switches.length, 4);
    assert.strictEqual(switches[3].action, 'next-group');
  });

  await t('首模型成功→直接返回，零切换', async () => {
    const { S, switches, calls } = makeSandbox(() => okResp('一次成功'), { groups: GROUPS });
    const out = await S.aiRequest({ messages: [] }, {}, { endpoint: '/ai/chat/completions' });
    assert.strictEqual(out, '一次成功');
    assert.strictEqual(switches.length, 0);
    assert.strictEqual(calls.length, 1);
  });

  await t('ep 按网关路径使用（fl/ofm 走各自反代）', async () => {
    const { S, calls } = makeSandbox(() => errResp(500), { groups: GROUPS });
    try { await S.aiRequest({ messages: [] }, {}, { endpoint: '/ai/chat/completions' }); } catch (e) { }
    const urls = calls.map(c => c.url);
    assert.ok(urls.includes('/ai/fl/chat/completions'), '未走 fl 反代');
    assert.ok(urls.includes('/ai/ofm/chat/completions'), '未走 ofm 反代');
  });

  await t('分组不可用→降级传统 FT chain', async () => {
    const { S, calls } = makeSandbox((url, o) => okResp('降级成功'), { groups: null });
    S.fetchModelGroups = function () { return Promise.resolve(null); };
    // 降级链首模型 auto-fast
    const out = await S.aiRequest({ messages: [] }, {}, { endpoint: '/ai/chat/completions' });
    assert.strictEqual(out, '降级成功');
    assert.strictEqual(calls[0].body.model, 'auto-fast');
  });

  await t('vision 模式只取标记 v=1 的模型', async () => {
    const VG = [{ idx: 0, models: [
      { m: 'plain', ep: '/ai/chat/completions' },
      { m: 'vision1', ep: '/ai/chat/completions', v: 1 },
    ] }];
    const { S, calls } = makeSandbox(() => okResp('视觉OK'), { groups: VG });
    await S.aiRequest({ messages: [] }, { vision: true }, { endpoint: '/ai/chat/completions' });
    assert.strictEqual(calls[0].body.model, 'vision1');
  });

  await t('auth 错误立即拒绝不继续切换', async () => {
    const { S, switches } = makeSandbox((url, o) => {
      return JSON.parse(o.body).model === 'g0m0' ? errResp(401) : okResp('不该到这');
    }, { groups: GROUPS });
    let rejected = false;
    try { await S.aiRequest({ messages: [] }, {}, { endpoint: '/ai/chat/completions' }); } catch (e) { rejected = true; }
    assert.strictEqual(rejected, true);
    assert.strictEqual(switches.length, 0, 'auth 错误不应上报切换');
  });

  console.log('\n结果: PASS ' + pass + ' / FAIL ' + fail);
  process.exit(fail ? 1 : 0);
})();
