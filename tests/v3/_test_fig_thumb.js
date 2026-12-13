/* 真执行 makeFigThumb：用 mock canvas 捕获 drawImage 实参，验证自适应裁切数学正确
   v3.17：坐标 0-1000 [ymin,xmin,ymax,xmax]，输出跟随原图像素（小图不缩、大图限缩），q0.88 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const assert = require('assert');

const html = fs.readFileSync(path.join(__dirname, '..', '..', 'index.html'), 'utf8');
let MAIN = '';
const re = /<script(?:\s+src="([^"]+)")?\s*>([\s\S]*?)<\/script>/g;
let m;
while ((m = re.exec(html))) if (!m[1]) MAIN += m[2] + '\n';

const s = MAIN.indexOf('var FIG_PAD=0.022');
if (s < 0) throw new Error('找不到标记: var FIG_PAD=0.022');
const e = MAIN.indexOf('function renderWrongAnalysis()');
const SRC = MAIN.slice(s, e < 0 ? undefined : e);

let pass = 0, fail = 0;
function t(name, fn) {
  try { fn(); pass++; console.log('  ✓ ' + name); }
  catch (er) { fail++; console.log('  ✗ ' + name + '\n      ' + er.message); }
}

/* mock：记录 drawImage 的 9 个参数；用 naturalWidth/Height 供新实现读取 */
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
      Object.defineProperty(this, 'naturalWidth', { get: () => imgW });
      Object.defineProperty(this, 'naturalHeight', { get: () => imgH });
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

/* 按新算法独立计算期望裁切矩形（ymin,xmin,ymax,xmax 0-1000，padRatio 0.022） */
function expectRect(box, iw, ih) {
  const [ymin, xmin, ymax, xmax] = box;
  const rawW = ((xmax - xmin) / 1000) * iw, rawH = ((ymax - ymin) / 1000) * ih;
  const padX = Math.max(6, Math.round(Math.max(rawW, iw * 0.25) * 0.022));
  const padY = Math.max(6, Math.round(Math.max(rawH, ih * 0.25) * 0.022));
  const sx = Math.max(0, Math.floor((xmin / 1000) * iw - padX));
  const sy = Math.max(0, Math.floor((ymin / 1000) * ih - padY));
  const ex = Math.min(iw, Math.ceil((xmax / 1000) * iw + padX));
  const ey = Math.min(ih, Math.ceil((ymax / 1000) * ih + padY));
  return { sx, sy, sw: ex - sx, sh: ey - sy };
}

(async () => {
  console.log('\n▶ makeFigThumb 自适应裁切数学（图片 1000x800，框 0-1000）');
  const { sb, calls } = buildSandbox(1000, 800);
  /* [ymin,xmin,ymax,xmax]：等价旧版 x=0.2,y=0.25,w=0.5,h=0.5 的区域 */
  const box = [250, 200, 750, 700];
  const out = await sb.makeFigThumb('data:image/jpeg;base64,FAKE', box);

  t('返回对象含 jpeg dataUrl / aspect / 宽高', () => {
    assert.ok(out && typeof out === 'object', 'out=' + out);
    assert.ok(typeof out.dataUrl === 'string' && out.dataUrl.indexOf('data:image/jpeg') === 0);
    assert.ok(out.aspect > 0 && out.width > 0 && out.height > 0);
  });

  t('裁切源矩形符合 0-1000 映射 + 2.2% 外扩', () => {
    const a = calls.drawImage;
    assert.ok(a, '未调用 drawImage');
    const exp = expectRect(box, 1000, 800);
    assert.strictEqual(a[1], exp.sx, 'sx=' + a[1] + ' 期望 ' + exp.sx);
    assert.strictEqual(a[2], exp.sy, 'sy=' + a[2] + ' 期望 ' + exp.sy);
    assert.strictEqual(a[3], exp.sw, 'sw=' + a[3] + ' 期望 ' + exp.sw);
    assert.strictEqual(a[4], exp.sh, 'sh=' + a[4] + ' 期望 ' + exp.sh);
  });

  t('小图（裁切区 < maxSide）保持原始像素，不压成 480', () => {
    const a = calls.drawImage;
    const dw = a[7], dh = a[8];
    const exp = expectRect(box, 1000, 800);
    assert.strictEqual(dw, exp.sw, 'dw 应等于源宽（scale=1）');
    assert.strictEqual(dh, exp.sh, 'dh 应等于源高（scale=1）');
    assert.ok(dw > 480, '本次应大于旧方案 480，实际 ' + dw);
    assert.ok(Math.abs(out.aspect - dw / dh) < 0.001, 'aspect 与宽高比不符');
  });

  t('压缩质量 FIG_Q=0.88', () => {
    assert.strictEqual(calls.dataUrlQ, 0.88, 'q=' + calls.dataUrlQ);
  });

  t('白底填充防黑边（fillRect 铺满画布）', () => {
    assert.ok(calls.fillRect, '未铺白底');
    assert.strictEqual(calls.fillRect[0], 0);
    assert.strictEqual(calls.fillRect[1], 0);
    assert.strictEqual(calls.fillRect[2], calls.canvas.width);
  });

  console.log('\n▶ 边界：图形区在图片边缘（外扩不越界）');
  const b2 = buildSandbox(1000, 800);
  await b2.sb.makeFigThumb('data:image/jpeg;base64,F', [0, 0, 300, 300]);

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

  console.log('\n▶ 边界：整图与超大图限缩');
  const b3 = buildSandbox(600, 400);           // 小图：不应放大也不应缩小
  await b3.sb.makeFigThumb('data:image/jpeg;base64,F', null);
  t('小图整图模式：保持 600x400 原始像素', () => {
    const a = b3.calls.drawImage;
    assert.strictEqual(a[1], 0); assert.strictEqual(a[2], 0);
    assert.strictEqual(a[3], 600); assert.strictEqual(a[4], 400);
    assert.strictEqual(a[7], 600, 'dw=' + a[7]);
    assert.strictEqual(a[8], 400, 'dh=' + a[8]);
  });

  const b4 = buildSandbox(3000, 2000);         // 超大图：等比限缩到 maxSide=980
  await b4.sb.makeFigThumb('data:image/jpeg;base64,F', null);
  t('超大图整图：长边限缩到 980 且保持宽高比', () => {
    const a = b4.calls.drawImage;
    assert.strictEqual(a[3], 3000); assert.strictEqual(a[4], 2000);
    assert.strictEqual(Math.max(a[7], a[8]), 980, 'dw=' + a[7] + ' dh=' + a[8]);
    assert.ok(Math.abs(a[7] / a[8] - 1.5) < 0.01, '宽高比失真');
  });

  t('空 dataUrl → resolve(null) 不抛错', async () => { });
  const b5 = buildSandbox(100, 100);
  const r5 = await b5.sb.makeFigThumb('', null);
  t('空 dataUrl 返回 null', () => assert.strictEqual(r5, null));

  console.log('\n结果: ' + pass + ' 通过 / ' + fail + ' 失败');
  process.exit(fail ? 1 : 0);
})();
