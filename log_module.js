/* ================= v1.3 做题流水日志同步（Log Sync）===============
   目标：采集所有账号在各设备的每题作答记录，支持离线缓存、补传、去重、冲突处理，
        管理员可查看全账号/单账号流水、设备分布、异常巡检。
   存储：data/logs/qd6_logs_<手机号>.json {ver, rev, logs:[], dedupIndex:{uuid:true}}
   一致性：单文件写队列 + 乐观锁 rev + uuid 主键去重（幂等 upsert）
   字段：uuid(客户端主键), phone, deviceId, deviceName, bookId, unit, kp,
         q, userAns, stdAns, correct, timeMs, proc, mode,
         submitTs(客户端时间), serverTs(服务端落盘时间)
   API：
     POST /api/logs/sync          批量上传（需登录，自动去重，返回 {accepted, skipped, rev}）
     GET  /api/logs               查自己流水（需登录，支持 since/cursor 分页）
     GET  /api/admin/logs         管理员全账号流水聚合（按时间倒序，分页）
     GET  /api/admin/logs/stats   管理员统计：设备分布/异常指标/每日题量
     GET  /api/admin/logs/detail  管理员单账号完整流水（含设备/用时/知识点）
     POST /api/admin/logs/rebuild 全量重建去重索引（修复异常用）
   =================================================================== */

const LDIR = path.join(DATA, 'logs');
const LOG_VER = 1;
const LOG_PAGE_MAX = 500;          // 单页最大条数

function logFilePath(phone) {
  if (!/^1\d{10}$/.test(phone)) throw new Error('非法手机号');
  return path.join(LDIR, 'qd6_logs_' + phone + '.json');
}

function logLoad(phone) {
  const f = logFilePath(phone);
  for (const suf of ['', '.bak1', '.bak2']) {
    try {
      const v = JSON.parse(fs.readFileSync(f + suf, 'utf8'));
      if (v && Array.isArray(v.logs)) {
        if (!v.dedupIndex) v.dedupIndex = {};  // 兼容旧文件
        v.logs.forEach(l => { if (l.uuid) v.dedupIndex[l.uuid] = true; });
        return v;
      }
    } catch (e) { }
  }
  return { ver: LOG_VER, rev: 0, logs: [], dedupIndex: {} };
}

function logWrite(phone, logsToAdd, rev) {
  const f = logFilePath(phone);
  return enqueued(f, () => {
    const cur = logLoad(phone);
    if (typeof rev !== 'number' || rev !== cur.rev) {
      return { code: 409, body: { ok: 0, err: 'conflict', rev: cur.rev, logs: cur.logs } };
    }
    let accepted = 0, skipped = 0;
    logsToAdd.forEach(l => {
      if (!l.uuid || cur.dedupIndex[l.uuid]) { skipped++; return; }
      const rec = {
        uuid: l.uuid,
        phone: l.phone,
        deviceId: l.deviceId || 'unknown',
        deviceName: l.deviceName || 'Unknown Device',
        bookId: l.bookId || '',
        unit: l.unit || '',
        kp: l.kp || '',
        q: String(l.q || '').slice(0, 300),
        userAns: String(l.userAns || '').slice(0, 120),
        stdAns: String(l.stdAns || '').slice(0, 120),
        correct: !!l.correct,
        timeMs: Number(l.timeMs) || 0,
        proc: !!l.proc,
        mode: l.mode || 'unit',
        submitTs: Number(l.submitTs) || 0,
        serverTs: Date.now()
      };
      cur.logs.push(rec);
      cur.dedupIndex[l.uuid] = true;
      accepted++;
    });
    if (accepted) {
      cur.rev++;
      cur.savedAt = Date.now();
      rollBackup(f);
      atomicWrite(f, cur);
    }
    return { ok: 1, accepted, skipped, rev: cur.rev };
  });
}

