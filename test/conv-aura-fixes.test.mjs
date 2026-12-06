import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(import.meta.dirname, '..');
const rippleCore = require(path.join(ROOT, 'ripple-core.js'));

function makeClock(start = 1000) {
  let now = start;
  let seq = 1;
  const timers = new Map();
  const rafs = new Map();
  return {
    get now() { return now; },
    set now(v) { now = v; },
    timers,
    rafs,
    performance: { now: () => now },
    setTimeout(fn, ms = 0) {
      const id = seq++;
      timers.set(id, { fn, due: now + Math.max(0, Number(ms) || 0) });
      return id;
    },
    clearTimeout(id) { timers.delete(id); },
    requestAnimationFrame(fn) {
      const id = seq++;
      rafs.set(id, fn);
      return id;
    },
    cancelAnimationFrame(id) { rafs.delete(id); },
    flushRafs(stepMs = 16) {
      now += stepMs;
      const list = [...rafs.entries()];
      rafs.clear();
      for (const [, fn] of list) fn(now);
      return list.length;
    },
    advance(deltaMs, tickMs = 16) {
      const end = now + deltaMs;
      while (now < end) {
        let nextT = null;
        for (const [id, t] of timers.entries()) {
          if (t.due <= end && (!nextT || t.due < nextT.t.due)) nextT = { id, t };
        }
        const nextR = rafs.size > 0 ? Math.min(end, now + tickMs) : Infinity;
        if (nextT && nextT.t.due <= nextR) {
          now = nextT.t.due;
          timers.delete(nextT.id);
          nextT.t.fn();
        } else if (nextR < Infinity) {
          now = nextR;
          const list = [...rafs.entries()];
          rafs.clear();
          for (const [, fn] of list) fn(now);
        } else {
          now = end;
        }
      }
    },
  };
}

function makeMiniEl(tag, doc, opts = {}) {
  const attrs = new Map();
  const listeners = new Map();
  const kids = [];
  const el = {
    nodeType: 1,
    tagName: String(tag).toUpperCase(),
    className: '',
    dataset: {},
    width: tag === 'canvas' ? (opts.cw ?? 0) : undefined,
    height: tag === 'canvas' ? (opts.ch ?? 0) : undefined,
    clientWidth: opts.w ?? 0,
    clientHeight: opts.h ?? 0,
    hidden: false,
    isConnected: true,
    parentNode: null,
    parentElement: null,
    ownerDocument: doc,
    children: kids,
    style: { setProperty(k, v) { this[k] = String(v); }, removeProperty(k) { delete this[k]; } },
    get firstChild() { return kids[0] || null; },
    setAttribute(k, v) {
      attrs.set(k, String(v));
      if (k === 'data-ag-cs-perf-mode') el.dataset.agCsPerfMode = String(v);
    },
    getAttribute(k) { return attrs.has(k) ? attrs.get(k) : null; },
    hasAttribute(k) { return attrs.has(k); },
    removeAttribute(k) {
      attrs.delete(k);
      if (k === 'data-ag-cs-perf-mode') delete el.dataset.agCsPerfMode;
    },
    appendChild(c) {
      c.parentNode = c.parentElement = el;
      c.isConnected = true;
      kids.push(c);
      return c;
    },
    insertBefore(c, ref) {
      c.parentNode = c.parentElement = el;
      c.isConnected = true;
      const idx = ref ? kids.indexOf(ref) : -1;
      if (idx >= 0) kids.splice(idx, 0, c);
      else kids.unshift(c);
      return c;
    },
    replaceChild(next, old) {
      const idx = kids.indexOf(old);
      if (idx >= 0) kids.splice(idx, 1, next);
      else kids.push(next);
      old.parentNode = old.parentElement = null;
      old.isConnected = false;
      next.parentNode = next.parentElement = el;
      next.isConnected = true;
      return old;
    },
    replaceWith(next) { if (el.parentNode) el.parentNode.replaceChild(next, el); },
    remove() {
      if (el.parentNode) {
        const i = el.parentNode.children.indexOf(el);
        if (i >= 0) el.parentNode.children.splice(i, 1);
        el.parentNode = el.parentElement = null;
      }
      el.isConnected = false;
    },
    matches(sel) {
      return String(sel).split(',').map((s) => s.trim()).filter(Boolean).some((part) => {
        if (part.startsWith('.')) return el.className.split(/\s+/).includes(part.slice(1));
        const m = part.match(/^\[([^\]=]+)="([^"]+)"\]$/);
        if (m) return el.getAttribute(m[1]) === m[2];
        return false;
      });
    },
    closest(sel) {
      let cur = el;
      while (cur) {
        if (typeof cur.matches === 'function' && cur.matches(sel)) return cur;
        cur = cur.parentElement;
      }
      return null;
    },
    contains(other) {
      let cur = other;
      while (cur) {
        if (cur === el) return true;
        cur = cur.parentNode;
      }
      return false;
    },
    querySelector(sel) {
      const stack = [...kids];
      while (stack.length) {
        const n = stack.shift();
        if (n.matches(sel)) return n;
        stack.push(...n.children);
      }
      return null;
    },
    querySelectorAll(sel) {
      const out = [];
      const walk = (node) => {
        for (const ch of node.children) {
          if (ch.matches(sel)) out.push(ch);
          walk(ch);
        }
      };
      walk(el);
      return out;
    },
    addEventListener(t, fn) {
      if (!listeners.has(t)) listeners.set(t, new Set());
      listeners.get(t).add(fn);
    },
    removeEventListener(t, fn) { listeners.get(t)?.delete(fn); },
    getBoundingClientRect: () => ({ left: 0, top: 0, width: el.clientWidth, height: el.clientHeight }),
  };
  return el;
}

