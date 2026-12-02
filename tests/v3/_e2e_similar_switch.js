/* v3.15.1 端到端：模拟模型池按组切换，验证"坏格式模型被 check 拒绝→自动换下一个→出题成功"
   取真实 index.html 的 parseGenQuestions + similarFromWrong，mock aiRequest 实现分组切换语义 */
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const html = fs.readFileSync(path.join(__dirname, '..', '..', 'index.html'), 'utf8');
let MAIN = '';
{ const re = /<script(?:\s+src="([^"]+)")?\s*>([\s\S]*?)<\/script>/g; let m; while ((m = re.exec(html))) if (!m[1]) MAIN += m[2] + '\n'; }

/* 抽取：parseGenQuestions + callLLMRaw（callLLMRaw 起至 callLLM 前） */
const s1 = MAIN.indexOf('function callLLMRaw(prompt,cfg,check)');
const e1 = MAIN.indexOf('function callLLM(q,user,cfg,photo)', s1);
const segParse = MAIN.slice(s1, e1);
/* 抽取：similarFromWrong（至 startWrongDue 前） */
const s2 = MAIN.indexOf('function similarFromWrong(i)');
const e2 = MAIN.indexOf('function startWrongDue()', s2);
const segSimilar = MAIN.slice(s2, e2);

/* 模拟"模型池"：第一个坏格式，第二个好格式。aiRequest 严格复刻 runSeq 的 check→format→换模型语义 */
const GOOD = '{"questions":[{"stem":"12和7的和乘2是多少","ans":"38","exp":"(12+7)×2"},{"stem":"15加9的和乘2","ans":"48","exp":"(15+9)×2"}]}';
const modelReplies = [
  '抱歉，我不懂你的问题。',                                   // 模型1：非 JSON
  '```json\n{"data":[{"question":"A","answer":"1"}]}\n```',  // 模型2：代码块+字段别名（只能出1题但仍有效）
  GOOD,                                                       // 模型3：标准
];
let tried = 0;
function aiRequestMock(body, opt, cfg) {
  return new Promise((resolve, reject) => {
    function next(i) {
      if (i >= modelReplies.length) return reject(new Error('无可用模型'));
      tried++;
      const txt = modelReplies[i];
      if (opt && opt.check) {
        try { opt.check(txt); } catch (ce) {
          const fe = new Error(ce.message || 'format'); fe.kind = 'format';
          return next(i + 1); // format 失败 → 换下一个模型（与 runSeq 一致）
        }
      }
      resolve(txt);
    }
    next(0);
  });
}

const els = {};
function mkEl() { return { innerHTML: '', textContent: '', style: {}, disabled: false }; }
els['simMsg_0'] = mkEl();
const document = { getElementById: id => els[id] || (els[id] = mkEl()) };
let quizStarted = false;
const sandbox = {
  console: { log() {}, warn() {}, error() {}, info() {} },
  Date, Math, JSON, Object, Array, String, Number, Boolean, RegExp, Error, Promise,
  setTimeout: fn => fn(),
  hasPerm: () => true,
  getAIcfg: () => ({}),
  aiRequest: aiRequestMock,
  callLLMRaw: null, // 由 segParse 定义
  document,
  S: { wrong: [{ q: '长方形长8宽5求周长', ans: '26', exp: '周长公式', unit: 'qd6a', kp: '周长' }] },
  go: () => { quizStarted = true; },
  QS: null, SIM_Q: null,
};
sandbox.window = sandbox; sandbox.globalThis = sandbox;
vm.createContext(sandbox);
vm.runInContext(segParse, sandbox);   // 定义 parseGenQuestions、callLLMRaw
vm.runInContext(segSimilar, sandbox); // 定义 similarFromWrong
const W = sandbox;

let pass = 0, fail = 0;
function t(name, cond, extra) { if (cond) { console.log('  ✓', name); pass++; } else { console.error('  ✗', name, extra || ''); fail++; } }

(async () => {
  console.log('端到端：坏格式模型 → check 拒绝 → 换模型 → 出题');
  W.similarFromWrong(0);
  await new Promise(r => setTimeout(r, 300));

  t('坏格式模型1被 check 拒绝', tried >= 2, 'tried=' + tried);
  t('模型2的代码块+字段别名被正确识别（旧版会误判失败）', tried === 2, 'tried=' + tried);
  t('成功进入答题界面', quizStarted === true);
  t('QS 有题目', W.QS && W.QS.qs && W.QS.qs.length >= 1, JSON.stringify(W.QS && W.QS.qs && W.QS.qs.length));
  t('别名题字段正确归一化', W.QS && W.QS.qs[0] && W.QS.qs[0].q === 'A' && W.QS.qs[0].ans === '1');
  t('消息提示成功而非报错', els['simMsg_0'].textContent.indexOf('✓') === 0, els['simMsg_0'].textContent);
  t('题型识别：无选项→app', W.QS && W.QS.qs[0] && W.QS.qs[0].app === true);

  console.log('\n结果: ' + pass + ' 通过 / ' + fail + ' 失败');
  process.exit(fail ? 1 : 0);
})();
