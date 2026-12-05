/* v3.15.2 多设备错题同步 · 服务端端到端（真实 server.js）
   验证：错题 dev 设备标签 / source / variants 经 /api/admin/detail 完整透出，
        两台设备先后写错题库（模拟 409 合并后的数据形态），管理员聚合可见。 */
'use strict';
const { spawn } = require('child_process');
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.resolve(__dirname, '..', '..');
const DATA = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'qd6-md-')), 'data');
const PORT = 8898;

let passed = 0, failed = 0;
function chk(name, cond, extra) {
  if (cond) { passed++; console.log('  ✓', name); }
  else { failed++; console.log('  ✗', name, extra !== undefined ? '→ ' + JSON.stringify(extra).slice(0, 300) : ''); }
}
function req(method, p, body, token) {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? null : JSON.stringify(body);
    const r = http.request({
      host: '127.0.0.1', port: PORT, path: p, method,
      headers: Object.assign(
        { 'Content-Type': 'application/json' },
        data ? { 'Content-Length': Buffer.byteLength(data) } : {},
        token ? { Authorization: 'Bearer ' + token } : {})
    }, res => {
      let s = '';
      res.on('data', c => s += c);
      res.on('end', () => { try { resolve({ code: res.statusCode, body: JSON.parse(s) }); } catch (e) { resolve({ code: res.statusCode, body: s }); } });
    });
    r.on('error', reject);
    if (data) r.write(data);
    r.end();
  });
}