test('1. conv-aura SUBAGENT_SEL excludes side-question-tab-content and side-question-tab-conversation', () => {
  const convAuraSrc = fs.readFileSync(path.join(ROOT, 'conv-aura.js'), 'utf8');
  const clock = makeClock(1000);
  const doc = { hidden: false, hasFocus: () => true };
  const html = makeMiniEl('html', doc);
  const body = makeMiniEl('body', doc);
  html.appendChild(body);
  doc.documentElement = html;
  doc.body = body;
  doc.createElement = (tag) => makeMiniEl(tag, doc);
  doc.querySelector = (sel) => body.querySelector(sel);
  doc.querySelectorAll = (sel) => body.querySelectorAll(sel);
  doc.addEventListener = () => {};
  doc.removeEventListener = () => {};

  const sideContent = makeMiniEl('div', doc, { w: 400, h: 500 });
  sideContent.setAttribute('data-testid', 'side-question-tab-content');
  const sideConvA = makeMiniEl('div', doc, { w: 400, h: 500 });
  sideConvA.setAttribute('data-testid', 'conversation-view');
  const sideStopA = makeMiniEl('button', doc);
  sideStopA.setAttribute('data-testid', 'stop-button');
  sideConvA.appendChild(sideStopA);
  sideContent.appendChild(sideConvA);

  const sideConvWrap = makeMiniEl('div', doc, { w: 400, h: 500 });
  sideConvWrap.setAttribute('data-testid', 'side-question-tab-conversation');
  const sideConvB = makeMiniEl('div', doc, { w: 400, h: 500 });
  sideConvB.setAttribute('data-testid', 'conversation-view');
  const sideStopB = makeMiniEl('button', doc);
  sideStopB.setAttribute('data-testid', 'agent-loading');
  sideConvB.appendChild(sideStopB);
  sideConvWrap.appendChild(sideConvB);

  const mainSeat = makeMiniEl('div', doc, { w: 960, h: 640 });
  const mainConv = makeMiniEl('div', doc, { w: 960, h: 640 });
  mainConv.setAttribute('data-testid', 'conversation-view');
  mainSeat.appendChild(mainConv);

  body.appendChild(sideContent);
  body.appendChild(sideConvWrap);
  body.appendChild(mainSeat);

  const sb = {
    document: doc,
    devicePixelRatio: 1,
    performance: clock.performance,
    requestAnimationFrame: clock.requestAnimationFrame,
    cancelAnimationFrame: clock.cancelAnimationFrame,
    setTimeout: clock.setTimeout,
    clearTimeout: clock.clearTimeout,
    addEventListener() {},
    removeEventListener() {},
    WeakMap, WeakSet, Map, Set, Array, Object, Math, Number, String, Boolean, Date,
  };
  sb.window = sb;
  sb.globalThis = sb;
  vm.runInNewContext(convAuraSrc, sb);

  const api = sb.__agPrismConvAura;
  assert.equal(api.isConvRunning(false, doc), false, 'stop/loading indicators inside side-question tabs must NOT mark main conv as running');

  const ctl = api.createConvAuraController({
    isDestroyed: () => false,
    isHomeRippleEnabled: () => true,
    isMotionStandardOrUltra: () => true,
    isDarkTheme: () => true,
    getAmbientIntensity: () => 1,
    getSpectrumMode: () => 'default',
    rippleCore: {
      resolveHorizonDpr: rippleCore.resolveHorizonDpr,
      mountBrandHorizonGlow: (cv) => ({
        mode: 'webgl2',
        resize(w, h, dpr) { cv.width = Math.max(1, Math.round(w * dpr)); cv.height = Math.max(1, Math.round(h * dpr)); },
        invalidate() {}, clear() {}, draw() {}, drawStaticSnapshot() {}, dispose() {},
      }),
    },
    setAttrIfChanged: (el, k, v) => el.setAttribute(k, v),
    runGuardedMut: (fn) => fn(),
  });
  try {
    ctl.sync();
    assert.equal(ctl.getActiveView(), mainConv, 'conv-aura must ignore side-question conversation views and bind main conversation view');
    assert.equal(ctl.setActiveView(sideConvA), mainConv, 'setActiveView(side-question-tab-content child) must reject subagent/side-question view');
    assert.equal(ctl.setActiveView(sideConvB), mainConv, 'setActiveView(side-question-tab-conversation child) must reject subagent/side-question view');
  } finally {
    ctl.unmount();
  }
});

