/* ============================================================
   v1.3 做题流水日志同步 · 前端单元测试
   验证：设备指纹持久、离线入队缓存、上线补传、批处理
   用 vm 加载 index.html 的日志函数（deviceId/logEnqueue/logFlush）
   ============================================================ */
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const html = fs.readFileSync(path.join(__dirname, '..', '..', 'index.html'), 'utf8');
const SEQ = [];
{ const re = /<script(?:\s+src="([^"]+)")?\s*>([\s\S]*?)<\/script>/g; let m; while ((m = re.exec(html))) SEQ.push({ src: m[1] || null, code: m[2] }); }
let MAIN = '';
SEQ.forEach(s => { if (!s.src) MAIN += s.code + '\n'; });

const store = new Map();
const localStorageMock = {
  getItem: k => store.has(k) ? store.get(k) : null,
  setItem: (k, v) => store.set(k, String(v)),
  removeItem: k => store.delete(k),
  clear: () => store.clear(),
  key: i => [...store.keys()][i] ?? null,
  get length() { return store.size; }
};
function mkEl() { return { innerHTML: '', value: '', classList: { add() {}, remove() {}, toggle() {} }, addEventListener() {}, appendChild() {}, setAttribute() {}, getAttribute() { return null; }, style: {} }; }
const els = {};
const document = {
  getElementById: id => els[id] || (els[id] = mkEl()),
  querySelector: () => null, querySelectorAll: () => [], createElement: () => mkEl(),
  addEventListener: () => {}, body: mkEl(), head: mkEl(), documentElement: mkEl(),
  readyState: 'complete'
};

const fetchCalls = [];
let cloudOn = false;
const sandbox = {
  console: { log() {}, warn() {}, error() {}, info() {} },
  localStorage: localStorageMock,
  document,
  navigator: { userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0) AppleWebKit/605.1.15' },
  Date, Math, JSON, Object, Array, String, Number, Boolean, RegExp, Error, Promise,
  parseInt, parseFloat, isNaN, isFinite, setTimeout, clearTimeout, setInterval: () => 1, clearInterval: () => {},
  encodeURIComponent, decodeURIComponent,
  fetch: (url, opts) => {
    fetchCalls.push({ url, opts: JSON.parse(JSON.stringify(opts || {})) });
    if (cloudOn) return Promise.resolve({ json: () => Promise.resolve({ ok: 1, accepted: 1, skipped: 0 }) });
    return Promise.reject(new Error('offline'));
  },
  lsGet: (k) => localStorageMock.getItem(k),
  lsSet: (k, v) => localStorageMock.setItem(k, String(v)),
  cloudBase: () => '/api',
  CUR: null, CLOUD: { on: false, token: null },
};
sandbox.window = sandbox; sandbox.globalThis = sandbox
vm.createContext(sandbox);
/* 注入前置函数（直接用 sandbox.localStorage，避免外部引用） */
vm.runInContext(`
  lsGet = function(k){ try { return localStorage.getItem(k); } catch(e){} return null; };
  lsSet = function(k,v){ try { localStorage.setItem(k, String(v)); return true; } catch(e){} return false; };
  cloudBase = function(){ return '/api'; };
`, sandbox);

/* 提取日志模块（deviceId..setInterval 30000）执行 */
const m = MAIN.match(/function deviceId\(\)[\s\S]*?setInterval\(function\(\)\{[\s\S]*?\},30000\);/);
assert.ok(m, '日志模块未找到');
vm.runInContext(m[0], sandbox);

let pass = 0, fail = 0;
function t(name, fn) {
  try { fn(); console.log('  ✓', name); pass++; }
  catch (e) { console.error('  ✗', name, '→', e.message); fail++; }
}

console.log('== 1. 设备指纹 ==');
t('deviceId 持久（两次一致）', () => {
  assert.strictEqual(sandbox.deviceId(), sandbox.deviceId());
});
t('deviceName 解析 iPhone', () => {
  assert.strictEqual(sandbox.deviceName(), 'iPhone');
});
t('uuidV4 格式正确', () => {
  assert.ok(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(sandbox.uuidV4()));
});

console.log('== 2. 离线入队缓存 ==');
t('离线 logEnqueue 入队不上传', () => {
  fetchCalls.length = 0; cloudOn = false;
  sandbox.CLOUD.on = false;
  sandbox.logEnqueue({ bookId: 'qd6a', unit: '1', kp: 'qd6a-1-2', q: '1+1=?', userAns: '2', stdAns: '2', correct: true, timeMs: 1000 });
  const q = sandbox.logQueue();
  assert.strictEqual(q.length, 1);
  assert.strictEqual(fetchCalls.length, 0);
  assert.ok(q[0].uuid && q[0].deviceId && q[0].deviceName === 'iPhone' && q[0].bookId === 'qd6a');
});
t('队列上限 500', () => {
  for (let i = 0; i < 600; i++) sandbox.logEnqueue({ q: 't' + i });
  const q = sandbox.logQueue();
  assert.ok(q.length <= 500 && q.length > 400);
});

console.log('== 3. 上线补传 ==');
t('云端可用 logEnqueue 触发上传', () => {
  fetchCalls.length = 0; cloudOn = true;
  sandbox.CLOUD.on = true; sandbox.CLOUD.token = { t: 'test-token' }; sandbox.CUR = { phone: '18353680604' };
  sandbox.logEnqueue({ q: 'new1', correct: false });
  assert.ok(fetchCalls.length >= 1);
  const c = fetchCalls.find(x => x.url === '/api/logs/sync');
  assert.ok(c, '调用了 /api/logs/sync');
  assert.strictEqual(c.opts.headers['Authorization'], 'Bearer test-token');
  assert.ok(Array.isArray(c.opts.body && c.opts.body.logs ? c.opts.body.logs : JSON.parse(c.opts.body).logs));
});
t('logFlush 空队列不调 fetch', () => {
  fetchCalls.length = 0;
  const before = sandbox.logQueue().length;
  sandbox.logFlush();
  assert.strictEqual(fetchCalls.length, 0);
});

console.log('\n结果: ' + pass + ' 通过, ' + fail + ' 失败');
process.exit(fail ? 1 : 0);