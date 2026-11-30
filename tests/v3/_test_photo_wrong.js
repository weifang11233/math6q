/* v3.13 拍照上传错题 · 前端单元测试（DOM stub 真执行） */
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const html = fs.readFileSync(path.join(__dirname, '..', '..', 'index.html'), 'utf8');
let MAIN = '';
{ const re = /<script(?:\s+src="([^"]+)")?\s*>([\s\S]*?)<\/script>/g; let m; while ((m = re.exec(html))) if (!m[1]) MAIN += m[2] + '\n'; }
const m = MAIN.match(/\/\* ===== v3\.13 拍照上传错题[\s\S]*?(?=\/\* —— 错题本 —— \*\/)/);
assert.ok(m, 'v3.13 拍照模块未找到');

const els = {};
function mkEl() { return { innerHTML: '', textContent: '', style: {}, disabled: false, classList: { add() {}, remove() {} }, addEventListener() {} }; }
['wrongPhotoStatus', 'wrongPhotoPrev', 'wrongPhotoResult', 'wrongPhotoSaveBar', 'wrongVariants', 'wrongPhotoAnalyzeBtn'].forEach(id => { els[id] = mkEl(); });
const document = {
  getElementById: id => els[id] || (els[id] = mkEl()),
  createElement: tag => tag === 'canvas'
    ? { width: 0, height: 0, getContext: () => ({ drawImage() {} }), toDataURL: () => 'data:image/jpeg;base64,COMPRESSED' }
    : mkEl(),
  addEventListener() {}, body: mkEl(), readyState: 'complete'
};
class FileReaderMock {
  readAsDataURL(f) { this.result = 'data:' + (f.type || 'image/png') + ';base64,RAW'; if (this.onload) this.onload(); }
}
class ImageMock {
  set src(v) { this.width = 2000; this.height = 1000; if (this.onload) this.onload(); }
}
let aiImpl = () => Promise.resolve('');
let llmImpl = () => Promise.resolve({ text: '' });
let saveCount = 0, goCount = 0, viewWrongCount = 0;
const sandbox = {
  console: { log() {}, warn() {}, error() {}, info() {} }, document,
  FileReader: FileReaderMock, Image: ImageMock,
  Date, Math, JSON, Object, Array, String, Number, Boolean, RegExp, Error, Promise,
  parseInt, parseFloat, isNaN, setTimeout: fn => { fn(); return 1; }, clearTimeout() {},
  hasPerm: () => true,
  getAIcfg: () => ({}),
  aiRequest: (...a) => aiImpl(...a),
  callLLMRaw: (...a) => llmImpl(...a),
  S: { wrong: [] }, BOOK_DEF: { id: 'qd6a' },
  UNITS: [{ id: 'u1', name: '第一单元' }, { id: 'u2', name: '第二单元' }],
  tomorrow: () => '2026-12-01',
  save: () => { saveCount++; },
  go: () => { goCount++; },
  VIEWS: { wrong: () => { viewWrongCount++; } },
  QS: null, SIM_Q: null
};
sandbox.window = sandbox; sandbox.globalThis = sandbox;
vm.createContext(sandbox);
vm.runInContext(m[0], sandbox);
const W = sandbox;

let pass = 0, fail = 0;
async function t(name, fn) {
  try { await fn(); console.log('  ✓', name); pass++; }
  catch (e) { console.error('  ✗', name, '→', e.message); fail++; }
}
const AI_RESULT = JSON.stringify({
  stem: '一个长方形的长是8厘米，宽是5厘米，它的周长是多少厘米？',
  options: null, studentAns: '40', correctAns: '26',
  wrongReason: '混淆了周长和面积的计算方法',
  steps: ['长方形周长公式是（长+宽）×2', '（8+5）×2=26（厘米）'],
  knowledge: ['长方形周长'], unit: '第一单元'
});
const VAR_RESULT = JSON.stringify({ questions: [
  { stem: '长7厘米宽3厘米的长方形周长？', ops: null, ans: '20', exp: '（7+3）×2' },
  { stem: '长9厘米宽4厘米的长方形周长？', ops: null, ans: '26', exp: '（9+4）×2' },
  { stem: '长6厘米宽2厘米的长方形周长？', ops: null, ans: '16', exp: '（6+2）×2' }
] });