(async () => {
  const srv = spawn('node', [path.join(ROOT, 'server', 'server.js')], {
    env: Object.assign({}, process.env, { PORT: String(PORT), QD6_DATA: DATA }),
    stdio: ['ignore', 'pipe', 'pipe']
  });
  srv.stderr.on('data', d => console.error('[srv-err]', String(d).trim()));
  for (let i = 0; i < 40; i++) {
    try { await req('GET', '/api/ping'); break; } catch (e) { await new Promise(r => setTimeout(r, 150)); }
  }

  console.log('── 管理员与账号 ──');
  let r = await req('POST', '/api/login', { phone: '13455656547', pass: 'Change@Me2026' });
  chk('预置管理员可登录', r.code === 200 && r.body.user.role === 'admin', r);
  const tokAdmin = r.body.token;
  r = await req('POST', '/api/register', { phone: '13800002001', name: '多设备娃', pass: 'Aa1#bcdefg' });
  chk('注册测试账号', r.code === 200, r);
  const tokA = r.body.token;

  console.log('── 设备 A 写错题（带 dev 标签）──');
  const stateA = {
    name: '多设备娃',
    books: { qd6a: {
      lit: {}, st: { 1: { att: 2, cor: 1 } }, days: { '2026-12-05': { att: 2, cor: 1 } },
      wrong: [{
        q: '3/4 + 1/2 = ?', ops: null, ans: '5/4', exp: '通分', unit: '1', kp: '分数加法',
        proc: 0, user: '7/8', ts: 1760000000000, due: '2026-12-06', done: false,
        dev: { id: 'devA001', name: 'iPhone' }
      }],
      recent: []
    } },
    wrong: [{
      q: '3/4 + 1/2 = ?', ops: null, ans: '5/4', exp: '通分', unit: '1', kp: '分数加法',
      proc: 0, user: '7/8', ts: 1760000000000, due: '2026-12-06', done: false,
      dev: { id: 'devA001', name: 'iPhone' }
    }]
  };
  r = await req('PUT', '/api/state', { rev: 0, data: stateA }, tokA);
  chk('设备 A 写存档 rev=0→1', r.code === 200 && r.body.rev === 1, r);

  console.log('── 设备 B 同题标记已清（模拟 409 合并后的形态）──');
  /* 设备 B 拿旧 rev 写 → 409 → 合并远端（done=true 覆盖未清）→ 用新 rev 写回。
     合并逻辑在前端 mergeState（已单测），这里直接提交合并结果验证服务端接受与 detail 透出。 */
  r = await req('PUT', '/api/state', { rev: 0, data: stateA }, tokA);
  chk('设备 B 旧 rev 写返回 409', r.code === 409, r);
  const mergedB = JSON.parse(JSON.stringify(stateA));
  mergedB.wrong[0].done = true;
  mergedB.wrong[0].dev = { id: 'devB002', name: 'iPad' }; /* 合并后状态来自设备 B */
  mergedB.books.qd6a.wrong[0].done = true;
  mergedB.books.qd6a.wrong[0].dev = { id: 'devB002', name: 'iPad' };
  r = await req('PUT', '/api/state', { rev: r.body.rev, data: mergedB }, tokA);
  chk('合并后用新 rev 写成功', r.code === 200, r);

  console.log('── 管理员 detail 透出设备标签与变式题 ──');
  r = await req('GET', '/api/admin/detail/13800002001', undefined, tokAdmin);
  chk('管理员可读 detail', r.code === 200 && r.body.ok === 1, r.body);
  const w0 = (r.body.wrong || [])[0] || {};
  chk('错题带 dev 设备标签', w0.dev && w0.dev.id === 'devB002' && w0.dev.name === 'iPad', w0.dev);
  chk('错题 done 状态合并后为已清', w0.done === true, w0.done);
  chk('错题带 source 字段（可为 null）', 'source' in w0, w0);
  chk('错题带 variants 字段（可为 null）', 'variants' in w0, w0);

  console.log('── 拍照错题 + 变式题透出 ──');
  const stateC = JSON.parse(JSON.stringify(mergedB));
  stateC.wrong.push({
    q: '拍照题：长方形周长', ops: ['30', '34', '40'], ans: '34',
    exp: '(8+9)×2=34', unit: '3', kp: '周长', user: '40', ts: 1760000500000,
    due: '2026-12-06', done: false, source: 'photo',
    dev: { id: 'devA001', name: 'iPhone' },
    analysis: { wrongReason: '公式记错', steps: ['算出长宽', '套周长公式'], knowledge: ['周长'] },
    variants: [{ stem: '正方形边长 7 周长', ops: null, ans: '28', exp: '7×4' }]
  });
  stateC.books.qd6a.wrong = stateC.wrong;
  let lastRev = await (async () => { const c = await req('GET', '/api/state', undefined, tokA); return c.body.rev; })();
  r = await req('PUT', '/api/state', { rev: lastRev, data: stateC }, tokA);
  if (r.code === 409) {   /* 极端情况下 rev 又变了，重读重试一次 */
    const cur = await req('GET', '/api/state', undefined, tokA);
    r = await req('PUT', '/api/state', { rev: cur.body.rev, data: stateC }, tokA);
  }
  chk('写入拍照错题成功', r.code === 200, r);
  r = await req('GET', '/api/admin/detail/13800002001', undefined, tokAdmin);
  const photo = (r.body.wrong || []).filter(w => w.source === 'photo');
  chk('管理员看到拍照错题', photo.length === 1, photo.length);
  chk('拍照错题带变式题 variants', photo[0] && Array.isArray(photo[0].variants) && photo[0].variants.length === 1, photo[0] && photo[0].variants);
  chk('拍照错题 dev=设备A', photo[0] && photo[0].dev && photo[0].dev.id === 'devA001', photo[0] && photo[0].dev);

  console.log('── 做题流水仍带设备（回归）──');
  r = await req('GET', '/api/admin/logs/detail?phone=13800002001', undefined, tokAdmin);
  chk('流水 detail 可访问', r.code === 200 && r.body.ok === 1, r.body);

  console.log('\n结果：' + passed + ' 通过 / ' + failed + ' 失败');
  try { fs.rmSync(DATA, { recursive: true, force: true }); } catch (e) {}
  srv.kill();
  process.exit(failed ? 1 : 0);
})().catch(e => { console.error('测试框架异常', e); process.exit(2); });
