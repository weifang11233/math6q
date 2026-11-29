/* ============================================================
   v1.3 做题流水日志模块 · 独立单元测试
   验证：去重(幂等)、乐观锁冲突、聚合统计、分页、单账号明细
   构造最小运行环境（mock enqueued/rollBackup/atomicWrite/findU）
   用临时目录隔离存储，不依赖 NAS 与完整 server.js
   ============================================================ */
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const os = require('os');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'qd6logs-'));
const DATA = path.join(tmp, 'data');
const LDIR = path.join(DATA, 'logs');
fs.mkdirSync(LDIR, { recursive: true });

/* ---- mock 基础设施（与真实 server.js 一致的最小实现）---- */
const chains = new Map();
function enqueued(file, fn) {
  const prev = chains.get(file) || Promise.resolve();
  const next = prev.then(fn, fn);
  chains.set(file, next);
  return next;
}
function rollBackup(file) {
  try {
    if (fs.existsSync(file)) {
      const b1 = file + '.bak1', b2 = file + '.bak2';
      if (fs.existsSync(b1)) fs.copyFileSync(b1, b2);
      fs.copyFileSync(file, b1);
    }
  } catch (e) { }
}
function atomicWrite(file, obj) {
  const dir = path.dirname(file);
  fs.mkdirSync(dir, { recursive: true });
  const tmp2 = file + '.tmp';
  fs.writeFileSync(tmp2, JSON.stringify(obj));
  try { fs.renameSync(tmp2, file); } catch (e) { fs.copyFileSync(tmp2, file); fs.unlinkSync(tmp2); }
}

/* 用户表（findU 依赖） */
const USERS = {
  ver: 2, rev: 1, users: [
    { phone: '13455656547', role: 'admin', name: '管理员' },
    { phone: '18353680604', role: 'user', name: '王慧佳' },
    { phone: '15762525556', role: 'user', name: '刘宬豪' },
  ]
};
function findU(phone) { return USERS.users.find(x => x.phone === phone); }

/* 注入到日志模块上下文 */
const ctx = {
  path, fs, Date, JSON, Object, Array, String, Number,
  crypto: require('crypto'),
  enqueued, rollBackup, atomicWrite, findU,
  DATA, LDIR, USERS, LOG_VER: 1, LOG_PAGE_MAX: 500,
  crypto: require('crypto'),
};
ctx.logFilePath = function (phone) {
  if (!/^1\d{10}$/.test(phone)) throw new Error('非法手机号');
  return path.join(LDIR, 'qd6_logs_' + phone + '.json');
};

/* 用 vm 执行日志模块源码（从已部署的新版 server.js 提取该段） */
const vm = require('vm');
const SRV = path.join(__dirname, '..', '..', 'log_module.js');
let modCode = fs.readFileSync(SRV, 'utf8');
/* 日志模块里引用的 enqueued/rollBackup/atomicWrite/findU/LDIR/LOG_VER/LOG_PAGE_MAX 由 ctx 提供 */
vm.createContext(ctx);
vm.runInContext(modCode, ctx);

let pass = 0, fail = 0;
function t(name, fn2) {
  const p = Promise.resolve().then(fn2);
  return p.then(() => { console.log('  ✓', name); pass++; },
    (e) => { console.error('  ✗', name, '→', e.message); fail++; });
}

(async () => {
  console.log('== 1. 写入与去重 ==');
  await t('首次写入5条 accepted=5', async () => {
    const logs = [1, 2, 3, 4, 5].map(i => ({
      uuid: 'uuid-' + i, phone: '18353680604', deviceId: 'dev-1',
      deviceName: 'iPhone', bookId: 'qd6a', unit: '1', kp: 'qd6a-1-2',
      q: '题目' + i, userAns: '答' + i, stdAns: '答' + i, correct: i % 2 === 0,
      timeMs: 1000 * i, submitTs: Date.now()
    }));
    const r = await ctx.logWrite('18353680604', logs, 0);
    assert.strictEqual(r.accepted, 5);
    assert.strictEqual(r.skipped, 0);
  });
  await t('重复提交同uuid skipped=1 accepted=0', async () => {
    const logs = [{ uuid: 'uuid-1', phone: '18353680604', q: '题目1' }];
    const r = await ctx.logWrite('18353680604', logs, 1);
    assert.strictEqual(r.accepted, 0);
    assert.strictEqual(r.skipped, 1);
  });
  await t('乐观锁：错误rev返回409', async () => {
    const logs = [{ uuid: 'uuid-99', phone: '18353680604', q: 'x' }];
    const r = await ctx.logWrite('18353680604', logs, 999);
    assert.strictEqual(r.code, 409);
    assert.strictEqual(r.body.err, 'conflict');
  });
  await t('部分去重：新3条+重复2条 accepted=3 skipped=2', async () => {
    const logs = [1, 2, 6, 7, 8].map(i => ({
      uuid: 'uuid-' + i, phone: '18353680604', q: '题目' + i
    }));
    const r = await ctx.logWrite('18353680604', logs, 1);
    assert.strictEqual(r.accepted, 3);
    assert.strictEqual(r.skipped, 2);
    assert.strictEqual(r.rev, 2);   // rev 从 0→1→2，只加一次
  });

  console.log('== 2. 聚合查询 ==');
  await t('adminLogsQuery 返回全部8条', () => {
    const r = ctx.adminLogsQuery({});
    assert.strictEqual(r.total, 8);
    assert.strictEqual(r.logs.length, 8);
  });
  await t('按 correct 过滤', () => {
    const r = ctx.adminLogsQuery({ correct: true });
    assert.ok(r.total > 0);
    r.logs.forEach(l => assert.strictEqual(l.correct, true));
  });
  await t('按手机号过滤', () => {
    const r = ctx.adminLogsQuery({ phone: '18353680604' });
    assert.strictEqual(r.total, 8);
  });
  await t('分页 limit=3', () => {
    const r = ctx.adminLogsQuery({ limit: 3 });
    assert.strictEqual(r.logs.length, 3);
    assert.ok(r.nextCursor);
    const r2 = ctx.adminLogsQuery({ limit: 3, cursor: r.nextCursor });
    assert.strictEqual(r2.logs.length, 3);
  });

  console.log('== 3. 统计 ==');
  await t('adminLogsStats 总题量/设备/每日', () => {
    const r = ctx.adminLogsStats({});
    assert.strictEqual(r.total, 8);
    /* 5条dev-1|iPhone + 3条unknown|Unknown Device = 2个设备 */
    assert.strictEqual(r.devices, 2);
    assert.ok(r.byDay.length > 0);
    assert.ok(r.byKP.length > 0);
  });

  console.log('== 4. 单账号明细 ==');
  await t('adminLogDetail 返回全部', () => {
    const r = ctx.adminLogDetail('18353680604');
    assert.strictEqual(r.total, 8);
    assert.strictEqual(r.logs.length, 8);
  });
  await t('单账号明细未知账号返回ok:0', () => {
    const r = ctx.adminLogDetail('13999999999');
    assert.strictEqual(r.ok, 0);
  });

  console.log('\n结果: ' + pass + ' 通过, ' + fail + ' 失败');
  process.exit(fail ? 1 : 0);
})();