test('2. conv-aura delegates to rippleCore.resolveHorizonDpr (0.5x half-res ONLY in performance; crisp 0.75x-1.0x in balanced/quality) & keeps unfocused/hidden sleep', () => {
  const convAuraSrc = fs.readFileSync(path.join(ROOT, 'conv-aura.js'), 'utf8');
  const clock = makeClock(1000);
  let focused = true;
  const doc = { hidden: false, hasFocus: () => focused };
  const html = makeMiniEl('html', doc);
  const body = makeMiniEl('body', doc);
  html.appendChild(body);
  const seat = makeMiniEl('div', doc, { w: 1000, h: 600 });
  const conv = makeMiniEl('div', doc, { w: 1000, h: 600 });
  conv.setAttribute('data-testid', 'conversation-view');
  seat.appendChild(conv);
  body.appendChild(seat);
  doc.documentElement = html;
  doc.body = body;
  doc.createElement = (tag) => makeMiniEl(tag, doc);
  doc.querySelector = (sel) => body.querySelector(sel);
  doc.querySelectorAll = (sel) => body.querySelectorAll(sel);
  const docLs = new Map(), winLs = new Map();
  doc.addEventListener = (t, fn) => { if (!docLs.has(t)) docLs.set(t, new Set()); docLs.get(t).add(fn); };
  doc.removeEventListener = (t, fn) => docLs.get(t)?.delete(fn);

  const sb = {
    document: doc,
    devicePixelRatio: 2,
    performance: clock.performance,
    requestAnimationFrame: clock.requestAnimationFrame,
    cancelAnimationFrame: clock.cancelAnimationFrame,
    setTimeout: clock.setTimeout,
    clearTimeout: clock.clearTimeout,
    addEventListener(t, fn) { if (!winLs.has(t)) winLs.set(t, new Set()); winLs.get(t).add(fn); },
    removeEventListener(t, fn) { winLs.get(t)?.delete(fn); },
    WeakMap, WeakSet, Map, Set, Array, Object, Math, Number, String, Boolean, Date,
  };
  sb.window = sb;
  sb.globalThis = sb;
  vm.runInNewContext(convAuraSrc, sb);

  const resizeHistory = [];
  const dprCalls = [];
  let drawCalls = 0;
  const ctl = sb.__agPrismConvAura.createConvAuraController({
    isDestroyed: () => false,
    isHomeRippleEnabled: () => true,
    isMotionStandardOrUltra: () => true,
    isDarkTheme: () => true,
    getAmbientIntensity: () => 1,
    getSpectrumMode: () => 'default',
    rippleCore: {
      resolveHorizonDpr(raw, scale, docArg) {
        dprCalls.push({ raw, scale, hasDoc: docArg === doc });
        return rippleCore.resolveHorizonDpr(raw, scale, docArg);
      },
      mountBrandHorizonGlow: (cv) => ({
        mode: 'webgl2',
        resize(w, h, dpr) {
          cv.width = Math.max(1, Math.round(w * dpr));
          cv.height = Math.max(1, Math.round(h * dpr));
          resizeHistory.push({ w, h, dpr, pw: cv.width, ph: cv.height });
        },
        invalidate() {}, clear() {}, draw() { drawCalls += 1; }, drawStaticSnapshot() { drawCalls += 1; }, dispose() {},
      }),
    },
    setAttrIfChanged: (el, k, v) => el.setAttribute(k, v),
    runGuardedMut: (fn) => fn(),
  });

  try {
    html.setAttribute('data-ag-cs-perf-mode', 'balanced');
    ctl.sync();
    assert.ok(dprCalls.length >= 1, 'applySize must delegate DPR calculation to rippleCore.resolveHorizonDpr');
    assert.deepEqual(dprCalls[0], { raw: 2, scale: 0.75, hasDoc: true });
    assert.equal(resizeHistory.at(-1).dpr, 1.25, 'balanced @2x must use crisp resolveHorizonDpr (>= 0.75, 1.25 @2x) without 0.5x halftone blur');
    assert.equal(ctl.getInstance().canvas.style.imageRendering, 'auto', 'conv-glow canvas must use smooth bilinear upscaling');

    html.setAttribute('data-ag-cs-perf-mode', 'quality');
    ctl.getInstance().relayout();
    assert.equal(resizeHistory.at(-1).dpr, 2, 'quality @2x must use full resolveHorizonDpr (2.0 @2x) without 0.5x downsampling');

    html.setAttribute('data-ag-cs-perf-mode', 'performance');
    ctl.getInstance().relayout();
    assert.equal(resizeHistory.at(-1).w, 1000, 'performance @2x must preserve logical width w=1000 (0.5 DPR floor)');
    assert.equal(resizeHistory.at(-1).dpr, 0.5, 'performance @2x must keep 0.5x half-res DPR floor');
    assert.equal(resizeHistory.at(-1).pw, 500, 'performance @2x effective backing width must be 0.5x (500px, -75% pixels)');

    // @1x desktop (1000x600 -> 1000x192 CSS): quality renders full 1.0x (1000x192), balanced >= 0.75x (750x144), performance 0.5x (500x96)
    sb.devicePixelRatio = 1;
    html.setAttribute('data-ag-cs-perf-mode', 'quality');
    ctl.getInstance().relayout();
    assert.equal(resizeHistory.at(-1).dpr, 1, 'quality @1x must render full 1.0x DPR');
    assert.equal(resizeHistory.at(-1).pw, 1000, 'quality @1x must render crisp 1.0x backing width (1000px)');
    assert.equal(resizeHistory.at(-1).ph, 192, 'quality @1x must render crisp 1.0x backing height (192px)');

    html.setAttribute('data-ag-cs-perf-mode', 'balanced');
    ctl.getInstance().relayout();
    assert.equal(resizeHistory.at(-1).dpr, 0.75, 'balanced @1x must floor at crisp 0.75x DPR');
    assert.equal(resizeHistory.at(-1).pw, 750, 'balanced @1x must render 0.75x backing width (750px)');
    assert.equal(resizeHistory.at(-1).ph, 144, 'balanced @1x must render 0.75x backing height (144px)');

    html.setAttribute('data-ag-cs-perf-mode', 'performance');
    ctl.getInstance().relayout();
    assert.equal(resizeHistory.at(-1).dpr, 0.5, 'performance @1x must keep 0.5x half-res DPR');
    assert.equal(resizeHistory.at(-1).pw, 500, 'performance @1x must keep 0.5x backing width (500px)');
    assert.equal(resizeHistory.at(-1).ph, 96, 'performance @1x must keep 0.5x backing height (96px)');

    // Window blur -> strict 0fps sleep persists even if sync() runs while unfocused; document.hidden releases VRAM to 0x0
    focused = false;
    for (const fn of winLs.get('blur') || []) fn();
    assert.equal(ctl.getInstance().sleeping, true, 'window blur must immediately sleep conv-aura');
    const drawsAfterBlur = drawCalls;
    ctl.sync();
    assert.equal(ctl.getInstance().sleeping, true, 'sync() while unfocused must NOT wake blurred conv-aura');
    assert.equal(drawCalls, drawsAfterBlur, 'unfocused sync() must perform 0 draws');

    // Duplicate identical ag-prism-wp-vars-updated is 0-draw idempotent
    focused = true;
    for (const fn of winLs.get('focus') || []) fn();
    const drawsBeforeDupWp = drawCalls;
    for (const fn of winLs.get('ag-prism-wp-vars-updated') || []) fn({ type: 'ag-prism-wp-vars-updated' });
    assert.equal(drawCalls, drawsBeforeDupWp, 'duplicate unchanged ag-prism-wp-vars-updated must be 0-draw idempotent');

    // Hidden document immediately releases backing store to 0x0
    doc.hidden = true;
    for (const fn of docLs.get('visibilitychange') || []) fn();
    assert.equal(ctl.getInstance().canvas.width, 0, 'document.hidden must release conv-aura canvas width to 0');
    assert.equal(ctl.getInstance().canvas.height, 0, 'document.hidden must release conv-aura canvas height to 0');
    assert.equal(ctl.getInstance().sleeping, true, 'document.hidden must enter strict 0fps sleep');
  } finally {
    ctl.unmount();
  }
});

