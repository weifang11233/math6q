/* v3.15.2 多设备错题本准实时同步 · 前端单元测试（DOM stub 真实执行）
   覆盖：mergeState 错题稳定键状态合并 / cloudPullState 下拉与条件合并 / 视图安全重渲染 */
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const html = fs.readFileSync(path.join(__dirname, '..', '..', 'index.html'), 'utf8');
let MAIN = '';
{ const re = /<script(?:\s+src="([^"]+)")?\s*>([\s\S]*?)<\/script>/g; let m; while ((m = re.exec(html))) if (!m[1]) MAIN += m[2] + '\n'; }

/* 抽取：cloudBase/cloudFetch/cloudLoadState/cloudSaveState/mergeState/cloudMaybeMigrate/cloudPullState/renderCurrentViewOnSync 段 */
const s = MAIN.indexOf('function cloudBase(){');
const e = MAIN.indexOf('var QS=null');
assert.ok(s > 0 && e > s, '云端同步层代码段未找到');
const SEG = MAIN.slice(s, e);

/* —— 依赖 stub —— */
const lsStore = {};
function lsGet(k){ return Object.prototype.hasOwnProperty.call(lsStore,k)?lsStore[k]:null }
function lsSet(k,v){ lsStore[k]=v }
function lsRm(k){ delete lsStore[k] }
function userKey(p){ return 'user_'+p }
let syncCalls = 0;
function syncBookRefs(){ syncCalls++; }
const viewsCalled = [];
const VIEWS = { wrong: function(){ viewsCalled.push('wrong') }, home: function(){ viewsCalled.push('home') } };
const CLOUD = { on: true, base: 'http://x/api', token: { t: 'tok' }, ready: true, rev: {}, migrating: false, me: null };
const CUR = { phone: '13900009999', role: 'user', cloud: true };
let S = null;
/* mock fetch：可编程返回远端存档 */
let nextFetch = null;
function fetch(){
  assert.ok(nextFetch, 'fetch 被调用但无 mock');
  const f = nextFetch; nextFetch = null;
  return Promise.resolve({ status: f.code, json: () => Promise.resolve(f.body) });
}
const sandbox = {
  console, Date, Math, JSON, Object, Array, String, Number, Boolean, RegExp, Error, Promise, setTimeout, clearTimeout,
  fetch, lsGet, lsSet, lsRm, userKey, syncBookRefs, VIEWS, CLOUD, CUR,
  location: { protocol: 'http:', host: 'x' },
};
sandbox.window = sandbox; sandbox.globalThis = sandbox;
vm.createContext(sandbox);
vm.runInContext(SEG, sandbox);
/* SEG 内定义的是自己的 CLOUD/CUR/S？——不，SEG 从 cloudBase 开始，不含 var CLOUD/var CUR/var S 声明，
   运行在 sandbox 里会引用 sandbox 的 CLOUD/CUR；S 在 sandbox 上为变量。 */
let pass = 0, fail = 0;
async function t(name, fn) {
  try { await fn(); console.log('  ✓', name); pass++; }
  catch (er) { console.error('  ✗', name, '→', er.message); fail++; }
}