(async () => {
  console.log('== 1. 工具函数与边界 ==');
  await t('wrongEsc 转义 HTML', () => assert.strictEqual(W.wrongEsc('<b>"x"</b>'), '&lt;b&gt;&quot;x&quot;&lt;/b&gt;'));
  await t('matchWrongUnit 空值回退首单元', () => assert.strictEqual(W.matchWrongUnit(''), 'u1'));
  await t('matchWrongUnit undefined 回退首单元', () => assert.strictEqual(W.matchWrongUnit(undefined), 'u1'));
  await t('matchWrongUnit 名称精确匹配', () => assert.strictEqual(W.matchWrongUnit('第二单元'), 'u2'));
  await t('matchWrongUnit 名称包含匹配', () => assert.strictEqual(W.matchWrongUnit('第一单元周长'), 'u1'));
  await t('matchWrongUnit 未知值回退首单元', () => assert.strictEqual(W.matchWrongUnit('未知单元XYZ'), 'u1'));

  console.log('== 2. 上传与压缩 ==');
  await t('非图片文件被拒绝并提示', () => {
    els.wrongPhotoStatus.textContent = '';
    W.wrongPhotoRead({ files: [{ type: 'text/plain', size: 100 }] });
    assert.ok(/请选择图片/.test(els.wrongPhotoStatus.textContent));
  });
  await t('超大文件被拒绝并提示', () => {
    W.wrongPhotoRead({ files: [{ type: 'image/jpeg', size: 20 * 1024 * 1024 }] });
    assert.ok(/15MB/.test(els.wrongPhotoStatus.textContent));
  });
  await t('正常图片压缩为 jpeg dataURL + 预览', () => {
    W.wrongPhotoRead({ files: [{ type: 'image/jpeg', size: 1024 }] });
    assert.strictEqual(W.WRONG_PHOTO_DATA, 'data:image/jpeg;base64,COMPRESSED');
    assert.ok(/<img/.test(els.wrongPhotoPrev.innerHTML));
    assert.ok(/照片已就绪/.test(els.wrongPhotoStatus.textContent));
  });

  console.log('== 3. 识别成功 / 失败 ==');
  await t('未选图片时拒绝识别', () => {
    W.WRONG_PHOTO_DATA = null; els.wrongPhotoStatus.textContent = '';
    W.analyzeWrongPhoto();
    assert.ok(/请先拍照/.test(els.wrongPhotoStatus.textContent));
  });
  await t('识别成功：字段解析完整 + 结果渲染', async () => {
    W.WRONG_PHOTO_DATA = 'data:image/jpeg;base64,COMPRESSED';
    aiImpl = () => Promise.resolve('```json\n' + AI_RESULT + '\n```');
    await W.analyzeWrongPhoto();
    assert.strictEqual(W.WRONG_ANALYSIS.stem, '一个长方形的长是8厘米，宽是5厘米，它的周长是多少厘米？');
    assert.strictEqual(W.WRONG_ANALYSIS.correctAns, '26');
    assert.strictEqual(W.WRONG_ANALYSIS.studentAns, '40');
    assert.strictEqual(W.WRONG_ANALYSIS.steps.length, 2);
    assert.strictEqual(W.WRONG_ANALYSIS.knowledge[0], '长方形周长');
    assert.ok(/识别结果/.test(els.wrongPhotoResult.innerHTML));
    assert.ok(/错误原因/.test(els.wrongPhotoResult.innerHTML));
    assert.ok(/保存到错题本/.test(els.wrongPhotoSaveBar.innerHTML));
    assert.ok(/识别完成/.test(els.wrongPhotoStatus.textContent));
  });
  await t('识别失败：状态提示含原因 + 无结果', async () => {
    W.WRONG_ANALYSIS = null;
    aiImpl = () => Promise.reject(new Error('AI 总预算超时'));
    await W.analyzeWrongPhoto();
    assert.ok(/识别失败/.test(els.wrongPhotoStatus.textContent));
    assert.ok(/AI 总预算超时/.test(els.wrongPhotoStatus.textContent));
    assert.strictEqual(W.WRONG_ANALYSIS, null);
  });
  await t('识别结果格式异常：走失败分支', async () => {
    aiImpl = () => Promise.resolve('not a json');
    await W.analyzeWrongPhoto();
    assert.ok(/识别失败/.test(els.wrongPhotoStatus.textContent));
  });

  console.log('== 4. 保存到错题本 ==');
  await t('无识别结果时保存被拒绝', () => {
    W.WRONG_ANALYSIS = null; const n = W.S.wrong.length;
    W.savePhotoWrong();
    assert.strictEqual(W.S.wrong.length, n);
  });
  await t('保存成功：字段完整 + 调用 save + 状态清空', async () => {
    aiImpl = () => Promise.resolve(AI_RESULT);
    await W.analyzeWrongPhoto();
    W.WRONG_VARIANTS = [{ stem: '变式1', ops: null, ans: '20', exp: '简析' }];
    const ana = W.WRONG_ANALYSIS, before = W.S.wrong.length, sb = saveCount;
    W.savePhotoWrong();
    assert.strictEqual(W.S.wrong.length, before + 1);
    const w = W.S.wrong[W.S.wrong.length - 1];
    assert.strictEqual(w.source, 'photo');
    assert.strictEqual(w.q, ana.stem);
    assert.strictEqual(w.ans, '26');
    assert.strictEqual(w.user, '40');
    assert.strictEqual(w.unit, 'u1');
    assert.strictEqual(w.book, 'qd6a');
    assert.strictEqual(w.due, '2026-12-01');
    assert.strictEqual(w.done, false);
    assert.ok(/周长公式/.test(w.exp));
    assert.strictEqual(w.analysis.wrongReason, '混淆了周长和面积的计算方法');
    assert.strictEqual(w.variants.length, 1);
    assert.strictEqual(w.kp, '长方形周长');
    assert.strictEqual(saveCount, sb + 1);
    assert.strictEqual(W.WRONG_PHOTO_DATA, null);
    assert.strictEqual(W.WRONG_ANALYSIS, null);
    assert.strictEqual(viewWrongCount > 0, true);
  });

  console.log('== 5. 变式题 ==');
  await t('变式题生成成功：3 道 + 简要解析 + 练习按钮', async () => {
    W.WRONG_PHOTO_DATA = 'data:image/jpeg;base64,COMPRESSED';
    aiImpl = () => Promise.resolve(AI_RESULT);
    await W.analyzeWrongPhoto();
    llmImpl = () => Promise.resolve({ text: VAR_RESULT });
    await W.generatePhotoVariants();
    assert.strictEqual(W.WRONG_VARIANTS.length, 3);
    assert.strictEqual(W.WRONG_VARIANTS[0].ans, '20');
    assert.ok(/开始练习/.test(els.wrongVariants.innerHTML));
    assert.ok(/变式题/.test(els.wrongVariants.innerHTML));
  });
  await t('变式题空数组：显示失败提示', () => {
    W.WRONG_ANALYSIS = { stem: 'x', correctAns: '1', steps: [], knowledge: [], unit: '' };
    llmImpl = () => Promise.resolve({ text: 'no json' });
    return W.generatePhotoVariants().then(() => {
      assert.strictEqual(W.WRONG_VARIANTS.length, 0);
      assert.ok(/生成失败/.test(els.wrongVariants.innerHTML));
    });
  });
  await t('空变式题点练习不跳转', () => {
    W.WRONG_VARIANTS = []; const n = goCount;
    W.practicePhotoVariants();
    assert.strictEqual(goCount, n);
  });
  await t('有变式题点练习：进答题引擎且标记 source=similar 防循环', () => {
    W.WRONG_ANALYSIS = { knowledge: ['长方形周长'], unit: '第一单元' };
    W.WRONG_VARIANTS = [{ stem: '变式2', ops: null, ans: '20', exp: '简析' }];
    W.practicePhotoVariants();
    assert.strictEqual(goCount, 1);
    assert.strictEqual(W.QS.title, '举一反三 · 同类变式题');
    assert.strictEqual(W.QS.qs[0].source, 'similar');
    assert.strictEqual(W.QS.qs[0].unit, 'u1');
    assert.strictEqual(W.SIM_Q, null);
  });

  console.log('== 6. 清空重来 ==');
  await t('wrongPhotoReset 清空全部状态', () => {
    W.WRONG_PHOTO_DATA = 'x'; W.WRONG_ANALYSIS = {}; W.WRONG_VARIANTS = [{}];
    const n = viewWrongCount;
    W.wrongPhotoReset();
    assert.strictEqual(W.WRONG_PHOTO_DATA, null);
    assert.strictEqual(W.WRONG_ANALYSIS, null);
    assert.strictEqual(W.WRONG_VARIANTS.length, 0);
    assert.strictEqual(viewWrongCount, n + 1);
  });

  console.log('\n结果：' + pass + ' 通过 / ' + fail + ' 失败');
  process.exit(fail ? 1 : 0);
})();