test('3. conv-aura enters strict 0fps no-backing sleep when canvas has no valid backing and recovers on resize', () => {
  const convAuraSrc = fs.readFileSync(path.join(ROOT, 'conv-aura.js'), 'utf8');
  const clock = makeClock(1000);
  let roCb = null;
  const doc = { hidden: false, hasFocus: () => true };
  const html = makeMiniEl('html', doc);
  const body = makeMiniEl('body', doc);
  html.appendChild(body);
  // Start collapsed at 0x0 with active stop-button (running phase)
  const seat = makeMiniEl('div', doc, { w: 0, h: 0 });
  const conv = makeMiniEl('div', doc, { w: 0, h: 0 });
  conv.setAttribute('data-testid', 'conversation-view');
  const stopBtn = makeMiniEl('button', doc);
  stopBtn.setAttribute('data-testid', 'stop-button');
  conv.appendChild(stopBtn);
  seat.appendChild(conv);
  body.appendChild(seat);
  doc.documentElement = html;
  doc.body = body;
  doc.createElement = (tag) => makeMiniEl(tag, doc);
  doc.querySelector = (sel) => body.querySelector(sel);
  doc.querySelectorAll = (sel) => body.querySelectorAll(sel);
  doc.addEventListener = () => {};
  doc.removeEventListener = () => {};

  const sb = {
    document: doc,
    devicePixelRatio: 1,
    performance: clock.performance,
    requestAnimationFrame: clock.requestAnimationFrame,
    cancelAnimationFrame: clock.cancelAnimationFrame,
    setTimeout: clock.setTimeout,
    clearTimeout: clock.clearTimeout,
    ResizeObserver: class { constructor(cb) { roCb = cb; } observe() {} disconnect() {} },
    addEventListener() {},
    removeEventListener() {},
    WeakMap, WeakSet, Map, Set, Array, Object, Math, Number, String, Boolean, Date,
  };
  sb.window = sb;
  sb.globalThis = sb;
  vm.runInNewContext(convAuraSrc, sb);

  let draws = 0;
  const ctl = sb.__agPrismConvAura.createConvAuraController({
    isDestroyed: () => false,
    isHomeRippleEnabled: () => true,
    isMotionStandardOrUltra: () => true,
    isDarkTheme: () => true,
    getMinFrameGapMs: () => 0,
    getAmbientIntensity: () => 1,
    getSpectrumMode: () => 'default',
    rippleCore: {
      resolveHorizonDpr: rippleCore.resolveHorizonDpr,
      mountBrandHorizonGlow: (cv) => ({
        mode: 'webgl2',
        resize(w, h, dpr) { cv.width = Math.max(1, Math.round(w * dpr)); cv.height = Math.max(1, Math.round(h * dpr)); },
        invalidate() {}, clear() {},
        draw() { draws += 1; },
        drawStaticSnapshot() { draws += 1; },
        dispose() {},
      }),
    },
    setAttrIfChanged: (el, k, v) => el.setAttribute(k, v),
    runGuardedMut: (fn) => fn(),
  });

  try {
    ctl.sync();
    const inst = ctl.getInstance();
    assert.equal(inst.sleeping, true, '0x0 container without backing must immediately enter 0fps sleep');
    assert.equal(inst.sleepReason, 'no-backing', 'sleepReason must be "no-backing"');
    assert.equal(inst.host.getAttribute('data-aura-sleep'), '1');
    assert.equal(clock.timers.size, 0, 'no-backing sleep must schedule 0 timers');
    assert.equal(clock.rafs.size, 0, 'no-backing sleep must schedule 0 rAFs');
    assert.equal(draws, 0, 'no-backing state must perform 0 draws');

    // Non-immediate wake(false) while still 0x0 must NOT spin rAF/timers
    inst.wake(false);
    assert.equal(inst.sleeping, true);
    assert.equal(inst.sleepReason, 'no-backing');
    assert.equal(clock.timers.size, 0);
    assert.equal(clock.rafs.size, 0);

    // Container expands via ResizeObserver -> wakes and draws cleanly
    seat.clientWidth = 900;
    seat.clientHeight = 600;
    conv.clientWidth = 900;
    conv.clientHeight = 600;
    roCb([{ contentRect: { width: 900, height: 600 } }]);
    assert.ok(draws >= 1, 'Expanding container from 0x0 must recover backing and paint');
    assert.equal(inst.sleeping, false, 'Active running aura must resume after backing recovers');
  } finally {
    ctl.unmount();
  }
});