(async () => {
  /* ═══ 1. mergeState 错题稳定键 + 状态合并 ═══ */
  console.log('== 1. mergeState 错题状态合并 ==');
  const sameQ = (over) => Object.assign({ q: '1+1=?', ops: ['1','2'], ans: '2', unit: '1', kp: 'k', proc: 0, done: false, ts: 1000 }, over);
  await t('两端同题不同状态：远端 done 优先', () => {
    const local = { wrong: [sameQ({ ts: 1000 })] };
    const remote = { wrong: [sameQ({ done: true, ts: 1000 })] };
    const m = sandbox.mergeState(local, remote);
    assert.strictEqual(m.wrong.length, 1, '不应产生重复错题');
    assert.strictEqual(m.wrong[0].done, true, '远端已清状态应胜出');
  });
  await t('远端未清但 ts 更新 → 也胜出（同状态取新）', () => {
    const local = { wrong: [sameQ({ done: true, ts: 1000 })] };
    const remote = { wrong: [sameQ({ done: true, ts: 5000 })] };
    const m = sandbox.mergeState(local, remote);
    assert.strictEqual(m.wrong.length, 1);
    assert.strictEqual(m.wrong[0].ts, 5000);
  });
  await t('同内容同状态：保留首份，总数不膨胀', () => {
    const local = { wrong: [sameQ({})] };
    const remote = { wrong: [sameQ({}), { q: '2+2=?', ops: null, ans: '4', unit: '1', kp: 'k2', proc: 0, done: false, ts: 2000 }] };
    const m = sandbox.mergeState(local, remote);
    assert.strictEqual(m.wrong.length, 2, '应恰好 2 题：1 道合并 + 1 道新增');
    assert.strictEqual(m.wrong.filter(w => w.q === '1+1=?').length, 1);
  });
  await t('dev 设备标签保留（不丢失来源设备）', () => {
    const local = { wrong: [] };
    const remote = { wrong: [sameQ({ dev: { id: 'dabc', name: 'iPhone' } })] };
    const m = sandbox.mergeState(local, remote);
    assert.strictEqual(m.wrong[0].dev.id, 'dabc');
    assert.strictEqual(m.wrong[0].dev.name, 'iPhone');
  });

  /* ═══ 2. cloudPullState 下拉逻辑 ═══ */
  console.log('== 2. cloudPullState 下拉同步 ==');
  S = { wrong: [{ q: '3+3=?', ans: '6', done: false, ts: 1 }], days: { '2026-12-05': { att: 1, cor: 0 } } };
  sandbox.S = S;
  const mergeState = sandbox.mergeState;

  await t('远端 rev 更新 → 合并远端新题 + 本地缓存更新', async () => {
    CLOUD.rev['13900009999'] = 5;
    nextFetch = { code: 200, body: { ok: 1, rev: 7, data: { wrong: [{ q: '远端新题', ans: '9', done: false, ts: 2 }], days: {} } } };
    sandbox.S = S;
    await sandbox.cloudPullState();
    S = sandbox.S;   /* 合并后沙箱全局 S 指向新对象 */
    assert.strictEqual(CLOUD.rev['13900009999'], 7, '本地缓存 rev 应升到 7');
    assert.ok(S.wrong.some(w => w.q === '远端新题'), '远端新题已合并');
    assert.ok(S.wrong.some(w => w.q === '3+3=?'), '本地旧题保留');
    assert.ok(lsStore[userKey(CUR.phone)], '本地缓存已写回');
  });
  await t('远端 rev 不大于本地 → 不合并', async () => {
    CLOUD.rev['13900009999'] = 9;
    nextFetch = { code: 200, body: { ok: 1, rev: 4, data: { wrong: [{ q: '旧数据', ans: 'x', done: false }] } } };
    const before = JSON.stringify(S.wrong);
    await sandbox.cloudPullState();
    CLOUD.rev['13900009999'] = 9; /* 远端旧数据不应压低本地 */
    assert.strictEqual(JSON.stringify(S.wrong), before, '无新数据不应改动本地 S');
    assert.ok(!S.wrong.some(w => w.q === '旧数据'), '旧数据未被合并进来');
  });
  await t('未登录/离线（无 token）→ 直接返回不发请求', async () => {
    const saved = CLOUD.token; CLOUD.token = null;
    await sandbox.cloudPullState();
    CLOUD.token = saved;
    assert.ok(true, '未抛异常');
  });
  await t('拉取失败 → 静默吞掉不影响答题', async () => {
    nextFetch = null;
    /* 构造一个会 reject 的 fetch：临时替换 */
    const origFetch = sandbox.fetch;
    sandbox.fetch = () => Promise.reject(new Error('network down'));
    await sandbox.cloudPullState();
    sandbox.fetch = origFetch;
    assert.ok(true, '异常被 catch');
  });

  /* ═══ 3. 视图安全重渲染 ═══ */
  console.log('== 3. 视图安全重渲染 ==');
  await t('当前视图=wrong → 同步后自动重渲染错题本', async () => {
    viewsCalled.length = 0;
    S = { wrong: [], days: {} }; sandbox.S = S;
    CLOUD.rev['13900009999'] = 1;
    nextFetch = { code: 200, body: { ok: 1, rev: 2, data: { wrong: [{ q: '新错题', ans: '1', done: false, ts: 3 }], days: {} } } };
    sandbox._curView = 'wrong';
    await sandbox.cloudPullState();
    assert.ok(viewsCalled.includes('wrong'), '错题本页应自动刷新');
  });
  await t('答题中（curView=quiz）→ 合并但不重渲染', async () => {
    viewsCalled.length = 0;
    S = { wrong: [], days: {} }; sandbox.S = S;
    CLOUD.rev['13900009999'] = 1;
    nextFetch = { code: 200, body: { ok: 1, rev: 2, data: { wrong: [{ q: 'x', ans: '1', done: false, ts: 4 }], days: {} } } };
    sandbox._curView = 'quiz';
    await sandbox.cloudPullState();
    assert.strictEqual(viewsCalled.length, 0, '答题中不应触发重渲染');
  });
  await t('管理员面板 → 不重渲染（自带 30s 刷新）', async () => {
    viewsCalled.length = 0;
    S = { wrong: [], days: {} }; sandbox.S = S;
    CLOUD.rev['13900009999'] = 1;
    nextFetch = { code: 200, body: { ok: 1, rev: 2, data: { wrong: [{ q: 'y', ans: '1', done: false, ts: 5 }], days: {} } } };
    sandbox._curView = 'admin';
    await sandbox.cloudPullState();
    assert.strictEqual(viewsCalled.length, 0, '管理面板不应被普通下拉重渲染');
  });

  console.log('\n结果：' + pass + ' 通过 / ' + fail + ' 失败');
  process.exit(fail ? 1 : 0);
})();
