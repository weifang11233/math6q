/* v3.15.1 举一反三格式解析修复 · 前端单元测试（真实执行解析函数 + 出题路径 DOM stub）
   覆盖：标准格式 / 字段别名 / markdown 代码块 / 数组直返 / 数字答案 / 缺字段 / callLLMRaw 透传 check */
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const html = fs.readFileSync(path.join(__dirname, '..', '..', 'index.html'), 'utf8');
let MAIN = '';
{ const re = /<script(?:\s+src="([^"]+)")?\s*>([\s\S]*?)<\/script>/g; let m; while ((m = re.exec(html))) if (!m[1]) MAIN += m[2] + '\n'; }

/* 抽取 parseGenQuestions 与 callLLMRaw 定义段（v3.15.1 新增，位于 callLLMRaw 起至 callLLM 前） */
const s = MAIN.indexOf('function callLLMRaw(prompt,cfg,check)');
const e = MAIN.indexOf('function callLLM(q,user,cfg,photo)', s);
assert.ok(s > 0 && e > s, 'v3.15.1 解析函数段未找到');
const SEG = MAIN.slice(s, e);

/* 记录 aiRequest 收到的 opt，验证 check 是否透传 */
let capturedOpt = null, aiImpl = () => Promise.resolve('');
const sandbox = {
  console: { log() {}, warn() {}, error() {}, info() {} },
  Date, Math, JSON, Object, Array, String, Number, Boolean, RegExp, Error, Promise,
  aiRequest: (body, opt, cfg) => { capturedOpt = opt; return aiImpl(body, opt, cfg); },
};
sandbox.window = sandbox; sandbox.globalThis = sandbox;
vm.createContext(sandbox);
vm.runInContext(SEG, sandbox);
const parseGenQuestions = sandbox.parseGenQuestions;
const callLLMRaw = sandbox.callLLMRaw;

let pass = 0, fail = 0;
function t(name, fn) {
  try { fn(); console.log('  ✓', name); pass++; }
  catch (er) { console.error('  ✗', name, '→', er.message); fail++; }
}

console.log('== 1. parseGenQuestions 健壮解析 ==');
t('标准 questions + stem/ops/ans/exp', () => {
  const r = parseGenQuestions('{"questions":[{"stem":"长方形长12宽7求周长","ops":null,"ans":"38","exp":"(12+7)×2"}]}');
  assert.strictEqual(JSON.stringify(r), JSON.stringify([{ q: '长方形长12宽7求周长', ops: null, ans: '38', exp: '(12+7)×2' }]));
});
t('字段别名 question/answer/options', () => {
  const r = parseGenQuestions('{"questions":[{"question":"3+5=?","answer":"8","options":["7","8","9"]}]}');
  assert.strictEqual(r.length, 1);
  assert.strictEqual(r[0].q, '3+5=?');
  assert.strictEqual(r[0].ans, '8');
  assert.deepStrictEqual(r[0].ops, ['7', '8', '9']);
});
t('markdown 代码块包裹', () => {
  const txt = '好的，题目如下：\n```json\n{"questions":[{"stem":"1米=几厘米","ans":"100"}]}\n```\n希望有帮助';
  const r = parseGenQuestions(txt);
  assert.strictEqual(r.length, 1);
  assert.strictEqual(r[0].ans, '100');
});
t('直接返回数组', () => {
  const r = parseGenQuestions('[{"stem":"2×6","ans":"12"},{"stem":"9÷3","ans":"3"}]');
  assert.strictEqual(r.length, 2);
  assert.strictEqual(r[1].ans, '3');
});
t('data/key 别名 + 数字答案', () => {
  const r = parseGenQuestions('{"data":[{"题干":"4+4","答案":8}]}');
  assert.strictEqual(r.length, 1);
  assert.strictEqual(r[0].ans, '8');
});
t('布尔答案转对/错', () => {
  const r = parseGenQuestions('{"questions":[{"q":"1+1=2吗","answer":true}]}');
  assert.strictEqual(r[0].ans, '对');
});
t('前后杂文字 + 贪婪取 JSON', () => {
  const r = parseGenQuestions('出题结果：{"questions":[{"stem":"5×5","ans":"25"}]} 完毕');
  assert.strictEqual(r.length, 1);
});
t('过滤缺字段项', () => {
  const r = parseGenQuestions('{"questions":[{"stem":"有题干没答案"},{"ans":"只有答案"},{"stem":"完整","ans":"OK"}]}');
  assert.strictEqual(r.length, 1);
  assert.strictEqual(r[0].q, '完整');
});
t('max 限制', () => {
  const r = parseGenQuestions('{"questions":[{"stem":"a","ans":"1"},{"stem":"b","ans":"2"},{"stem":"c","ans":"3"}]}', 2);
  assert.strictEqual(r.length, 2);
});
t('空/非法输入返回空数组', () => {
  assert.strictEqual(parseGenQuestions('').length, 0);
  assert.strictEqual(parseGenQuestions('完全不是 JSON').length, 0);
  assert.strictEqual(parseGenQuestions(null).length, 0);
  assert.strictEqual(parseGenQuestions('{"foo":1}').length, 0);
});
t('reasoning 模型带思考前缀也能取到', () => {
  const r = parseGenQuestions('<think>让我算算...</think>\n{"questions":[{"stem":"7-2","ans":"5"}]}');
  assert.strictEqual(r.length, 1);
  assert.strictEqual(r[0].ans, '5');
});

console.log('\n== 2. callLLMRaw 透传 check（触发模型池换模型的关键） ==');
(async () => {
  await (async () => {
    const check = txt => { if (!txt) throw new Error('x'); };
    await callLLMRaw('p', {}, check);
    t('有 check 时透传给 aiRequest', () => assert.strictEqual(capturedOpt.check, check));
  })();
  await (async () => {
    await callLLMRaw('p', {});
    t('无 check 时保持空 opt（向后兼容）', () => assert.ok(!capturedOpt.check));
  })();

  console.log('\n结果: ' + pass + ' 通过 / ' + fail + ' 失败');
  process.exit(fail ? 1 : 0);
})();
