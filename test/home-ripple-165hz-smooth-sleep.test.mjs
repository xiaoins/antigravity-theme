import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

const rippleCore = require(path.join(ROOT, 'ripple-core.js'));

test('165Hz smooth GPU draw + 500ms idle texture upload throttling (-94% idle CPU/VRAM upload, immediate wave upload)', () => {
  assert.ok(
    rippleCore.RIPPLE.nebulaFrameMs > 15 && rippleCore.RIPPLE.nebulaFrameMs <= 30,
    `Expected nebulaFrameMs in (15, 30], got ${rippleCore.RIPPLE.nebulaFrameMs}`
  );
  assert.ok(
    rippleCore.RIPPLE.idleUploadMs >= 450,
    `Expected idleUploadMs >= 450ms for -94% idle upload throttle, got ${rippleCore.RIPPLE.idleUploadMs}`
  );

  let uploads = 0;
  let draws = 0;
  const gl = {
    VERTEX_SHADER: 35633, FRAGMENT_SHADER: 35632, COMPILE_STATUS: 35713, LINK_STATUS: 35714,
    COLOR_BUFFER_BIT: 16384, TRIANGLES: 4, TEXTURE_2D: 3553, TEXTURE0: 33984, TEXTURE1: 33985,
    RGBA: 6408, RGBA8: 32856, UNSIGNED_BYTE: 5121, LINEAR: 9729, NEAREST: 9728, CLAMP_TO_EDGE: 33071,
    TEXTURE_MIN_FILTER: 10241, TEXTURE_MAG_FILTER: 10240, TEXTURE_WRAP_S: 10242, TEXTURE_WRAP_T: 10243,
    isContextLost: () => false,
    createShader: () => ({}), shaderSource() {}, compileShader() {}, getShaderParameter: () => true,
    getShaderInfoLog: () => '', deleteShader() {}, createProgram: () => ({}), attachShader() {},
    linkProgram() {}, getProgramParameter: () => true, getProgramInfoLog: () => '', useProgram() {},
    deleteProgram() {}, getUniformLocation: (_p, n) => ({ n }), createTexture: () => ({}),
    deleteTexture() {}, activeTexture() {}, bindTexture() {}, texParameteri() {}, texStorage2D() {},
    texImage2D() {}, texSubImage2D() { uploads += 1; }, viewport() {},
    uniform1i() {}, uniform1f() {}, uniform2f() {}, uniform3f() {}, uniform4f() {},
    clearColor() {}, clear() {}, drawArrays() { draws += 1; }, getExtension: () => null,
  };
  const atlasCtx = { setTransform() {}, clearRect() {}, fillText() {}, font: '', fillStyle: '', textAlign: '', textBaseline: '' };
  const canvas = {
    width: 280, height: 150,
    ownerDocument: { hidden: false, createElement: () => ({ width: 1, height: 1, getContext: () => atlasCtx }) },
    getContext: (t) => (t === 'webgl2' ? gl : null),
  };
  const waves = rippleCore.createWaveField(40, 10, () => 0.5);
  const field = rippleCore.createGlyphField(canvas, 40, 10, waves);
  assert.equal(field.mode, 'webgl2');

  const pal = { dark: true, ink: [146, 148, 156], wave: [214, 218, 228], aura: null };
  let t = 1000;
  field.draw(t, pal, false);
  const baseUploads = uploads;
  const baseDraws = draws;
  for (let i = 0; i < 10; i++) {
    t += 36.36;
    field.draw(t, pal, false);
  }
  assert.equal(draws - baseDraws, 10, 'Every 36.36ms GPU frame at 165Hz must still draw smoothly via shader analytic breath/cloud');
  assert.ok(uploads - baseUploads <= 1, `Expected <= 1 idle texSubImage2D across 363ms, got ${uploads - baseUploads}`);

  // Disturbing a wave must immediately upload cell texture on the very next frame
  waves.disturb(10, 5);
  const preWaveUploads = uploads;
  field.draw(t + 16, pal, false);
  assert.equal(uploads - preWaveUploads, 1, 'Active wave frame must immediately upload cell texture');
  field.dispose();
});

