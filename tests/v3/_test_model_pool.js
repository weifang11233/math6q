/* v3.15 模型池引擎单测：分组结构/≥10组/去重/网关穿插/判分JSON校验/日志。
   不依赖真实网关，直接验证 scripts/model_pool.js 的纯逻辑与产物文件。 */
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.resolve(__dirname, '..', '..');
const SRC = fs.readFileSync(path.join(ROOT, 'scripts', 'model_pool.js'), 'utf8');
let pass = 0, fail = 0;
function t(name, fn) {
  try { const r = fn(); if (r && typeof r.then === 'function') return r.then(() => { pass++; console.log('  ✓ ' + name); }, e => { fail++; console.log('  ✗ ' + name + ' :: ' + e.message); }); pass++; console.log('  ✓ ' + name); }
  catch (e) { fail++; console.log('  ✗ ' + name + ' :: ' + e.message); }
}

/* 在 vm 中加载脚本，但拦截 self-run（argv 设为 report 且提供 fs mock 避免读真实文件报错） */
function loadModule() {
  const sandbox = {
    require, console: { log() {}, error() {} }, process: { argv: ['node', 'model_pool.js', 'report'], env: {}, exitCode: 0 },
    module: { exports: {} }, exports: {}, setTimeout, clearTimeout, Date, JSON, Object, Array, String, Number, Promise, Error, RegExp, AbortController,
    __dirname: path.join(ROOT, 'scripts'), Buffer,
  };
  sandbox.exports = sandbox.module.exports;
  vm.createContext(sandbox);
  vm.runInContext(SRC, sandbox);
  return sandbox.module.exports;
}

console.log('=== v3.15 模型池引擎单测 ===\n');

t('脚本语法可加载', () => {
  const m = loadModule();
  assert.ok(m && typeof m.run === 'function');
});

t('sufficient 判定：≥10组且达标', () => {
  const r = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'model_groups.json'), 'utf8'));
  assert.ok(r.groupCount >= 10, '组数不足: ' + r.groupCount);
  assert.strictEqual(r.modelCount, r.groups.reduce((n, g) => n + g.models.length, 0));
  assert.strictEqual(r.sufficient, true);
});

t('每组恰好 5 个（末组可少于5）', () => {
  const r = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'model_groups.json'), 'utf8'));
  r.groups.forEach((g, i) => {
    assert.ok(g.models.length <= 5, '组' + i + ' 超过5个');
    if (i < r.groups.length - 1) assert.strictEqual(g.models.length, 5, '组' + i + ' 非末组不足5个');
  });
});

t('模型不重复（跨组去重）', () => {
  const r = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'model_groups.json'), 'utf8'));
  const seen = {}, dup = [];
  r.groups.forEach(g => g.models.forEach(m => { if (seen[m.m]) dup.push(m.m); seen[m.m] = 1; }));
  assert.strictEqual(dup.length, 0, '重复: ' + dup.join(','));
});

t('三项有效模型都来自实测 ok=true', () => {
  const r = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'model_groups.json'), 'utf8'));
  const okSet = {};
  r.validity.forEach(v => { if (v.ok) okSet[v.m + '@' + v.gw] = 1; });
  r.groups.forEach(g => g.models.forEach(m => assert.ok(okSet[m.m + '@' + m.gw], m.m + '(' + m.gw + ') 未在有效性报告中标记 ok')));
});

t('三网关都有贡献（容灾穿插前提）', () => {
  const r = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'model_groups.json'), 'utf8'));
  const gws = {};
  r.groups.forEach(g => g.models.forEach(m => gws[m.gw] = 1));
  assert.ok(gws.a2a && gws.fl && gws.ofm, '网关覆盖不足: ' + Object.keys(gws).join(','));
});

t('网关穿插：至少一组含≥2个不同网关', () => {
  const r = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'model_groups.json'), 'utf8'));
  const mixed = r.groups.filter(g => new Set(g.models.map(m => m.gw)).size >= 2);
  assert.ok(mixed.length >= 3, '穿插组不足: ' + mixed.length);
});

t('视觉标记模型存在且 v=1', () => {
  const r = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'model_groups.json'), 'utf8'));
  const vmCount = r.groups.reduce((n, g) => n + g.models.filter(m => m.v === 1).length, 0);
  assert.ok(vmCount >= 1, '无视觉模型');
});

t('报告含 note 说明运行时切换口径', () => {
  const r = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'model_groups.json'), 'utf8'));
  assert.ok(/组内.*下一个|整组.*下一组/.test(r.note || ''), 'note 缺切换口径');
});

t('日志文件存在且含 PROBE/GROUP 记录', () => {
  const txt = fs.readFileSync(path.join(ROOT, 'data', 'model_pool.log'), 'utf8');
  assert.ok(/PROBE START/.test(txt));
  assert.ok(/GROUP 生成/.test(txt));
  assert.ok(/PROBE DONE/.test(txt));
});

t('switch 命令追加 SWITCH 日志（隔离目录，不污染真实数据）', () => {
  const os = require('os');
  const tdir = fs.mkdtempSync(path.join(os.tmpdir(), 'qd6mp-switch-'));
  const cp = require('child_process').spawnSync(process.execPath,
    [path.join(ROOT, 'scripts', 'model_pool.js'), 'switch', JSON.stringify({ group: 0, model: 'test-model', kind: 'timeout', action: 'next-in-group' })],
    { cwd: ROOT, encoding: 'utf8', env: Object.assign({}, process.env, { QD6_DATA: tdir }) });
  assert.strictEqual(cp.status, 0, cp.stderr);
  const log = fs.readFileSync(path.join(tdir, 'model_pool.log'), 'utf8');
  assert.ok(/SWITCH group=1 model=test-model kind=timeout action=next-in-group/.test(log));
});

console.log('\n结果: PASS ' + pass + ' / FAIL ' + fail);
process.exit(fail ? 1 : 0);