test('4. ripple-core _H_LIGHT[6] (neon) returns cyan-blue / magenta neon stops rather than amber', () => {
  const neonCode = rippleCore.resolveHorizonSpectrumCode('neon');
  const amberCode = rippleCore.resolveHorizonSpectrumCode('amber');
  assert.equal(neonCode, 6);
  assert.equal(amberCode, 4);

  const huNeon = rippleCore.computeHorizonUniforms(false, 1, 0.7, 0, 1, neonCode, 0);
  const huAmber = rippleCore.computeHorizonUniforms(false, 1, 0.7, 0, 1, amberCode, 0);

  assert.equal(huNeon.modes[2], 1, 'Light neon mode must use 2-stop blend mode 1');
  assert.deepEqual(huNeon.lightA, [0.149, 0.478, 0.961], '_H_LIGHT[6] lightA must be crisp cyan-blue neon stop');
  assert.deepEqual(huNeon.lightB, [0.710, 0.243, 0.725], '_H_LIGHT[6] lightB must be magenta neon stop');
  assert.notDeepEqual(huNeon.lightA, huAmber.lightA, '_H_LIGHT[6] must not duplicate amber _L4');
  assert.notDeepEqual(huNeon.lightB, huAmber.lightB, '_H_LIGHT[6] must not duplicate amber _L5');
});

