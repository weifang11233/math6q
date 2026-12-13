/* v3.17 图形题错题导入 专项测试
   真执行 wrongNormFigBox / makeFigThumb / trimFigBudget 的边界分支与渲染链路
   坐标 0-1000 [ymin,xmin,ymax,xmax]，输出按原图自适应，预算 6MB */
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const assert = require('assert');

const html = fs.readFileSync(path.join(__dirname, '..', '..', 'index.html'), 'utf8');
let MAIN = '';
const re = /<script(?:\s+src="([^"]+)")?\s*>([\s\S]*?)<\/script>/g;
let m;
while ((m = re.exec(html))) if (!m[1]) MAIN += m[2] + '\n';

let pass = 0, fail = 0;
const fails = [];
function t(name, fn) {
  try { fn(); pass++; console.log('  ✓ ' + name); }
  catch (e) { fail++; fails.push(name + ' → ' + e.message); console.log('  ✗ ' + name + '\n      ' + e.message); }
}
function seg(startMarker, endMarker) {
  const s = MAIN.indexOf(startMarker);
  if (s < 0) throw new Error('找不到标记: ' + startMarker);
  const e = MAIN.indexOf(endMarker, s);
  return MAIN.slice(s, e < 0 ? undefined : e);
}

/* ---------- 1. wrongNormFigBox 边界（0-1000 [ymin,xmin,ymax,xmax]） ---------- */
console.log('\n▶ wrongNormFigBox 坐标归一化');
const boxSrc = seg('var FIG_PAD=0.022', 'function renderWrongAnalysis()');
const sb = {
  console, Math, Array, Number, isFinite, String, Object, JSON, Promise, Date, Error,
  Image: function () { }, document: undefined
};
sb.window = sb; sb.globalThis = sb;
vm.createContext(sb);
vm.runInContext(boxSrc, sb);
const norm = sb.wrongNormFigBox;

t('合法 0-1000 坐标（内部按 min/max 归一排序）', () => {
  const r = norm([200, 500, 600, 300]);   // ymin,xmin,ymax,xmax；ymin<ymax 但 xmin>xmax → 归一为 [200,300,600,500]
  assert.strictEqual(JSON.stringify(r), JSON.stringify([200, 300, 600, 500]));
});
t('严格递增坐标原样通过', () => {
  const r = norm([200, 300, 600, 500]);
  assert.strictEqual(JSON.stringify(r), JSON.stringify([200, 300, 600, 500]));
});
t('兼容旧版 0-1 小数返回（视觉模型）', () => {
  const r = norm([0.2, 0.3, 0.6, 0.5]);
  assert.strictEqual(JSON.stringify(r), JSON.stringify([200, 300, 600, 500]));
});
t('越界坐标被夹回 0~1000（未构成整页框时）', () => {
  const r = norm([-50, 100, 600, 700]);   // ymin 为负被夹回 0，非整页 → 通过
  assert.ok(r !== null && r.every(v => v >= 0 && v <= 1000), '应夹回: ' + JSON.stringify(r));
});
t('整页框（>96.5%）→ null 不可信', () => {
  assert.strictEqual(norm([0, 0, 1000, 1000]), null, '整页应拒绝');
});
t('null / 非数组 → null', () => {
  assert.strictEqual(norm(null), null);
  assert.strictEqual(norm('abc'), null);
  assert.strictEqual(norm({}), null);
});
t('长度不足 4 → null', () => {
  assert.strictEqual(norm([100, 200]), null);
  assert.strictEqual(norm([]), null);
});
t('含 NaN / 非数字 → null', () => {
  assert.strictEqual(norm([100, NaN, 500, 300]), null);
  assert.strictEqual(norm(['a', 'b', 'c', 'd']), null);
});
t('过小框（宽或高 < 24 单位）→ null', () => {
  assert.strictEqual(norm([200, 200, 210, 600]), null, '高 10 应拒绝');
  assert.strictEqual(norm([200, 200, 600, 210]), null, '宽 10 应拒绝');
});

/* ---------- 2. makeFigThumb 空态/异常分支 ---------- */
console.log('\n▶ makeFigThumb 异常与空态');
const mk = sb.makeFigThumb;
/* 同步 t() 不等待 Promise，这里用 flag 标记异步断言，稍后统一 await 校验 */
let asyncChecks = [];
asyncChecks.push(mk('', null).then(r => t('dataUrl 为空 → resolve(null) 不抛错', () => assert.strictEqual(r, null))));
asyncChecks.push(mk('data:image/jpeg;base64,xxx', [0, 0, 1000, 1000]).then(r => t('无 document 环境 → resolve(null)', () => assert.strictEqual(r, null))));

