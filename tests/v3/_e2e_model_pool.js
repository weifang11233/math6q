/* v3.15 模型池服务端端点端到端：隔离数据+端口起 server.js
   验证：GET /api/model-groups（公开）、POST /api/model-switch（写日志）、
   admin 守卫（refresh/log 401/403）、admin refresh（桩脚本快速）、GET /api/admin/model-pool/log。 */
'use strict';
const { spawn } = require('child_process');
const http = require('http');
const path = require('path');
const fs = require('fs');
const os = require('os');
const crypto = require('crypto');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'qd6mp-'));
const DATA = path.join(tmp, 'data');
const SRV = path.join(__dirname, '..', '..', 'server', 'server.js');
const PORT = 4015;
const STUB = path.join(tmp, 'stub_pool.js');

function hashPass(salt, pass) { return crypto.createHash('sha256').update(salt + '::' + pass, 'utf8').digest('hex'); }
fs.mkdirSync(path.join(DATA, 'state'), { recursive: true });
fs.mkdirSync(path.join(DATA, 'logs'), { recursive: true });
fs.mkdirSync(path.join(DATA, 'reports'), { recursive: true });
const salt = 'bbbbbbbbbbbbbbbb';
fs.writeFileSync(path.join(DATA, 'users.json'), JSON.stringify({ ver: 2, rev: 1, users: [
  { phone: '18353680604', role: 'user', name: '测试用户', salt, hash: hashPass(salt, 'User@2026pass'), regAt: '2026-01-01', lastLogin: null },
  { phone: '13455656547', role: 'admin', name: '管理员', salt, hash: hashPass(salt, 'Admin@2026pass'), regAt: '2026-01-01', lastLogin: null },
] }));
fs.writeFileSync(path.join(DATA, 'sessions.json'), JSON.stringify({ tokens: {} }));
/* 预置分组报告，供 GET /api/model-groups 读取 */
fs.writeFileSync(path.join(DATA, 'model_groups.json'), JSON.stringify({
  ver: 1, ts: Date.now(), groups: [{ idx: 0, models: [{ m: 'm1', ep: '/ai/chat/completions' }] }],
  groupCount: 1, modelCount: 1, sufficient: true, gwStats: { a2a: 1 }, time: 'test', maxAge: 1800000,
}));
/* 桩脚本：被 refresh 调用，模拟写一份新报告后退出 0 */
fs.writeFileSync(STUB, "const fs=require('fs'),path=require('path');const d=process.env.QD6_DATA;fs.writeFileSync(path.join(d,'model_groups.json'),JSON.stringify({ver:1,ts:Date.now(),groups:[{idx:0,models:[{m:'refreshed',ep:'/ai/chat/completions'}]}],groupCount:1,modelCount:1,sufficient:true,gwStats:{a2a:1},time:'stub'}));console.log('RUN OK 1组/1模型');\n");

function req(p, method, body, token) {
  return new Promise((resolve, reject) => {
    const data = body ? JSON.stringify(body) : null;
    const r = http.request({ host: '127.0.0.1', port: PORT, path: p, method,
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}), ...(data ? { 'Content-Length': Buffer.byteLength(data) } : {}) }
    }, res => {
      let b = ''; res.on('data', c => b += c);
      res.on('end', () => { try { resolve({ code: res.statusCode, body: JSON.parse(b) }); } catch (e) { resolve({ code: res.statusCode, body: b }); } });
    });
    r.on('error', reject); if (data) r.write(data); r.end();
  });
}
let pass = 0, fail = 0;
function t(name, cond, extra) { if (cond) { console.log('  ✓', name); pass++; } else { console.error('  ✗', name, extra || ''); fail++; } }

(async () => {
  const env = Object.assign({}, process.env, { PORT: String(PORT), QD6_DATA: DATA, QD6_MP_SCRIPT: STUB });
  const srv = spawn('node', [SRV], { env });
  srv.stderr.on('data', d => { const s = d.toString(); if (!/EACCES|Unhandled|Error: listen/.test(s)) console.log('[srv]', s.trim()); });
  await new Promise(r => setTimeout(r, 1200));

  console.log('=== 服务端模型池端点端到端 ===\n');
  try {
    // 登录
    const u = await req('/api/login', 'POST', { phone: '18353680604', pass: 'User@2026pass' });
    const ad = await req('/api/login', 'POST', { phone: '13455656547', pass: 'Admin@2026pass' });
    t('用户登录成功', u.code === 200 && u.body.ok === 1, JSON.stringify(u.body));
    t('管理员登录成功', ad.code === 200 && ad.body.ok === 1, JSON.stringify(ad.body));
    const ut = u.body.token, at = ad.body.token;

    // 公开读分组
    const g = await req('/api/model-groups', 'GET');
    t('GET /api/model-groups 公开可读', g.code === 200 && g.body.ok === 1 && g.body.groupCount === 1, JSON.stringify(g.body));
    t('分组报告含 maxAge 新鲜度', typeof g.body.maxAge === 'number');

    // 上报失效切换（公开）
    const sw = await req('/api/model-switch', 'POST', { group: 0, model: 'bad-model', gw: 'a2a', kind: 'timeout', action: 'next-group' });
    t('POST /api/model-switch 成功', sw.code === 200 && sw.body.ok === 1, JSON.stringify(sw.body));

    // admin 守卫
    const r0 = await req('/api/admin/model-pool/refresh', 'POST', {});
    const ru = await req('/api/admin/model-pool/refresh', 'POST', {}, ut);
    const l0 = await req('/api/admin/model-pool/log', 'GET');
    t('未登录 refresh → 401', r0.code === 401);
    t('普通用户 refresh → 403', ru.code === 403);
    t('未登录读日志 → 401', l0.code === 401);

    // admin refresh（桩脚本）
    const rf = await req('/api/admin/model-pool/refresh', 'POST', {}, at);
    t('管理员 refresh 成功', rf.code === 200 && rf.body.ok === 1, JSON.stringify(rf.body).slice(0, 200));
    t('refresh 返回新报告', rf.body.report && rf.body.report.groupCount === 1);

    // 读切换日志
    const lg = await req('/api/admin/model-pool/log', 'GET', null, at);
    t('管理员读日志成功', lg.code === 200 && lg.body.ok === 1);
    t('日志含刚才上报的 SWITCH', lg.body.lines.some(l => /SWITCH.*model=bad-model.*action=next-group/.test(l)), JSON.stringify(lg.body.lines.slice(-3)));

  } finally {
    srv.kill();
  }
  console.log('\n结果: PASS ' + pass + ' / FAIL ' + fail);
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error('FATAL', e); process.exit(1); });