test('5. home-ripple-host honors darkAuraStyle="neon", darkAura scaling in dark mode, and unlocks targetFps during active home animations', () => {
  const hostSrc = fs.readFileSync(path.join(ROOT, 'home-ripple-host.js'), 'utf8');
  const clock = makeClock(1000);
  const doc = { hidden: false };
  const html = makeMiniEl('html', doc);
  const body = makeMiniEl('body', doc);
  html.appendChild(body);
  const home = makeMiniEl('div', doc, { w: 1200, h: 720 });
  home.className = 'agy-home';
  body.appendChild(home);
  doc.documentElement = html;
  doc.body = body;
  doc.createElement = (tag) => makeMiniEl(tag, doc, { cw: 300, ch: 150, w: 1200, h: 720 });
  doc.querySelector = (sel) => (sel === '.agy-home' ? home : body.querySelector(sel));
  doc.querySelectorAll = (sel) => body.querySelectorAll(sel);
  doc.addEventListener = () => {};
  doc.removeEventListener = () => {};

  const sb = {
    document: doc,
    devicePixelRatio: 1,
    performance: clock.performance,
    requestAnimationFrame: clock.requestAnimationFrame,
    cancelAnimationFrame: clock.cancelAnimationFrame,
    setTimeout: clock.setTimeout,
    clearTimeout: clock.clearTimeout,
    getComputedStyle: () => ({ getPropertyValue: () => '' }),
    ResizeObserver: class { observe() {} disconnect() {} },
    addEventListener() {},
    removeEventListener() {},
    Float32Array, Math, Number, String, Boolean, Array, Object, Map, Set,
  };
  sb.window = sb;
  sb.globalThis = sb;
  vm.runInNewContext(hostSrc, sb);

  let darkTheme = true;
  let minGapMs = 0;
  let fieldDraws = 0;
  let lastPal = null;
  let lastGlowOpts = null;

  const mockCore = {
    RIPPLE: { cellWidth: 16, cellHeight: 24 },
    parseCssColorToRgb: () => null,
    createWaveField: () => ({ active: () => false, disturb() {}, skimmer() {}, advance() {} }),
    createGlyphField: () => ({
      mode: 'webgl2',
      busy: () => false,
      needsDraw: () => false,
      setCalmZones() {},
      invalidate() {},
      draw(_now, pal) { fieldDraws += 1; lastPal = pal; },
      dispose() {},
    }),
    mountBrandHorizonGlow: (cv) => ({
      mode: 'webgl2',
      resize(w, h, dpr) { cv.width = Math.max(1, Math.round(w * dpr)); cv.height = Math.max(1, Math.round(h * dpr)); },
      invalidate() {}, clear() {},
      draw(_now, opts) { lastGlowOpts = opts; },
      dispose() {},
    }),
  };

  const ctl = sb.__agPrismHomeRippleHost.createHomeRippleController({
    rippleCore: mockCore,
    isDestroyed: () => false,
    isAllowed: () => true,
    isDarkTheme: () => darkTheme,
    motionReduced: () => false,
    getMinFrameGapMs: () => minGapMs,
    getAmbientIntensity: () => 1,
    getAccentTone: () => 'follow',
    setAttrIfChanged: (el, k, v) => el.setAttribute(k, v),
    onPointerPressMascot() {},
  });

  try {
    // 5a) specMode(dark): follow + obsidian + darkAuraStyle="neon" -> "neon", but warm/claude stay "warm"
    html.setAttribute('data-ag-cs-accent', 'follow');
    html.setAttribute('data-ag-cs-palette', 'obsidian');
    html.setAttribute('data-ag-cs-dark-aura-style', 'neon');
    html.setAttribute('data-ag-cs-dark-aura', 'balanced');

    ctl.sync();
    clock.flushRafs(16);
    assert.equal(lastGlowOpts.spectrum, 'neon', 'dark follow+obsidian with dark-aura-style="neon" must resolve spectrum="neon"');
    assert.equal(lastPal.spectrum, 'neon');
    assert.equal(lastGlowOpts.strength, 1);
    assert.equal(lastPal.prismStrength, 1);

    // 5b) Idle intro keeps 33ms power-saving cap, while active home tide swell follows rawGap (native 0ms -> 120Hz)
    minGapMs = 0;
    fieldDraws = 0;
    clock.flushRafs(8.33); // idle intro frame <33ms should throttle
    assert.equal(fieldDraws, 0, 'Idle home intro without active wave/tide/cursor must keep 33ms power-saving throttle');

    const m = ctl.getMount();
    ctl.triggerTideSwell();
    clock.flushRafs(33); // prime active tide frame
    fieldDraws = 0;
    for (let i = 0; i < 4; i++) clock.flushRafs(8.33); // 120Hz during active tide window
    assert.equal(fieldDraws, 4, 'Active home tide/wave must follow native targetFps without 33ms 30fps cap');
    clock.advance(500, 16); // settle 480ms tide window so strength returns to 1.0 before 5c

    // 5c) darkAura modulation in dark mode: subtle (0.72), balanced (1.0), vivid (1.24)
    html.setAttribute('data-ag-cs-dark-aura', 'subtle');
    ctl.refreshTheme();
    clock.flushRafs(16);
    assert.equal(lastGlowOpts.strength, 0.72);
    assert.ok(Math.abs(lastPal.prismStrength - 0.72) < 1e-4);

    html.setAttribute('data-ag-cs-dark-aura', 'vivid');
    ctl.refreshTheme();
    clock.flushRafs(16);
    assert.equal(lastGlowOpts.strength, 1.24);
    assert.ok(Math.abs(lastPal.prismStrength - 1.24) < 1e-4);
    assert.ok(lastGlowOpts.prism > 0, 'vivid dark aura should also boost horizon prism');

    // warm/claude palette must not be overridden by dark-aura-style="neon"
    html.setAttribute('data-ag-cs-palette', 'warm');
    ctl.refreshTheme();
    clock.flushRafs(16);
    assert.equal(lastGlowOpts.spectrum, 'warm');

    html.setAttribute('data-ag-cs-palette', 'claude');
    ctl.refreshTheme();
    clock.flushRafs(16);
    assert.equal(lastGlowOpts.spectrum, 'warm');

    // Light mode must NOT be affected by dark-aura or dark-aura-style="neon"
    darkTheme = false;
    html.setAttribute('data-ag-cs-palette', 'obsidian');
    html.setAttribute('data-ag-cs-dark-aura', 'subtle');
    ctl.refreshTheme();
    clock.flushRafs(16);
    assert.equal(lastGlowOpts.spectrum, 'default', 'light mode must ignore dark-aura-style="neon"');
    assert.equal(lastGlowOpts.strength, 1, 'light mode strength must not be modulated by dark-aura');
    assert.equal(lastPal.prismStrength, 1, 'light mode prismStrength must not be modulated by dark-aura');

    // 5d) Cursor aura fade tail (650ms..1200ms) stays smooth at targetFps, then sleeps at 0fps after 1200ms
    darkTheme = true;
    clock.now = 5000; // past INTRO_MS
    m.onMove({ clientX: 400, clientY: 300 });
    clock.flushRafs(16); // prime draw at t=5016
    clock.now = 5800; // 800ms after pointer move (inside 750..1200ms smoothstep fade)
    minGapMs = 0;
    fieldDraws = 0;
    for (let i = 0; i < 4; i++) clock.flushRafs(8.33); // 120Hz during fade
    assert.equal(fieldDraws, 4, 'Cursor aura fade tail (650-1200ms) must follow targetFps without dropping to 30fps');

    // Past IDLE_MS -> strict 0fps sleep
    clock.advance(600, 16);
    assert.equal(m.sleeping, true, 'Settled home ripple must enter 0fps idle sleep');
    assert.equal(clock.rafs.size, 0);
    assert.equal(clock.timers.size, 0);
  } finally {
    ctl.unmount();
  }
});