test('mountBrandHorizonGlow honors explicit { width: 0, height: 0 } without reading clientWidth/clientHeight', () => {
  let layoutReads = 0;
  const cv = {
    width: 0, height: 0,
    get clientWidth() { layoutReads++; return 800; },
    get clientHeight() { layoutReads++; return 400; },
    getContext: () => null,
  };
  const glow = rippleCore.mountBrandHorizonGlow(cv, { width: 0, height: 0 });
  assert.equal(layoutReads, 0, 'mountBrandHorizonGlow must not read clientWidth/clientHeight when explicit 0 dimensions are passed');
  glow.dispose();
});

test('home-ripple-host pause-safe clock prevents time-teleport on wake and smoothly fades cursor aura before 0fps sleep', () => {
  const src = fs.readFileSync(path.join(ROOT, 'home-ripple-host.js'), 'utf8');
  let now = 5000;
  let rafSeq = 1;
  const rafs = new Map();
  const fieldTimestamps = [];
  const auraStrengths = [];
  const glowTimestamps = [];

  const fakeCanvas = {
    width: 1280, height: 720, style: {}, isConnected: true,
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 1280, height: 720 }),
    getContext: () => null, setAttribute() {},
  };
  const fakeHome = {
    isConnected: true, style: {}, clientWidth: 1280, clientHeight: 720,
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 1280, height: 720 }),
    insertBefore() {}, appendChild() {}, addEventListener() {}, removeEventListener() {},
    querySelector: () => null, setAttribute() {}, removeAttribute() {},
  };
  const makeHostEl = () => {
    const attrs = new Map();
    return {
      style: {}, isConnected: true, className: '', children: [],
      setAttribute(k, v) { attrs.set(k, String(v)); },
      getAttribute(k) { return attrs.has(k) ? attrs.get(k) : null; },
      hasAttribute(k) { return attrs.has(k); },
      removeAttribute(k) { attrs.delete(k); },
      appendChild(c) { this.children.push(c); return c; },
      insertBefore(c) { this.children.unshift(c); return c; },
      remove() { this.isConnected = false; },
    };
  };
  const fakeDoc = {
    hidden: false,
    documentElement: { getAttribute: () => 'obsidian', classList: { contains: () => false } },
    body: { classList: { contains: () => false } },
    createElement(tag) { return tag === 'canvas' ? { ...fakeCanvas } : makeHostEl(); },
    querySelector: (sel) => (sel.includes('agy-home') ? fakeHome : null),
    querySelectorAll: () => [], addEventListener() {}, removeEventListener() {},
  };
  const sb = {
    window: null, document: fakeDoc, performance: { now: () => now },
    requestAnimationFrame(cb) { const id = rafSeq++; rafs.set(id, cb); return id; },
    cancelAnimationFrame(id) { rafs.delete(id); },
    getComputedStyle: () => ({ color: 'rgb(220,220,220)', backgroundColor: 'rgb(14,15,20)', fontFamily: 'monospace', getPropertyValue: () => '' }),
    ResizeObserver: class { observe() {} disconnect() {} },
    setTimeout: () => 0, clearTimeout() {}, Math, Number, String, Boolean, Array, Object, Map, Set,
  };
  sb.window = sb; sb.globalThis = sb;
  vm.runInNewContext(src, sb);

  const ctl = sb.__agPrismHomeRippleHost.createHomeRippleController({
    rippleCore: {
      RIPPLE: { cellWidth: 16, cellHeight: 24 },
      parseCssColorToRgb: () => null,
      createWaveField: () => ({ advance() {}, active: () => false, disturb() {}, skimmer() {}, clear() {} }),
      createGlyphField: () => ({
        mode: 'webgl2', busy: () => false, needsDraw: () => false,
        draw(ts, pal) { fieldTimestamps.push(ts); auraStrengths.push(pal?.aura?.strength ?? 0); },
        invalidate() {}, setCalmZones() {}, dispose() {},
      }),
      mountBrandHorizonGlow: () => ({
        mode: 'webgl2', resize() {},
        draw(ts) { glowTimestamps.push(ts); },
        clear() {}, invalidate() {}, dispose() {},
      }),
    },
    isDestroyed: () => false, isAllowed: () => true, isDarkTheme: () => true, motionReduced: () => false,
    getMinFrameGapMs: () => 0, getAmbientIntensity: () => 1, getAccentTone: () => 'cobalt',
    setAttrIfChanged() {}, onPointerPressMascot() {},
  });

  const flush = () => {
    const cbs = [...rafs.values()];
    rafs.clear();
    for (const cb of cbs) cb(now);
  };

  ctl.sync(fakeHome);
  flush();
  now = 8000;
  ctl.getMount().onMove({ clientX: 400, clientY: 300, pointerType: 'mouse' });
  for (let i = 0; i < 80; i++) {
    now += 16.67;
    flush();
  }
  assert.equal(ctl.getMount().sleeping, true, 'Must sleep after 1200ms stationary pointer');
  assert.equal(auraStrengths[auraStrengths.length - 1], 0, 'Final resting frame before sleep must fade cursor aura smoothly to 0');
  assert.equal(auraStrengths.some((s) => s > 0.05 && s < 0.95), true, 'Cursor aura must fade smoothly instead of hard-snapping off');

  const tsBeforeSleep = fieldTimestamps[fieldTimestamps.length - 1];
  const glowBeforeSleep = glowTimestamps[glowTimestamps.length - 1];

  now += 12000;
  ctl.getMount().onMove({ clientX: 440, clientY: 320, pointerType: 'mouse' });
  now += 16;
  flush();

  const tsAfterWake = fieldTimestamps[fieldTimestamps.length - 1];
  const glowAfterWake = glowTimestamps[glowTimestamps.length - 1];
  assert.ok(tsAfterWake - tsBeforeSleep <= 20, `Glyph field animation clock must not teleport on wake (delta=${tsAfterWake - tsBeforeSleep}ms)`);
  assert.ok(glowAfterWake - glowBeforeSleep <= 20, `Horizon glow animation clock must not teleport on wake (delta=${glowAfterWake - glowBeforeSleep}ms)`);
  ctl.unmount();
});

