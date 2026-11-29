/* 端到端测试：起含日志模块的 server.js（隔离数据+端口），验证完整链路
   链路：登录 → 上传日志 → 连续批次(rev追踪) → 去重 → 查询 → 管理员聚合/统计/明细
   用预置的测试用户与管理员 */
'use strict';
const { spawn } = require('child_process');
const http = require('http');
const path = require('path');
const fs = require('fs');
const os = require('os');
const crypto = require('crypto');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'qd6e2e-'));
const DATA = path.join(tmp, 'data');
const SRV = path.join(os.tmpdir(), 'e2e_api', 'server.js');   // 含日志模块的 server.js
const PORT = 3988;

function hashPass(salt, pass) { return crypto.createHash('sha256').update(salt + '::' + pass, 'utf8').digest('hex'); }

fs.mkdirSync(path.join(DATA, 'state'), { recursive: true });
fs.mkdirSync(path.join(DATA, 'logs'), { recursive: true });
fs.mkdirSync(path.join(DATA, 'reports'), { recursive: true });
const salt = 'aaaaaaaaaaaaaaaa';
const users = { ver: 2, rev: 1, users: [
  { phone: '18353680604', role: 'user', name: '测试用户', salt, hash: hashPass(salt, 'User@2026pass'), regAt: '2026-01-01', lastLogin: null, failN: 0 },
  { phone: '13455656547', role: 'admin', name: '管理员', salt, hash: hashPass(salt, 'Admin@2026pass'), regAt: '2026-01-01', lastLogin: null, failN: 0 },
] };
fs.writeFileSync(path.join(DATA, 'users.json'), JSON.stringify(users));
fs.writeFileSync(path.join(DATA, 'sessions.json'), JSON.stringify({ tokens: {} }));

function req(p, method, body, token) {
  return new Promise((resolve, reject) => {
    const data = body ? JSON.stringify(body) : null;
    const r = http.request({
      host: '127.0.0.1', port: PORT, path: p, method,
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: 'Bearer ' + token } : {}),
        ...(data ? { 'Content-Length': Buffer.byteLength(data) } : {}),
      }
    }, res => {
      let b = '';
      res.on('data', c => b += c);
      res.on('end', () => { try { resolve({ code: res.statusCode, body: JSON.parse(b) }); } catch (e) { resolve({ code: res.statusCode, body: b }); } });
    });
    r.on('error', reject);
    if (data) r.write(data);
    r.end();
  });
}

let pass = 0, fail = 0;
function t(name, cond, extra) {
  if (cond) { console.log('  ✓', name); pass++; }
  else { console.error('  ✗', name, extra || ''); fail++; }
}

