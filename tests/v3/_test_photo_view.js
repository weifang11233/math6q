/* v3.13 错题本页面渲染验证：真执行 VIEWS.wrong() 检查新增卡片 DOM */
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const html = fs.readFileSync(path.join(__dirname, '..', '..', 'index.html'), 'utf8');
let MAIN = '';
{ const re = /<script(?:\s+src="([^"]+)")?\s*>([\s\S]*?)<\/script>/g; let m; while ((m = re.exec(html))) if (!m[1]) MAIN += m[2] + '\n'; }
const m = MAIN.match(/VIEWS\.wrong=function\(\)\{[\s\S]*?\n\};/);
assert.ok(m, 'VIEWS.wrong 未找到');
const mkEl = () => ({ innerHTML: '', style: {}, classList: { add() {}, remove() {} } });
const sandbox = {
  console, document: { getElementById: () => mkEl(), createElement: () => mkEl() },
  app: mkEl(), VIEWS: {}, S: { wrong: [] },
  rich: s => String(s == null ? '' : s), today: () => '2026-11-30', tomorrow: () => '2026-12-01',
  hasPerm: () => true, BOOK_DEF: { id: 'qd6a' }, UNITS: [],
  Date, Math, JSON, String, Number, Array, Object, RegExp, Error, Promise
};
sandbox.window = sandbox;
vm.createContext(sandbox);
vm.runInContext(m[0], sandbox);
sandbox.VIEWS.wrong();
const h = sandbox.app.innerHTML;
const checks = [
  ['拍照上传卡片标题', '拍照上传错题'],
  ['拍照入口', 'wrongPhotoCam'],
  ['选图入口', 'wrongPhotoFile'],
  ['识别按钮', '开始识别并分析'],
  ['清空按钮', '清空重来'],
  ['状态提示区', 'wrongPhotoStatus'],
  ['结果展示区', 'wrongPhotoResult'],
  ['变式题展示区', 'wrongVariants'],
  ['保存按钮区', 'wrongPhotoSaveBar'],
  ['原有到期提示文案', '没有到期的错题'],
  ['原有举一反三', '举一反三']
];
let fail = 0;
checks.forEach(([name, kw]) => {
  if (h.includes(kw)) console.log('  ✓', name);
  else { console.error('  ✗', name, '缺少', kw); fail++; }
});
/* 有错题时拍照录入徽章 */
sandbox.S.wrong = [{ q: '1+1=?', ans: '2', user: '3', exp: '加法', ts: Date.now(), due: '2026-12-01', source: 'photo' }];
sandbox.VIEWS.wrong();
if (sandbox.app.innerHTML.includes('📷 拍照录入')) console.log('  ✓ 拍照录入徽章');
else { console.error('  ✗ 拍照录入徽章缺失'); fail++; }
console.log('\n结果：' + (checks.length + 1 - fail) + ' 通过 / ' + fail + ' 失败');
process.exit(fail ? 1 : 0);