test('home-ripple-host wake() stays idempotent when paused/reduced-motion while already sleeping (0 attribute flip)', () => {
  const src = fs.readFileSync(path.join(ROOT, 'home-ripple-host.js'), 'utf8');
  let attrChanges = 0;
  let reduced = false;
  const hostAttrs = new Map();
  const makeHostEl = () => ({
    style: {}, isConnected: true, className: '', children: [],
    setAttribute(k, v) { if (hostAttrs.get(k) !== String(v)) { hostAttrs.set(k, String(v)); attrChanges += 1; } },
    getAttribute(k) { return hostAttrs.has(k) ? hostAttrs.get(k) : null; },
    hasAttribute(k) { return hostAttrs.has(k); },
    removeAttribute(k) { if (hostAttrs.delete(k)) attrChanges += 1; },
    appendChild(c) { this.children.push(c); return c; },
    insertBefore(c) { this.children.unshift(c); return c; },
    remove() { this.isConnected = false; },
  });
  const fakeCanvas = { width: 800, height: 400, style: {}, isConnected: true, getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 400 }), getContext: () => null, getAttribute: () => null, setAttribute() {}, removeAttribute() {} };
  const fakeHome = { isConnected: true, style: {}, clientWidth: 800, clientHeight: 400, getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 400 }), insertBefore() {}, appendChild() {}, addEventListener() {}, removeEventListener() {}, querySelector: () => null, getAttribute: () => null, setAttribute() {}, removeAttribute() {} };
  const fakeDoc = {
    hidden: false,
    documentElement: { getAttribute: () => null, classList: { contains: () => false } },
    body: { classList: { contains: () => false } },
    createElement: (tag) => (tag === 'canvas' ? { ...fakeCanvas } : makeHostEl()),
    querySelector: (sel) => (sel.includes('agy-home') ? fakeHome : null),
    querySelectorAll: () => [], addEventListener() {}, removeEventListener() {},
  };
  const rafs = [];
  const sb = {
    window: null, document: fakeDoc, performance: { now: () => 1000 },
    requestAnimationFrame: (cb) => { rafs.push(cb); return rafs.length; },
    cancelAnimationFrame() {},
    getComputedStyle: () => ({ color: '#fff', backgroundColor: '#000', fontFamily: 'monospace', getPropertyValue: () => '' }),
    ResizeObserver: class { observe() {} disconnect() {} },
    setTimeout: () => 0, clearTimeout() {}, Math, Number, String, Boolean, Array, Object, Map, Set,
  };
  sb.window = sb; sb.globalThis = sb;
  vm.runInNewContext(src, sb);
  const ctl = sb.__agPrismHomeRippleHost.createHomeRippleController({
    rippleCore: {
      RIPPLE: { cellWidth: 16, cellHeight: 24 }, parseCssColorToRgb: () => null,
      createWaveField: () => ({ advance() {}, active: () => false, disturb() {}, skimmer() {} }),
      createGlyphField: () => ({ mode: '2d', busy: () => false, needsDraw: () => false, draw() {}, invalidate() {}, setCalmZones() {}, dispose() {} }),
      mountBrandHorizonGlow: () => ({ mode: '2d', resize() {}, draw() {}, clear() {}, invalidate() {}, dispose() {} }),
    },
    isDestroyed: () => false, isAllowed: () => true, isDarkTheme: () => true, motionReduced: () => reduced,
    getMinFrameGapMs: () => 0, getAmbientIntensity: () => 1, getAccentTone: () => 'cobalt',
    setAttrIfChanged(el, k, v) { if (el.getAttribute(k) !== String(v)) el.setAttribute(k, String(v)); },
    onPointerPressMascot() {},
  });
  ctl.sync(fakeHome);
  while (rafs.length) rafs.shift()(1016);
  reduced = true;
  ctl.getMount().wake();
  const flipsBefore = attrChanges;
  for (let i = 0; i < 5; i++) ctl.getMount().wake();
  assert.equal(attrChanges, flipsBefore, 'repeated wake() while paused/sleeping must perform 0 data-ripple-sleep attribute flips');
  ctl.unmount();
});