test('6. conv-aura settles cleanly to 0fps after complete, unfocused/hidden long-task-complete, and idle convView session-switch', () => {
  const convAuraSrc = fs.readFileSync(path.join(ROOT, 'conv-aura.js'), 'utf8');
  const clock = makeClock(1000);
  let focused = true;
  let running = false;
  const doc = { hidden: false, hasFocus: () => focused };
  const html = makeMiniEl('html', doc);
  const body = makeMiniEl('body', doc);
  html.appendChild(body);
  const seat = makeMiniEl('div', doc, { w: 1000, h: 600 });
  const conv1 = makeMiniEl('div', doc, { w: 1000, h: 600 });
  conv1.setAttribute('data-testid', 'conversation-view');
  const runMark = makeMiniEl('div', doc, { w: 10, h: 10 });
  runMark.setAttribute('data-testid', 'agent-loading');
  const conv2 = makeMiniEl('div', doc, { w: 1000, h: 600 });
  conv2.setAttribute('data-testid', 'conversation-view');
  seat.appendChild(conv1);
  body.appendChild(seat);
  doc.documentElement = html;
  doc.body = body;
  doc.createElement = (tag) => makeMiniEl(tag, doc);
  doc.querySelector = (sel) => body.querySelector(sel);
  doc.querySelectorAll = (sel) => body.querySelectorAll(sel);
  const docLs = new Map(), winLs = new Map();
  doc.addEventListener = (t, fn) => { if (!docLs.has(t)) docLs.set(t, new Set()); docLs.get(t).add(fn); };
  doc.removeEventListener = (t, fn) => docLs.get(t)?.delete(fn);

  const sb = {
    document: doc,
    devicePixelRatio: 1,
    performance: clock.performance,
    requestAnimationFrame: clock.requestAnimationFrame,
    cancelAnimationFrame: clock.cancelAnimationFrame,
    setTimeout: clock.setTimeout,
    clearTimeout: clock.clearTimeout,
    addEventListener(t, fn) { if (!winLs.has(t)) winLs.set(t, new Set()); winLs.get(t).add(fn); },
    removeEventListener(t, fn) { winLs.get(t)?.delete(fn); },
    WeakMap, WeakSet, Map, Set, Array, Object, Math, Number, String, Boolean, Date,
  };
  sb.window = sb;
  sb.globalThis = sb;
  vm.runInNewContext(convAuraSrc, sb);

  const ctl = sb.__agPrismConvAura.createConvAuraController({
    isDestroyed: () => false,
    isHomeRippleEnabled: () => true,
    isMotionStandardOrUltra: () => true,
    isDarkTheme: () => true,
    getAmbientIntensity: () => 1,
    getSpectrumMode: () => 'default',
    rippleCore: {
      resolveHorizonDpr: rippleCore.resolveHorizonDpr,
      mountBrandHorizonGlow: (cv) => ({
        mode: '2d',
        resize(w, h, dpr) { cv.width = Math.max(1, Math.round(w * dpr)); cv.height = Math.max(1, Math.round(h * dpr)); },
        invalidate() {}, clear() {}, draw() {}, drawStaticSnapshot() {}, dispose() {},
      }),
    },
    setAttrIfChanged: (el, k, v) => el.setAttribute(k, v),
    runGuardedMut: (fn) => fn(),
  });

  try {
    ctl.sync();
    const inst = ctl.getInstance();
    clock.advance(1400, 16);
    assert.equal(inst.sleeping, true, 'Initial idle must settle to sleep');

    // A) Short run -> complete -> settles directly to idle sleep without 1200ms extra idle tail
    conv1.appendChild(runMark);
    ctl.sync();
    clock.advance(1000, 16);
    runMark.remove();
    ctl.sync();
    assert.equal(inst.phase, 'complete');
    clock.advance(1600, 16);
    assert.equal(inst.phase, 'idle');
    assert.equal(inst.sleeping, true);
    assert.equal(inst.sleepReason, 'settled');
    assert.equal(clock.timers.size, 0);

    // B) Long run -> long-task-complete -> window hidden past LONG_C_MS -> settles cleanly to idle sleep
    conv1.appendChild(runMark);
    ctl.sync();
    clock.advance(16000, 160);
    runMark.remove();
    ctl.sync();
    assert.equal(inst.phase, 'long-task-complete');
    doc.hidden = true;
    clock.advance(1500, 32);
    ctl.sync();
    assert.equal(inst.phase, 'idle', 'Hidden/paused long-task-complete past LONG_C_MS must advance to idle');
    assert.equal(inst.sleeping, true);
    assert.equal(clock.timers.size, 0);

    // C) Session switch while idle -> re-mounted convView2 starts already settled (0fps, no 1200ms burst)
    doc.hidden = false;
    conv1.remove();
    seat.appendChild(conv2);
    ctl.sync();
    assert.equal(inst.phase, 'idle');
    assert.equal(inst.sleeping, true);
    assert.equal(inst.sleepReason, 'settled');
    assert.equal(clock.timers.size, 0);
    assert.equal(clock.rafs.size, 0);
  } finally {
    ctl.unmount();
  }
});