(async () => {
  console.log('启动隔离 server.js 端口 ' + PORT);
  const srv = spawn('node', [SRV], { env: Object.assign({}, process.env, { PORT: String(PORT), QD6_DATA: DATA }) });
  srv.stderr.on('data', d => { const s = d.toString(); if (!/EACCES|Unhandled|Error: listen/.test(s)) console.log('[srv]', s.trim()); });

  let ready = false;
  for (let i = 0; i < 30; i++) {
    try { const r = await req('/api/ping', 'GET'); if (r.code === 200) { ready = true; break; } } catch (e) { }
    await new Promise(res => setTimeout(res, 300));
  }
  t('服务启动并 ping 通', ready);

  console.log('== 1. 登录 ==');
  const lgUser = await req('/api/login', 'POST', { phone: '18353680604', pass: 'User@2026pass' });
  t('普通用户登录成功', lgUser.code === 200 && lgUser.body.ok === 1, JSON.stringify(lgUser.body));
  const userToken = lgUser.body.token;
  const lgAdmin = await req('/api/login', 'POST', { phone: '13455656547', pass: 'Admin@2026pass' });
  t('管理员登录成功', lgAdmin.code === 200 && lgAdmin.body.ok === 1);
  const adminToken = lgAdmin.body.token;

  console.log('== 2. 第一批上传（rev=0） ==');
  const now = Date.now();
  const batch1 = [1, 2, 3].map(i => ({ uuid: 'e2e-' + now + '-a' + i, deviceId: 'dev-1', deviceName: 'iPhone', bookId: 'qd6a', unit: '1', kp: 'qd6a-1-2', q: '题' + i, userAns: '答' + i, stdAns: '答' + i, correct: true, timeMs: 1000 * i, mode: 'unit', submitTs: now + i }));
  const up1 = await req('/api/logs/sync', 'POST', { logs: batch1, rev: 0 }, userToken);
  t('第一批 accepted=3', up1.code === 200 && up1.body.accepted === 3, JSON.stringify(up1.body));
  const rev1 = up1.body.rev;
  t('服务端返回新 rev', typeof rev1 === 'number' && rev1 > 0, 'rev=' + rev1);

  console.log('== 3. 连续批次（前端 rev 追踪：用上批返回的 rev） ==');
  const batch2 = [4, 5].map(i => ({ uuid: 'e2e-' + now + '-b' + i, deviceId: 'dev-1', deviceName: 'iPhone', bookId: 'qd6a', unit: '1', kp: 'qd6a-1-2', q: '题' + i, userAns: '答' + i, stdAns: '答' + i, correct: false, timeMs: 2000 * i, mode: 'unit', submitTs: now + i + 10 }));
  const up2 = await req('/api/logs/sync', 'POST', { logs: batch2, rev: rev1 }, userToken);
  t('连续批次 accepted=2（不因旧rev冲突）', up2.code === 200 && up2.body.accepted === 2, JSON.stringify(up2.body));
  const rev2 = up2.body.rev;
  t('累计 rev 递增', typeof rev2 === 'number' && rev2 > rev1, 'rev=' + rev2);

  console.log('== 4. rev 冲突处理（旧 rev 重发 → 409 返回服务端最新） ==');
  const batch3 = [{ uuid: 'e2e-' + now + '-c1', deviceId: 'dev-1', q: '冲突题' }];
  const up3 = await req('/api/logs/sync', 'POST', { logs: batch3, rev: 1 }, userToken);
  const up3code = up3.code;
  const up3rev = up3.body?.rev;
  const up3logs = up3.body?.logs;
  console.log('  up3.code:', up3code, 'up3.body.rev:', up3rev, 'logs.len:', up3logs?.length);
  t('旧rev返回409', up3code === 409, 'code=' + up3code);
  t('409返回服务端最新rev(' + up3rev + ' vs ' + rev2 + ')', up3rev === rev2, 'rev=' + up3rev);
  // 批1=3条 + 批2=2条 = 5条
  t('409返回服务端已有logs(用于客户端合并)', Array.isArray(up3logs) && up3logs.length === 5, 'logs.len=' + (up3logs?.length ?? 'n/a'));

  console.log('== 5. 去重（带正确 rev 重发同 uuid） ==');
  const up4 = await req('/api/logs/sync', 'POST', { logs: [batch1[0]], rev: rev2 }, userToken);
  t('重复提交 accepted=0 skipped=1', up4.body.accepted === 0 && up4.body.skipped === 1, JSON.stringify(up4.body));

  console.log('== 6. 用户查询 ==');
  const myLogs = await req('/api/logs?limit=100', 'GET', null, userToken);
  t('查询到自己5条', myLogs.body.total === 5, String(myLogs.body.total));

  console.log('== 7. 越权保护 ==');
  const noAuth = await req('/api/admin/logs', 'GET', null, userToken);
  t('普通用户访问admin返回403', noAuth.code === 403, String(noAuth.code));

  console.log('== 8. 管理员聚合 ==');
  const adminLogs = await req('/api/admin/logs', 'GET', null, adminToken);
  t('管理员查到5条', adminLogs.body.total === 5, String(adminLogs.body.total));
  t('日志含设备/用时/结果', adminLogs.body.logs[0] && adminLogs.body.logs[0].deviceId === 'dev-1' && adminLogs.body.logs[0].timeMs > 0, JSON.stringify(adminLogs.body.logs && adminLogs.body.logs[0]));

  console.log('== 9. 管理员统计 ==');
  const stats = await req('/api/admin/logs/stats', 'GET', null, adminToken);
  t('统计 total=5', stats.body.total === 5, String(stats.body.total));
  t('统计 devices=1', stats.body.devices === 1, String(stats.body.devices));
  t('统计含异常指标', stats.body.anomalies && typeof stats.body.anomalies.shortTime === 'number', JSON.stringify(stats.body.anomalies));

  console.log('== 10. 管理员单账号明细 ==');
  const detail = await req('/api/admin/logs/detail?phone=18353680604', 'GET', null, adminToken);
  t('单账号明细 total=5', detail.body.total === 5, String(detail.body.total));

  console.log('\n结果: ' + pass + ' 通过, ' + fail + ' 失败');
  srv.kill();
  process.exit(fail ? 1 : 0);
})();