/* 管理员：全账号流水聚合（按 submitTs 倒序，分页） */
function adminLogsQuery(opts) {
  const { fromTs, toTs, phone, correct, mode, bookId, deviceId, limit, cursor } = opts;
  const lim = Math.min(Number(limit) || 100, LOG_PAGE_MAX);
  const all = [];
  USERS.users.forEach(u => {
    if (phone && u.phone !== phone) return;
    const lg = logLoad(u.phone);
    lg.logs.forEach(l => {
      if (fromTs && l.submitTs < fromTs) return;
      if (toTs && l.submitTs > toTs) return;
      if (correct !== undefined && l.correct !== correct) return;
      if (mode && l.mode !== mode) return;
      if (bookId && l.bookId !== bookId) return;
      if (deviceId && l.deviceId !== deviceId) return;
      all.push(l);
    });
  });
  all.sort((a, b) => (b.submitTs || 0) - (a.submitTs || 0));
  /* cursor = 上一页最后一条的 submitTs (ms) + uuid 防同秒翻页 */
  let start = 0;
  if (cursor) {
    const [cs, cu] = cursor.split('|');
    const cts = parseInt(cs, 10), cuu = cu;
    start = all.findIndex(l => l.submitTs < cts || (l.submitTs === cts && l.uuid < cuu));
    if (start < 0) start = all.length;
  }
  const page = all.slice(start, start + lim);
  const nextCursor = (page.length === lim && start + lim < all.length)
    ? page[page.length - 1].submitTs + '|' + page[page.length - 1].uuid
    : null;
  return { ok: 1, logs: page, nextCursor, total: all.length };
}

/* 管理员：统计聚合 */
function adminLogsStats(opts) {
  const { fromTs, toTs, phone } = opts;
  let total = 0, correct = 0, byDevice = {}, byMode = {}, byBook = {}, byDay = {}, byKP = {};
  let devices = new Set();
  USERS.users.forEach(u => {
    if (phone && u.phone !== phone) return;
    const lg = logLoad(u.phone);
    lg.logs.forEach(l => {
      if (fromTs && l.submitTs < fromTs) return;
      if (toTs && l.submitTs > toTs) return;
      total++;
      if (l.correct) correct++;
      const devKey = l.deviceId + '|' + l.deviceName;
      byDevice[devKey] = (byDevice[devKey] || 0) + 1;
      byMode[l.mode] = (byMode[l.mode] || 0) + 1;
      byBook[l.bookId] = (byBook[l.bookId] || 0) + 1;
      const day = new Date(l.submitTs).toISOString().slice(0, 10);
      byDay[day] = (byDay[day] || 0) + 1;
      const kp = l.kp || l.unit || '未知';
      byKP[kp] = (byKP[kp] || 0) + 1;
      devices.add(devKey);
    });
  });
  /* 异常指标：极短用时、同题多设备、离线补传批次（serverTs - submitTs > 5min） */
  let shortTime = 0, multiDeviceQ = 0, offlineBatch = 0;
  const qDevices = {};
  USERS.users.forEach(u => {
    if (phone && u.phone !== phone) return;
    const lg = logLoad(u.phone);
    lg.logs.forEach(l => {
      if (fromTs && l.submitTs < fromTs) return;
      if (toTs && l.submitTs > toTs) return;
      if (l.timeMs > 0 && l.timeMs < 3000) shortTime++;  // <3秒
      if (l.serverTs - l.submitTs > 5 * 60 * 1000) offlineBatch++;
      const qk = l.q.slice(0, 100) + '|' + l.phone;
      if (!qDevices[qk]) qDevices[qk] = new Set();
      qDevices[qk].add(l.deviceId);
    });
  });
  Object.values(qDevices).forEach(s => { if (s.size > 1) multiDeviceQ++; });
  return {
    ok: 1,
    total, correct, rate: total ? Math.round(correct / total * 100) : null,
    devices: devices.size,
    byDevice: Object.entries(byDevice).map(([k, v]) => ({ device: k, count: v })).sort((a, b) => b.count - a.count),
    byMode, byBook,
    byDay: Object.entries(byDay).map(([d, c]) => ({ day: d, count: c })).sort((a, b) => a.day.localeCompare(b.day)),
    byKP: Object.entries(byKP).map(([k, v]) => ({ kp: k, count: v })).sort((a, b) => b.count - a.count).slice(0, 50),
    anomalies: { shortTime, multiDeviceQ, offlineBatch }
  };
}