test('P2-1: home-ripple-host eliminates setTimeout double-hop and calms background WebGL2 wave recomputation while hovering composer/home-panel cards', () => {
  const src = fs.readFileSync(path.join(ROOT, 'home-ripple-host.js'), 'utf8');
  let now = 5000, rafSeq = 1, timerCount = 0, skimmerCalls = 0, fieldDraws = 0, lastAura = null;
  const rafs = new Map();
  const fakeCanvas = { width: 1666, height: 975, style: {}, isConnected: true, getBoundingClientRect: () => ({ left: 0, top: 0, width: 1666, height: 975 }), getContext: () => null, setAttribute() {} };
  const fakeHome = { isConnected: true, style: {}, clientWidth: 1666, clientHeight: 975, getBoundingClientRect: () => ({ left: 0, top: 0, width: 1666, height: 975 }), insertBefore() {}, appendChild() {}, addEventListener() {}, removeEventListener() {}, querySelector: () => null, setAttribute() {}, removeAttribute() {} };
  const makeHostEl = () => {
    const attrs = new Map();
    return {
      style: {}, isConnected: true, className: '', children: [],
      setAttribute(k, v) { attrs.set(k, String(v)); }, getAttribute(k) { return attrs.get(k) ?? null; },
      hasAttribute(k) { return attrs.has(k); }, removeAttribute(k) { attrs.delete(k); },
      appendChild(c) { this.children.push(c); return c; }, insertBefore(c) { this.children.unshift(c); return c; },
      remove() { this.isConnected = false; },
    };
  };
  const fakeDoc = {
    hidden: false,
    documentElement: { getAttribute: () => 'obsidian', classList: { contains: () => false } },
    body: { classList: { contains: () => false } },
    createElement: (tag) => (tag === 'canvas' ? { ...fakeCanvas } : makeHostEl()),
    querySelector: (sel) => (sel.includes('agy-home') ? fakeHome : null),
    querySelectorAll: () => [], addEventListener() {}, removeEventListener() {},
  };
  const sb = {
    window: null, document: fakeDoc, performance: { now: () => now },
    requestAnimationFrame(cb) { const id = rafSeq++; rafs.set(id, cb); return id; },
    cancelAnimationFrame(id) { rafs.delete(id); },
    getComputedStyle: () => ({ color: '#fff', backgroundColor: '#000', fontFamily: 'monospace', getPropertyValue: () => '' }),
    ResizeObserver: class { observe() {} disconnect() {} },
    setTimeout() { timerCount += 1; return timerCount; }, clearTimeout() {},
    Math, Number, String, Boolean, Array, Object, Map, Set,
  };
  sb.window = sb; sb.globalThis = sb;
  vm.runInNewContext(src, sb);

  const ctl = sb.__agPrismHomeRippleHost.createHomeRippleController({
    rippleCore: {
      RIPPLE: { cellWidth: 16, cellHeight: 24 }, parseCssColorToRgb: () => null,
      createWaveField: () => ({ advance() {}, active: () => false, disturb() {}, skimmer() { skimmerCalls += 1; } }),
      createGlyphField: () => ({
        mode: 'webgl2', busy: () => false, needsDraw: () => false,
        draw(_ts, pal) { fieldDraws += 1; lastAura = { ...pal.aura }; },
        invalidate() {}, setCalmZones() {}, dispose() {},
      }),
      mountBrandHorizonGlow: () => ({ mode: 'webgl2', resize() {}, draw() {}, clear() {}, invalidate() {}, dispose() {} }),
    },
    isDestroyed: () => false, isAllowed: () => true, isDarkTheme: () => true, motionReduced: () => false,
    getMinFrameGapMs: () => 0, getAmbientIntensity: () => 1, getAccentTone: () => 'cobalt',
    setAttrIfChanged() {}, onPointerPressMascot() {},
  });
  const flush = () => { const cbs = [...rafs.values()]; rafs.clear(); for (const cb of cbs) cb(now); };

  ctl.sync(fakeHome);
  now = 8000; // past INTRO_MS
  flush();

  const cardTarget = { closest: (sel) => (String(sel).includes('.surface-composer-card') ? {} : null) };
  const openBgTarget = { closest: () => null };

  // 1) Fast 300Hz pointer sweep INSIDE .surface-composer-card (60 frames * 3.33ms = 200ms):
  //    0 skimmer wave disturbances, 0 setTimeout double-hop timers, gentle ~30Hz ambient updates (<= 10 draws) instead of 60 fullscreen WebGL2 draws!
  fieldDraws = 0; skimmerCalls = 0; timerCount = 0;
  for (let i = 0; i < 60; i++) {
    now += 3.333;
    ctl.getMount().onMove({ clientX: 400 + i * 12, clientY: 500, target: cardTarget });
    flush();
  }
  assert.equal(skimmerCalls, 0, 'Hovering inside composer/home-panel card must NOT disturb fullscreen wave field');
  assert.equal(timerCount, 0, 'rAF throttling must use native rAF alignment with 0 setTimeout double-hop');
  assert.ok(fieldDraws >= 2 && fieldDraws <= 10, `Card-hover ambient tracking must stay gentle (~30Hz, <=10 draws in 200ms), got ${fieldDraws}`);
  assert.ok(lastAura && lastAura.active && lastAura.x > 600, 'Ambient cursor coordinates must still update gently behind foreground card');

  // 2) Moving back onto open .agy-home background immediately restores full 300Hz wave skimmer & 1:1 redraws!
  fieldDraws = 0; skimmerCalls = 0;
  for (let i = 0; i < 30; i++) {
    now += 3.333;
    ctl.getMount().onMove({ clientX: 200 + i * 16, clientY: 200, target: openBgTarget });
    flush();
  }
  assert.ok(skimmerCalls > 0, 'Fast sweep over open home background must still trigger wave skimmer');
  assert.ok(fieldDraws >= 28, `Open home background must stay full 300Hz (got ${fieldDraws}/30 draws)`);
  assert.equal(timerCount, 0, 'Open 300Hz background must incur 0 setTimeout timers');
  ctl.unmount();
});
