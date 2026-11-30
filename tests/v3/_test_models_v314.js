/* v3.14 模型候选链迁移测试：新 Key 可用模型 + 存量 localStorage 版本迁移 */
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const html = fs.readFileSync(path.join(__dirname, '..', '..', 'index.html'), 'utf8');
let MAIN = '';
{ const re = /<script(?:\s+src="([^"]+)")?\s*>([\s\S]*?)<\/script>/g; let m; while ((m = re.exec(html))) if (!m[1]) MAIN += m[2] + '\n'; }
const m = MAIN.match(/var AIKEY=[\s\S]*?function isAIReady\(c\)\{return [^\n]*\}/);
assert.ok(m, 'AI 配置区块未找到');
const m2 = MAIN.match(/var FTKEY=[\s\S]*?function saveFT\(c\)\{[^\n]*\}/);
assert.ok(m2, 'FT 区块未找到');

const store = new Map();
const sandbox = {
  console: { log() {}, warn() {}, error() {} },
  Date, Math, JSON, Object, Array, String, Number, Boolean, RegExp, Error,
  lsGet: k => store.has(k) ? store.get(k) : null,
  lsSet: (k, v) => { store.set(k, String(v)); return true; }
};
sandbox.window = sandbox; sandbox.globalThis = sandbox;
vm.createContext(sandbox);
vm.runInContext(m[0] + '\n' + m2[0], sandbox);
const S = sandbox;

let pass = 0, fail = 0;
function t(name, fn) {
  try { fn(); console.log('  ✓', name); pass++; }
  catch (e) { console.error('  ✗', name, '→', e.message); fail++; }
}

console.log('== 1. 默认配置 ==');
t('默认模型改为 auto-fast', () => assert.strictEqual(S.DEFAULT_AI.model, 'auto-fast'));
t('默认端点仍是同源代理', () => assert.strictEqual(S.DEFAULT_AI.endpoint, '/ai/chat/completions'));

console.log('== 2. 候选链内容（实测可用模型）==');
t('候选链首项是 auto-fast（最快最稳）', () => assert.strictEqual(S.FT_DEFAULT.chain[0], 'auto-fast'));
t('候选链含全部 9 个文本可用模型', () => {
  ['auto-fast','glm-x-preview','glm-5.3-flashx-legal','deepseek-v4-flash','Qwen3.8-Max','qwen4-max','glm-5.3','qwen3.8-flash','deepseek-v4.1-flash']
    .forEach(x => assert.ok(S.FT_DEFAULT.chain.includes(x), '缺 ' + x));
});
t('候选链含全部 7 个视觉可用模型', () => {
  ['auto-fast','glm-x-preview','glm-5.3-flashx-legal','gemini-3-flash','auto-vision','qwen3.8-flash','gemini-3.1-pro']
    .forEach(x => assert.ok(S.FT_DEFAULT.chain.includes(x), '缺 ' + x));
});
t('候选链已剔除失效模型', () => {
  ['glm-5.3-flash','kimi-k3','Hy4','MiniMax-M3','glm-4.6v','auto','space-bunny','mimo-v2.6-pro','glm-5v-turbo']
    .forEach(x => assert.ok(!S.FT_DEFAULT.chain.includes(x), '仍含失效模型 ' + x));
});
t('VISION_MODELS 与视觉可用清单一致', () => {
  ['auto-fast','glm-x-preview','glm-5.3-flashx-legal','gemini-3-flash','auto-vision','qwen3.8-flash','gemini-3.1-pro']
    .forEach(x => assert.strictEqual(S.VISION_MODELS[x], 1, '缺视觉 ' + x));
  ['glm-5.3-flash','kimi-k3','glm-4.6v'].forEach(x => assert.ok(!S.VISION_MODELS[x], '仍含失效视觉 ' + x));
});
t('AI_MODELS 下拉列表无失效模型', () => {
  const mm = MAIN.match(/var AI_MODELS=\[([\s\S]*?)\n\];/);
  assert.ok(mm);
  ['glm-5.3-flash','kimi-k3','MiniMax-M3','glm-4.6v','space-bunny'].forEach(x => assert.ok(!mm[1].includes("id:'" + x + "'"), '下拉仍含 ' + x));
});

console.log('== 3. 存量 localStorage 迁移 ==');
t('无存储时用默认新链', () => {
  store.clear();
  const c = S.getFT();
  assert.strictEqual(JSON.stringify(c.chain), JSON.stringify(S.FT_DEFAULT.chain));
});
t('旧 chain（失效模型）自动替换为新链', () => {
  store.clear();
  store.set('qd6_aift', JSON.stringify({ on:1, chain:['glm-5.3-flash','kimi-k3','Hy4'], chainVer:20261129 }));
  const c = S.getFT();
  assert.strictEqual(JSON.stringify(c.chain), JSON.stringify(S.FT_DEFAULT.chain));
  assert.strictEqual(c.chainVer, 20261130);
  const saved = JSON.parse(store.get('qd6_aift'));
  assert.strictEqual(JSON.stringify(saved.chain), JSON.stringify(S.FT_DEFAULT.chain), '迁移结果未落盘');
});
t('已是新版本时不重复覆盖用户自定义链', () => {
  store.clear();
  const custom = ['auto-fast','gemini-3-flash'];
  store.set('qd6_aift', JSON.stringify({ on:1, chain:custom, chainVer:20261130 }));
  const c = S.getFT();
  assert.strictEqual(JSON.stringify(c.chain), JSON.stringify(custom));
});
t('旧默认模型 glm-5.3-flash 自愈为 auto-fast', () => {
  store.clear();
  store.set('qd6_ai', JSON.stringify({ endpoint:'/ai/chat/completions', model:'glm-5.3-flash', key:'' }));
  const c = S.getAIcfg();
  assert.strictEqual(c.model, 'auto-fast');
  assert.strictEqual(JSON.parse(store.get('qd6_ai')).model, 'auto-fast', '自愈未落盘');
});
t('用户自定义的有效模型不被覆盖', () => {
  store.clear();
  store.set('qd6_ai', JSON.stringify({ endpoint:'/ai/chat/completions', model:'glm-x-preview', key:'' }));
  assert.strictEqual(S.getAIcfg().model, 'glm-x-preview');
});

console.log('\n结果：' + pass + ' 通过 / ' + fail + ' 失败');
process.exit(fail ? 1 : 0);