/* 管理员：单账号完整流水 */
function adminLogDetail(phone) {
  if (!/^1\d{10}$/.test(phone)) return { ok: 0, err: '非法手机号' };
  const lg = logLoad(phone);
  const u = findU(phone);
  if (!u) return { ok: 0, err: '账号不存在' };
  return {
    ok: 1,
    user: { phone: u.phone, name: u.name, role: u.role },
    logs: lg.logs.slice().sort((a, b) => (b.submitTs || 0) - (a.submitTs || 0)),
    rev: lg.rev,
    total: lg.logs.length
  };
}

/* 重建去重索引（修复用） */
function adminLogsRebuild() {
  let fixed = 0;
  USERS.users.forEach(u => {
    const f = logFilePath(u.phone);
    if (!fs.existsSync(f)) return;
    const cur = logLoad(u.phone);
    const before = Object.keys(cur.dedupIndex).length;
    cur.dedupIndex = {};
    cur.logs.forEach(l => { if (l.uuid) cur.dedupIndex[l.uuid] = true; });
    const after = Object.keys(cur.dedupIndex).length;
    if (before !== after) { rollBackup(f); cur.rev++; atomicWrite(f, cur); fixed++; }
  });
  return { ok: 1, fixed };
}function mirrorLoad() {
  for (const f of [MFILE, MFILE + '.bak1', MFILE + '.bak2']) {
    try { const v = JSON.parse(fs.readFileSync(f, 'utf8')); if (v && v.accounts && typeof v.accounts === 'object') return v; } catch (e) { }
  }
  return { ver: MIRROR_VER, rev: 0, updatedAt: 0, accounts: {}, log: [] };
}
function mirrorBump(m, op, phone, detail) {
  m.rev = (m.rev || 0) + 1; m.updatedAt = Date.now();
  m.log = m.log || [];
  m.log.unshift({ ts: Date.now(), str: nowStr(), op, phone: phone || null, detail: String(detail || '').slice(0, 120) });
  if (m.log.length > 50) m.log.length = 50;
}
function mirrorCommit(mut) {
  return enqueued(MFILE, () => {
    const m = mirrorLoad();
    const r = mut(m);
    rollBackup(MFILE);
    atomicWrite(MFILE, m);
    return r;
  });
}
function contentHash(o) {
  return crypto.createHash('sha256').update(JSON.stringify(o)).digest('hex').slice(0, 16);
}
/* 从源存档生成单账号完整快照（只读，不写盘） */
function snapshotFor(phone) {
  const st = stateRead(phone);
  const d = (st && st.data) || {};
  const bk = (d && d.books) || {};
  const bkeys = Object.keys(bk);
  const buckets = bkeys.length ? bkeys.map(k => ({ id: k, b: bk[k] })) : [{ id: 'qd6a', b: d }];
  let att = 0, cor = 0, lit = 0, totalWrong = 0, wrongLeft = 0;
  const perUnit = {}, byDay = {}, books = [], wrong = [], kpDist = {};
  let lastActive = null;
  buckets.forEach(({ id, b }) => {
    if (!b || typeof b !== 'object') { books.push({ id, lit: 0, wrong: 0, att: 0, cor: 0 }); return; }
    let blit = 0, bwrongLeft = 0, batt = 0, bcor = 0;
    Object.keys(b.lit || {}).forEach(k => { if (b.lit[k]) blit++; });
    Object.keys(b.st || {}).forEach(k => { const s = b.st[k] || {}; batt += s.att || 0; bcor += s.cor || 0; });
    const wlist = Array.isArray(b.wrong) ? b.wrong : [];
    wlist.forEach(w => {
      if (!w) return;
      if (!w.done) bwrongLeft++;
      totalWrong++;
      const kp = String(w.kp || w.unit || '未知'); kpDist[kp] = (kpDist[kp] || 0) + 1;
      wrong.push({ book: id, q: String(w.q || '').slice(0, 300), ans: String(w.ans || '').slice(0, 60), unit: w.unit, kp: w.kp, done: !!w.done, ts: w.ts || null, due: w.due || null });
    });
    Object.keys(b.days || {}).forEach(k => {
      const dv = b.days[k] || {}; if (!(dv.att > 0)) return;
      if (!lastActive || k > lastActive) lastActive = k;
      byDay[k] = byDay[k] || { att: 0, cor: 0 };
      byDay[k].att += dv.att || 0; byDay[k].cor += dv.cor || 0;
      Object.keys(dv.byUnit || {}).forEach(uid => {
        perUnit[uid] = perUnit[uid] || { att: 0, cor: 0 };
        perUnit[uid].att += (dv.byUnit[uid] || {}).att || 0;
        perUnit[uid].cor += (dv.byUnit[uid] || {}).cor || 0;
      });
    });
    att += batt; cor += bcor; lit += blit; wrongLeft += bwrongLeft;
    books.push({ id, lit: blit, wrong: bwrongLeft, att: batt, cor: bcor });
  });
  const metrics = {
    att, cor, rate: att ? Math.round(cor / att * 100) : null,
    days: Object.keys(byDay).length, lit, wrong: totalWrong, wrongLeft, lastActive,
    books: books.length
  };
  const content = { books, perUnit, byDay, wrong: wrong.slice(-100), kpDist };
  const hasData = !!(att || lit || totalWrong || Object.keys(byDay).length);
  return { metrics, content, hasData, sourceRev: st.rev || 0, sourceSavedAt: st.savedAt || null };
}
/* 单账号即时同步（幂等 upsert） */
async function mirrorSyncOne(phone) {
  let snap;
  try { snap = snapshotFor(phone); }
  catch (e) {
    return mirrorCommit(m => {
      const prev = m.accounts[phone]; const u = findU(phone);
      m.accounts[phone] = {
        phone, name: u ? u.name : (prev && prev.name) || null, role: u ? u.role : (prev && prev.role) || null,
        status: 'error', source: prev ? prev.source : null, metrics: prev ? prev.metrics : null,
        content: prev ? prev.content : null, contentHash: prev ? prev.contentHash : null,
        syncedAt: Date.now(), syncedAtStr: nowStr(),
        syncCount: (prev && prev.syncCount || 0) + 1, firstSyncedAt: (prev && prev.firstSyncedAt) || Date.now(), errMsg: String(e && e.message || e).slice(0, 200)
      };
      mirrorBump(m, 'error', phone, e.message); return { ok: 0, status: 'error', err: e.message };
    });
  }
  return mirrorCommit(m => {
    const prev = m.accounts[phone]; const u = findU(phone);
    if (!u) {
      if (prev) { delete m.accounts[phone]; mirrorBump(m, 'drop', phone, '账号不存在，移除镜像'); return { ok: 1, dropped: true }; }
      return { ok: 1, skipped: true, reason: 'no-user' };
    }
    const h = contentHash({ m: snap.metrics, c: snap.content });
    const rec = {
      phone, name: u.name, role: u.role,
      status: snap.hasData ? 'ok' : 'empty',
      source: { stateRev: snap.sourceRev, stateSavedAt: snap.sourceSavedAt, stateFile: 'qd6_state_' + phone + '.json' },
      metrics: snap.metrics, content: snap.content, contentHash: h,
      syncedAt: Date.now(), syncedAtStr: nowStr(),
      syncCount: (prev && prev.syncCount || 0) + 1, firstSyncedAt: (prev && prev.firstSyncedAt) || Date.now(), errMsg: null
    };
    if (prev && prev.source && prev.source.stateRev === rec.source.stateRev && prev.contentHash === h && prev.status === rec.status)
      return { ok: 1, skipped: true, reason: 'no-change' };
    m.accounts[phone] = rec;
    mirrorBump(m, 'sync', phone, '源rev=' + rec.source.stateRev + ' 状态=' + rec.status);
    return { ok: 1, updated: true };
  });
}
/* 清理孤儿镜像（账号已不存在） */
function mirrorDropOrphans() {
  return mirrorCommit(m => {
    let n = 0;
    Object.keys(m.accounts || {}).forEach(p => { if (!findU(p)) { delete m.accounts[p]; n++; mirrorBump(m, 'drop', p, '对账清理孤儿镜像'); } });
    return { ok: 1, dropped: n };
  });
}
/* 启动/手动全量对账 */
async function mirrorRebuild() {
  const stat = { ok: 1, accounts: USERS.users.length, synced: 0, skipped: 0, error: 0 };
  for (const u of USERS.users.slice()) {
    try { const r = await mirrorSyncOne(u.phone); if (r.updated) stat.synced++; else stat.skipped++; }
    catch (e) { stat.error++; console.error('镜像对账同步失败', u.phone, e.message); }
  }
  try { const d = await mirrorDropOrphans(); stat.orphansDropped = d.dropped; } catch (e) { }
  console.log('学习报告镜像对账完成', JSON.stringify(stat));
  return stat;
}
/* 一致性校验 */
function mirrorVerify() {
  const m = mirrorLoad();
  const details = []; let good = 0, missing = 0, stale = 0, corrupt = 0, orphan = 0, failed = 0;
  USERS.users.forEach(u => {
    const st = stateRead(u.phone); const rec = m.accounts[u.phone];
    const srcRev = st.rev || 0;
    if (!rec) { missing++; details.push({ phone: u.phone, issue: 'missing', srcRev }); return; }
    if (rec.status === 'error') { failed++; details.push({ phone: u.phone, issue: 'error', srcRev, mirRev: rec.source && rec.source.stateRev, err: rec.errMsg }); return; }
    if (!rec.source || rec.source.stateRev !== srcRev) { stale++; details.push({ phone: u.phone, issue: 'stale', srcRev, mirRev: rec.source && rec.source.stateRev }); return; }
    try {
      const snap = snapshotFor(u.phone); const h = contentHash({ m: snap.metrics, c: snap.content });
      if (h !== rec.contentHash) { corrupt++; details.push({ phone: u.phone, issue: 'corrupt', srcRev }); return; }
    } catch (e) { corrupt++; details.push({ phone: u.phone, issue: 'corrupt', err: e.message, srcRev }); return; }
    good++;
  });
  Object.keys(m.accounts || {}).forEach(p => { if (!findU(p)) { orphan++; details.push({ phone: p, issue: 'orphan' }); } });
  return { ok: (missing + stale + corrupt + orphan + failed) === 0, total: USERS.users.length, good, missing, stale, corrupt, orphan, failed, mirrorRev: m.rev || 0, mirrorUpdatedAt: m.updatedAt || 0, checkedAt: nowStr(), details };
}
/* 管理端镜像摘要（不含大体积 content） */
function mirrorSummary() {
  const m = mirrorLoad();
  const accounts = Object.keys(m.accounts || {}).map(p => {
    const r = m.accounts[p];
    return { phone: p, name: r.name, role: r.role, status: r.status, source: r.source, metrics: r.metrics, syncedAt: r.syncedAt, syncedAtStr: r.syncedAtStr, syncCount: r.syncCount, firstSyncedAt: r.firstSyncedAt, errMsg: r.errMsg, contentHash: r.contentHash };
  }).sort((a, b) => (b.syncedAt || 0) - (a.syncedAt || 0));
  return { ver: m.ver, rev: m.rev, updatedAt: m.updatedAt, accounts };
}

