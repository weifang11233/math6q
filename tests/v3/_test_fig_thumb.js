/* 真执行 makeFigThumb：用 mock canvas 捕获 drawImage 实参，验证裁切矩形数学正确 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const assert = require('assert');

const html = fs.readFileSync(path.join(__dirname, '..', '..', 'index.html'), 'utf8');
let MAIN = '';
const re = /<script(?:\s+src="([^"]+)")?\s*>([\s\S]*?)<\/script>/g;
let m;
while ((m = re.exec(html))) if (!m[1]) MAIN += m[2] + '\n';

const s = MAIN.indexOf('var FIG_MAX=480');
const e = MAIN.indexOf('function renderWrongAnalysis()');
const SRC = MAIN.slice(s, e);

let pass = 0, fail = 0;
function t(name, fn) {
  try { fn(); pass++; console.log('  ✓ ' + name); }
  catch (er) { fail++; console.log('  ✗ ' + name + '\n      ' + er.message); }
}

/* mock：真实图片 1000x800，记录 drawImage 的 9 个参数 */
function buildSandbox(imgW, imgH) {
  const calls = { drawImage: null, canvas: null, fillRect: null, dataUrlQ: null };
  const ctx = {
    fillStyle: '',
    fillRect: function (a, b, c, d) { calls.fillRect = [a, b, c, d]; },
    drawImage: function () { calls.drawImage = Array.prototype.slice.call(arguments); }
  };
  function Canvas() { this.width = 0; this.height = 0; }
  Canvas.prototype.getContext = function () { return ctx; };
  Canvas.prototype.toDataURL = function (type, q) { calls.dataUrlQ = q; return 'data:image/jpeg;base64,MOCK' + this.width + 'x' + this.height; };
  const sb = {
    console, Math, Array, Number, String, Object, JSON, Promise, Date, Error, isFinite,
    document: { createElement: function () { const c = new Canvas(); calls.canvas = c; return c; } },
    Image: function () {
      const self = this;
      Object.defineProperty(this, 'width', { get: () => imgW, set: () => { } });
      Object.defineProperty(this, 'height', { get: () => imgH, set: () => { } });
      Object.defineProperty(this, 'src', {
        set: function () { setTimeout(function () { self.onload && self.onload(); }, 0); }
      });
    }
  };
  sb.window = sb; sb.globalThis = sb;
  vm.createContext(sb);
  vm.runInContext(SRC, sb);
  return { sb, calls };
}

(async () => {
  console.log('\n▶ makeFigThumb 真实裁切数学（图片 1000x800）');

  const { sb, calls } = buildSandbox(1000, 800);

  await new Promise(r => setTimeout(r, 50));
  const out = await sb.makeFigThumb('data:image/jpeg;base64,FAKE', [0.2, 0.25, 0.5, 0.5]);
  await new Promise(r => setTimeout(r, 20));

  t('返回了 dataURL', () => {
    assert.ok(typeof out === 'string' && out.indexOf('data:image/jpeg') === 0, 'out=' + out);
  });

  t('裁切源矩形 = 0.2/0.25/0.5/0.5 比例 × 1000x800（含 4% 外扩）', () => {
    const a = calls.drawImage;
    assert.ok(a, '未调用 drawImage');
    /* sx,sy,sw,sh,dx,dy,dw,dh */
    const sx = a[1], sy = a[2], sw = a[3], sh = a[4];
    /* 原始: sx=200, sy=200, sw=500, sh=400; pad = max(500,400)*0.04 = 20 */
    const expX = 200 - 20, expY = 200 - 20, expW = 500 + 40, expH = 400 + 40;
    assert.strictEqual(sx, expX, 'sx=' + sx + ' 期望 ' + expX);
    assert.strictEqual(sy, expY, 'sy=' + sy + ' 期望 ' + expY);
    assert.strictEqual(sw, expW, 'sw=' + sw + ' 期望 ' + expW);
    assert.strictEqual(sh, expH, 'sh=' + sh + ' 期望 ' + expH);
  });

  t('输出尺寸受 FIG_MAX=480 限制（长边 ≤ 480）', () => {
    const a = calls.drawImage;
    const dw = a[7], dh = a[8];
    assert.ok(Math.max(dw, dh) <= 480, 'dw=' + dw + ' dh=' + dh);
    assert.ok(Math.max(dw, dh) === 480, '长边应正好 480，实际 ' + Math.max(dw, dh));
    /* 保持宽高比：540x440 → 480x391（整数取整有 ±1px 误差） */
    const expH = Math.max(1, Math.round(440 * 480 / 540));
    assert.ok(Math.abs(dh - expH) <= 1, '输出高 ' + dh + ' 期望约 ' + expH);
    const expIn = (540 / 440), outIn = (dw / dh);
    assert.ok(Math.abs(expIn - outIn) < 0.01, '宽高比失真 ' + outIn.toFixed(4) + ' vs ' + expIn.toFixed(4));
  });

  t('压缩质量用 FIG_Q=0.5', () => {
    assert.strictEqual(calls.dataUrlQ, 0.5, 'q=' + calls.dataUrlQ);
  });

  t('白底填充防黑边（fillRect 铺满画布）', () => {
    assert.ok(calls.fillRect, '未铺白底');
    assert.strictEqual(calls.fillRect[0], 0);
    assert.strictEqual(calls.fillRect[1], 0);
  });

  console.log('\n▶ 边界：图形区在图片边缘（外扩不越界）');
  const b2 = buildSandbox(1000, 800);
  await new Promise(r => setTimeout(r, 50));
  await b2.sb.makeFigThumb('data:image/jpeg;base64,F', [0, 0, 0.3, 0.3]);
  await new Promise(r => setTimeout(r, 20));

  t('左上角图形区：sx/sy 不为负', () => {
    const a = b2.calls.drawImage;
    assert.ok(a[1] >= 0, 'sx=' + a[1]);
    assert.ok(a[2] >= 0, 'sy=' + a[2]);
  });

  t('右下角图形区：sw/sh 不超出图片', () => {
    const a = b2.calls.drawImage;
    assert.ok(a[1] + a[3] <= 1000, 'sx+sw=' + (a[1] + a[3]));
    assert.ok(a[2] + a[4] <= 800, 'sy+sh=' + (a[2] + a[4]));
  });

  console.log('\n▶ 边界：figBox 为 null 时整图缩放');
  const b3 = buildSandbox(1000, 800);
  await new Promise(r => setTimeout(r, 50));
  await b3.sb.makeFigThumb('data:image/jpeg;base64,F', null);
  await new Promise(r => setTimeout(r, 20));

  t('整图模式：sx=0,sy=0,sw=1000,sh=800', () => {
    const a = b3.calls.drawImage;
    assert.strictEqual(a[1], 0); assert.strictEqual(a[2], 0);
    assert.strictEqual(a[3], 1000); assert.strictEqual(a[4], 800);
  });

  t('整图模式：缩到长边 480', () => {
    const a = b3.calls.drawImage;
    assert.strictEqual(Math.max(a[7], a[8]), 480, 'dw=' + a[7] + ' dh=' + a[8]);
  });

  console.log('\n结果: ' + pass + ' 通过 / ' + fail + ' 失败');
  process.exit(fail ? 1 : 0);
})();