test('7. Issue #263: conv-aura restores 0a0b353 idlePrism (DA_S=0.76, DA_B=0.86), defaults unset darkAura to subtle, and stages Worker upgrade with zero black-flash', () => {
  const convAuraSrc = fs.readFileSync(path.join(ROOT, 'conv-aura.js'), 'utf8');
  const clock = makeClock(1000);
  const doc = { hidden: false, hasFocus: () => true };
  const html = makeMiniEl('html', doc);
  const body = makeMiniEl('body', doc);
  html.appendChild(body);
  const seat = makeMiniEl('div', doc, { w: 960, h: 600 });
  const conv = makeMiniEl('div', doc, { w: 960, h: 600 });
  conv.setAttribute('data-testid', 'conversation-view');
  seat.appendChild(conv);
  body.appendChild(seat);
  doc.documentElement = html;
  doc.body = body;
  doc.createElement = (tag) => makeMiniEl(tag, doc);
  doc.querySelector = (sel) => body.querySelector(sel);
  doc.querySelectorAll = (sel) => body.querySelectorAll(sel);
  doc.addEventListener = () => {};
  doc.removeEventListener = () => {};

  let savedUpgrade = null;
  let savedFirstFrame = null;
  let savedWorkerFallback = null;
  let mountSeq = 0;
  let oldDisposed = 0;
  let workerDisposed = 0;
  let workerDrawn = 0;
  let lastDrawOpt = null;

  const mockWorkerMgr = {
    getPerfMinGapMs: () => 0,
    mountManagedGlow(cfg) {
      mountSeq += 1;
      const cv = cfg.getCanvas();
      if (mountSeq === 1) {
        savedUpgrade = cfg.onUpgradeReady;
        return {
          mode: 'webgl2',
          resize(w, h, dpr) { cv.width = Math.max(1, Math.round(w * dpr)); cv.height = Math.max(1, Math.round(h * dpr)); },
          invalidate() {}, clear() {},
          draw(_now, _dk, _str, extra) { lastDrawOpt = { ...extra }; },
          drawStaticSnapshot(_now, _dk, _str, extra) { lastDrawOpt = { ...extra }; },
          dispose() { oldDisposed += 1; },
        };
      }
      savedFirstFrame = cfg.onFirstFrame;
      savedWorkerFallback = cfg.onFallbackDone;
      let bw = 0, bh = 0;
      return {
        mode: 'worker-webgl2',
        getStats: () => ({ ready: false }),
        getBufferSize: () => ({ width: bw, height: bh }),
        resize(w, h, dpr) { bw = Math.max(1, Math.round(w * dpr)); bh = Math.max(1, Math.round(h * dpr)); },
        setPaused() {},
        invalidate() {}, clear() {},
        draw() { workerDrawn += 1; },
        drawStaticSnapshot() { workerDrawn += 1; },
        dispose() { workerDisposed += 1; },
      };
    },
  };

  const sb = {
    document: doc,
    devicePixelRatio: 1,
    performance: clock.performance,
    requestAnimationFrame: clock.requestAnimationFrame,
    cancelAnimationFrame: clock.cancelAnimationFrame,
    setTimeout: clock.setTimeout,
    clearTimeout: clock.clearTimeout,
    addEventListener() {},
    removeEventListener() {},
    __agPrismRippleWorker: mockWorkerMgr,
    WeakMap, WeakSet, Map, Set, Array, Object, Math, Number, String, Boolean, Date,
  };
  sb.window = sb;
  sb.globalThis = sb;
  vm.runInNewContext(convAuraSrc, sb);

  const { computeConvAuraOptics, createConvAuraController } = sb.__agPrismConvAura;
  const subtleIdle = computeConvAuraOptics('idle', 0, 1000, true, false, {}, 'subtle');
  const balancedIdle = computeConvAuraOptics('idle', 0, 1000, true, false, {}, 'balanced');
  assert.equal(subtleIdle.prism, 0.76, `DA_S[3] idlePrism (${subtleIdle.prism}) must restore 0a0b353 value 0.76`);
  assert.equal(balancedIdle.prism, 0.86, `DA_B[3] idlePrism (${balancedIdle.prism}) must restore 0a0b353 value 0.86`);
  assert.ok(subtleIdle.strength < balancedIdle.strength, 'DA_S idle strength must stay subtler than DA_B');

  const ctl = createConvAuraController({
    isDestroyed: () => false,
    isHomeRippleEnabled: () => true,
    isMotionStandardOrUltra: () => true,
    isDarkTheme: () => true,
    getAmbientIntensity: () => 1,
    getSpectrumMode: () => 'default',
    rippleCore: { resolveHorizonDpr: rippleCore.resolveHorizonDpr, mountBrandHorizonGlow: () => ({ mode: 'none' }) },
    setAttrIfChanged: (el, k, v) => el.setAttribute(k, v),
    runGuardedMut: (fn) => fn(),
  });

  try {
    // Unset data-ag-cs-dark-aura defaults to 'subtle' (DA_S[3] = 0.76)
    ctl.sync();
    assert.equal(lastDrawOpt?.prism, 0.76, 'Unset data-ag-cs-dark-aura must default to subtle idlePrism (0.76)');
    const inst = ctl.getInstance();
    const oldCv = inst.canvas;
    assert.equal(inst.glow.mode, 'webgl2');
    assert.equal(typeof savedUpgrade, 'function');

    // Trigger Worker upgrade: old canvas MUST remain connected, visible, and undisposed until first-frame arrives!
    savedUpgrade();
    assert.equal(oldDisposed, 0, 'Old WebGL2 glow must NOT be disposed before Worker first-frame');
    assert.equal(inst.canvas, oldCv, 'Active canvas must remain old canvas while Worker boots');
    assert.equal(oldCv.isConnected, true, 'Old canvas must stay mounted in DOM while Worker boots (zero black flash)');
    assert.equal(inst.host.children.length, 2, 'Staging canvas must mount alongside old canvas');
    const stageCv = inst.host.children[1];
    assert.equal(stageCv.style.opacity, '0', 'Staging canvas must stay hidden (opacity:0) until first-frame completes');
    assert.equal(workerDrawn, 1, 'Staging Worker must receive initial snapshot draw immediately');

    // Worker completes first frame -> seamless swap!
    savedFirstFrame();
    assert.equal(inst.glow.mode, 'worker-webgl2', 'Active glow must switch to worker-webgl2 after first-frame');
    assert.equal(inst.canvas, stageCv, 'Active canvas must switch to staged canvas after first-frame');
    assert.equal(stageCv.style.opacity, '', 'Promoted Worker canvas must be revealed cleanly');
    assert.equal(oldDisposed, 1, 'Old WebGL2 glow must be disposed only after seamless swap');
    assert.equal(oldCv.isConnected, false, 'Old canvas must be removed after seamless swap');
    assert.equal(inst.host.children.length, 1, 'Host must contain exactly 1 active canvas after swap');
    assert.equal(workerDisposed, 0);
    assert.equal(typeof savedWorkerFallback, 'function');
  } finally {
    ctl.unmount();
  }
});