function usersCommit(mut) {
  return enqueued(UFILE, () => {
    const r = mut();                    // mut 内 throw 业务错误
    rollBackup(UFILE);
    USERS.rev++;
    USERS.savedAt = Date.now();
    atomicWrite(UFILE, USERS);
    return r === undefined ? { ok: 1 } : r;
  });
}
function adminAddUser(body) {
  const ph = String(body.phone || '').trim();
  const nm = String(body.name || '').trim().slice(0, 12);
  const p = String(body.pass || '');
  if (!validPhone(ph)) fail(400, '手机号格式不正确：必须 11 位且以 1 开头');
  const issue = passIssue(p);
  if (issue) fail(400, issue);
  return usersCommit(() => {
    if (findU(ph)) throw { code: 400, msg: '该手机号已存在' };
    const salt = crypto.randomBytes(8).toString('hex');
    USERS.users.push({ phone: ph, role: 'user', name: nm || ('同学' + ph.slice(-4)), salt, hash: hashPass(salt, p), regAt: nowStr(), lastLogin: null });
    return { ok: 1, user: ph };
  });
}
function adminEditUser(phone, body) {
  return usersCommit(() => {
    const u = findU(phone);
    if (!u) throw { code: 404, msg: '账号不存在' };
    if (u.role === 'admin') throw { code: 403, msg: '不能编辑管理员账号的角色保护字段' };
    if (body.name !== undefined) {
      const nm = String(body.name).trim().slice(0, 12);
      if (!nm) throw { code: 400, msg: '昵称不能为空' };
      u.name = nm;
    }
    if (body.perms !== undefined) {
      if (body.perms === null) delete u.perms;      // null = 全功能
      else if (typeof body.perms === 'object') u.perms = body.perms;
    }
    return { ok: 1 };
  });
}
function adminResetPass(phone, body) {
  const p = String(body.pass || '');
  const issue = passIssue(p);
  if (issue) fail(400, issue);
  return usersCommit(() => {
    const u = findU(phone);
    if (!u) throw { code: 404, msg: '账号不存在' };
    const salt = crypto.randomBytes(8).toString('hex');
    u.salt = salt; u.hash = hashPass(salt, p);
    delete u.failN; delete u.lockUntil;
    return { ok: 1 };
  });
}
function adminBan(phone, body) {
  return usersCommit(() => {
    const u = findU(phone);
    if (!u) throw { code: 404, msg: '账号不存在' };
    if (u.role === 'admin') throw { code: 403, msg: '不能封禁管理员账号' };
    u.banned = true;
    u.banReason = String(body.reason || '').trim().slice(0, 60);
    u.banAt = nowStr();
    /* 踢出该账号所有会话 */
    let dirty = false;
    for (const k of Object.keys(SESS.tokens)) {
      if (SESS.tokens[k].phone === phone) { delete SESS.tokens[k]; dirty = true; }
    }
    if (dirty) enqueued(SFILE, () => saveSess());
    return { ok: 1 };
  });
}
function adminUnban(phone) {
  return usersCommit(() => {
    const u = findU(phone);
    if (!u) throw { code: 404, msg: '账号不存在' };
    delete u.banned; delete u.banReason; delete u.banAt;
    return { ok: 1 };
  });
}
function adminDelUser(phone) {
  return usersCommit(() => {
    const u = findU(phone);
    if (!u) throw { code: 404, msg: '账号不存在' };
    if (u.role === 'admin') throw { code: 403, msg: '不能删除管理员账号' };
    USERS.users = USERS.users.filter(x => x.phone !== phone);
    /* 学习存档：滚备份后移除（主档删，bak 保留兜底） */
    try {
      const f = userFilePath(phone);
      if (fs.existsSync(f)) {
        if (fs.existsSync(f + '.bak1')) fs.copyFileSync(f + '.bak1', f + '.bak2');
        fs.copyFileSync(f, f + '.bak1');
        fs.unlinkSync(f);
      }
    } catch (e) { console.warn('删除存档失败(忽略)', e.message); }
    /* v4.0 同步移除该账号报告镜像（旁路，不阻塞删除） */
    try { mirrorSyncOne(phone).catch(() => {}); } catch (e) { }
    /* 踢出会话 */
    for (const k of Object.keys(SESS.tokens)) {
      if (SESS.tokens[k].phone === phone) delete SESS.tokens[k];
    }
    enqueued(SFILE, () => saveSess());
    return { ok: 1 };
  });
}
/* 迁移导入：兼容前端导出格式 {db:{users:[...]}} 或 {users:[...]} */
function adminImport(body) {
  const db = body.db || body;
  if (!db || !Array.isArray(db.users)) fail(400, '格式不对：需要 users 数组');
  const list = db.users.filter(u => u && validPhone(u.phone) && u.hash && u.salt);
  if (!list.length) fail(400, '没有可导入的有效账号（需含 phone/salt/hash）');
  return usersCommit(() => {
    let add = 0, upd = 0;
    list.forEach(u => {
      const i = USERS.users.findIndex(x => x.phone === u.phone);
      if (i >= 0) { USERS.users[i] = u; upd++; }
      else { USERS.users.push(u); add++; }
    });
    return { ok: 1, added: add, updated: upd, total: USERS.users.length };
  });
}