/* ---------- 3. trimFigBudget 预算淘汰（6MB） ---------- */
console.log('\n▶ trimFigBudget 图片总量预算');
const budgetSrc = seg('var FIG_BUDGET=6*1024*1024', 'function renderWrongAnalysis()');
const sb2 = { console, Math, Array, Number, String, Object, JSON, Promise, Date, Error };
sb2.window = sb2; sb2.globalThis = sb2;
vm.createContext(sb2);
vm.runInContext(budgetSrc, sb2);

function mkWrong(n, figLen) {
  const arr = [];
  for (let i = 0; i < n; i++) {
    arr.push({ q: 'Q' + i, fig: figLen ? 'x'.repeat(figLen) : undefined, ts: i });
  }
  return arr;
}
t('总量未超预算 → 一张都不动', () => {
  sb2.S = { wrong: mkWrong(10, 1000) };
  sb2.trimFigBudget();
  const withFig = sb2.S.wrong.filter(w => w.fig).length;
  assert.strictEqual(withFig, 10);
});
t('总量超预算 → 从最老的开始清图', () => {
  sb2.S = { wrong: mkWrong(250, 30000) };   /* 250×30KB ≈ 7.5MB > 6MB */
  sb2.trimFigBudget();
  const total = sb2.S.wrong.reduce((s, w) => s + (w.fig ? String(w.fig).length : 0), 0);
  assert.ok(total <= 6 * 1024 * 1024, '清完仍超预算: ' + Math.round(total / 1024) + 'KB');
  assert.ok(sb2.S.wrong[sb2.S.wrong.length - 1].fig, '最新的图不该被清');
  assert.ok(!sb2.S.wrong[0].fig, '最老的图应被清');
});
t('清图后文字字段全部保留（只丢图）', () => {
  sb2.S = { wrong: mkWrong(250, 30000) };
  sb2.trimFigBudget();
  assert.ok(sb2.S.wrong.every(w => w.q && w.ts !== undefined), '文字不应丢');
});
t('S.wrong 为空/不存在 → 不报错', () => {
  sb2.S = { wrong: [] }; sb2.trimFigBudget();
  sb2.S = {}; sb2.trimFigBudget();
  sb2.S = null; sb2.trimFigBudget();
});

/* ---------- 4. 渲染链路：错题本/答题页带图 ---------- */
console.log('\n▶ 渲染链路（源码契约）');
t('错题本列表渲染 w.fig', () => {
  assert.ok(/w\.fig\?'<div[^']*<img src="'\+w\.fig/.test(MAIN) || MAIN.includes('w.fig?\''), '错题本未渲染 fig');
  assert.ok(MAIN.includes('alt="题目图形"'), '缺图形 alt');
});
t('答题页渲染 q.fig', () => {
  assert.ok(MAIN.includes('if(q.fig)') && MAIN.includes('max-height:240px'), '答题页未渲染 fig');
});
t('答题页图缺失时退回 figDesc 文字', () => {
  assert.ok(MAIN.includes('else if(q.figDesc&&q.figNeed)'), '缺 figDesc 降级分支');
});
t('重考题目对象携带 fig/figDesc/figNeed', () => {
  assert.ok(MAIN.includes('fig:w.fig||null,figDesc:w.figDesc||\'\',figNeed:w.figNeed||0'), '重考未带图字段');
});
t('保存入库写入 fig/figDesc/figNeed', () => {
  assert.ok(MAIN.includes('fig:a.fig||null') && MAIN.includes('figNeed:a.hasFig?1:0'), '保存未写图形字段');
});
t('举一反三 prompt 携带 figDesc', () => {
  assert.ok(MAIN.includes('【原图形】原题含几何图形'), '举一反三未带图形描述');
});
t('识别 prompt 要求 hasFig/figDesc/figBox（0-1000）', () => {
  assert.ok(MAIN.includes('hasFig 填 true 或 false') && MAIN.includes('figBox 填图形区'), 'prompt 未要求读图');
  assert.ok(MAIN.includes('0~1000 归一化坐标') && MAIN.includes('ymin,xmin,ymax,xmax'), '坐标未改 0-1000');
});
t('max_tokens 已提到 2400（修截断）', () => {
  assert.ok(MAIN.includes('max_tokens:2400'), 'token 未提升');
});
t('识别结果卡片展示图形预览', () => {
  assert.ok(MAIN.includes('🔍 图形：'), '结果卡未展示图形描述');
});
t('入库字段结构保留 + 增补 qtype/core', () => {
  assert.ok(MAIN.includes('qtype:a.type') && MAIN.includes('core:a.analysis'), '未增补题型/核心解析');
  assert.ok(MAIN.includes('figNeed:a.hasFig?1:0'), 'figNeed 字段丢失');
});

(async () => {
  await Promise.all(asyncChecks);
  console.log('\n结果: ' + pass + ' 通过 / ' + fail + ' 失败');
  if (fail) { console.log('\n失败项:'); fails.forEach(f => console.log('  - ' + f)); process.exit(1); }
})();