// Theme Toggle Controller: inner .dark sync, Windows TitleBarOverlay IPC sync & titlebar icon CSS regression tests
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { createSettingsMiniDom, assertCssHygiene } from './helpers/mini-dom.mjs';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(import.meta.dirname, '..');
const { createThemeToggleController } = require(path.join(ROOT, 'src', 'runtime', 'theme-toggle.js'));
const titleBarOverlayMod = require(path.join(ROOT, 'src', 'runtime', 'titlebar-overlay.js'));

function makeControllerHarness({
  initialOverride = 'auto',
  initialClass = 'theme-dark',
  isD = () => false,
  computedVars = {},
  electronNative = null,
  titlebarRect = { height: 30 },
  canvasPixel = null,
} = {}) {
  const { doc } = createSettingsMiniDom();
  const inner = doc.createElement('div');
  inner.className = 'h-full w-full dark';
  let innerToggleCalls = 0;
  const origAdd = inner.classList.add.bind(inner.classList);
  const origRemove = inner.classList.remove.bind(inner.classList);
  const origContains = inner.classList.contains.bind(inner.classList);
  inner.classList = {
    add(...cs) { if (cs.includes('dark')) innerToggleCalls += 1; for (const c of cs) origAdd(c); },
    remove(...cs) { if (cs.includes('dark')) innerToggleCalls += 1; for (const c of cs) origRemove(c); },
    contains(c) { return origContains(c); },
    toggle(c, force) {
      if (c === 'dark') innerToggleCalls += 1;
      const on = force === undefined ? !origContains(c) : Boolean(force);
      if (on) origAdd(c);
      else origRemove(c);
      return on;
    },
  };
  doc.body.className = initialClass;
  if (initialClass.includes('dark')) doc.body.appendChild(inner);

  const origCreate = doc.createElement.bind(doc);
  doc.createElement = (tag) => {
    const el = origCreate(tag);
    if (typeof el.append !== 'function') el.append = (...ns) => { for (const n of ns) if (n) el.appendChild(n); };
    if (String(tag).toLowerCase() === 'canvas' && canvasPixel) {
      el.getContext = () => ({
        fillStyle: '',
        clearRect() {},
        fillRect() {},
        getImageData() {
          return { data: canvasPixel(this.fillStyle) };
        },
      });
    }
    return el;
  };
  doc.createElementNS = (_ns, tag) => doc.createElement(tag);

  let curVars = { ...computedVars };
  const cfg = { themeOverride: initialOverride, language: 'zh-CN', performanceMode: 'balanced' };
  const W = {
    innerWidth: 1280,
    innerHeight: 800,
    electronNative,
    navigator: titlebarRect ? { windowControlsOverlay: { getTitlebarAreaRect: () => titlebarRect } } : {},
    getComputedStyle: () => ({
      getPropertyValue: (k) => curVars[k] || '',
    }),
    dispatchEvent() {},
  };

  const ctl = createThemeToggleController({
    W,
    D: doc,
    gC: () => cfg,
    sO: (v) => { cfg.themeOverride = v; },
    gL: () => cfg.language,
    isD,
    mR: () => true,
    aR: () => {},
    eO: () => {},
    oT: () => {},
    gM: (fn) => fn(),
    sA: (el, k, v) => {
      if (el.getAttribute(k) !== String(v)) el.setAttribute(k, String(v));
    },
  });

  return {
    doc,
    W,
    cfg,
    ctl,
    inner,
    getInnerToggleCalls: () => innerToggleCalls,
    setComputedVars: (next) => { curVars = { ...next }; },
  };
}

test('1. dom() synchronizes inner div.h-full.w-full.dark across light/dark/auto without redundant mutations and restores on dispose', () => {
  const { doc, ctl, inner, getInnerToggleCalls } = makeControllerHarness();

  // Auto before any override is a no-op
  ctl.dom('auto', doc.documentElement);
  assert.equal(inner.classList.contains('dark'), true);
  assert.equal(getInnerToggleCalls(), 0);

  // Switch to light: removes .dark once
  ctl.dom('light', doc.documentElement);
  assert.equal(inner.classList.contains('dark'), false, 'light mode must remove .dark from inner host root');
  assert.equal(getInnerToggleCalls(), 1);

  // Repeated light call must NOT mutate classList again
  ctl.dom('light', doc.documentElement);
  assert.equal(getInnerToggleCalls(), 1, 'repeated light dom() must skip redundant mutation');

  // Switch to dark: restores .dark once
  ctl.dom('dark', doc.documentElement);
  assert.equal(inner.classList.contains('dark'), true, 'dark mode must re-add .dark to inner host root');
  assert.equal(getInnerToggleCalls(), 2);

  // Repeated dark call must NOT mutate classList again
  ctl.dom('dark', doc.documentElement);
  assert.equal(getInnerToggleCalls(), 2, 'repeated dark dom() must skip redundant mutation');

  // Switch back to light, then auto: restores initial .dark=true
  ctl.dom('light', doc.documentElement);
  assert.equal(inner.classList.contains('dark'), false);
  ctl.dom('auto', doc.documentElement);
  assert.equal(inner.classList.contains('dark'), true, 'auto mode must restore initial inner .dark state');

  // Switch to light then dispose(): stop(true) must restore initial .dark state cleanly
  ctl.dom('light', doc.documentElement);
  assert.equal(inner.classList.contains('dark'), false);
  ctl.dispose();
  assert.equal(inner.classList.contains('dark'), true, 'dispose() must restore inner .dark state');
});

test('2. titlebar-overlay SSOT normalizes hex/rgb/fallback colors, respects customWindowControls & teardown', () => {
  const overlayCalls = [];
  const { doc, W, setComputedVars } = makeControllerHarness({
    initialClass: 'theme-light',
    computedVars: { '--sidebar': '#e8eef6', '--secondary-foreground': 'rgb(51, 65, 85)' },
    electronNative: {
      customWindowControls: false,
      setTitleBarOverlay(opts) { overlayCalls.push(opts); },
    },
  });

  // 1) Light theme with hex + rgb in host mode (CSSOM readable)
  titleBarOverlayMod.syncTitleBarOverlay({ win: W, doc, isDark: false, palette: 'host' });
  assert.deepEqual(overlayCalls.at(-1), { color: '#e8eef6', symbolColor: '#334155' });

  // 2) rgba solid + transparent alpha fallback
  setComputedVars({ '--sidebar': 'rgba(16, 16, 15, 1)', '--secondary-foreground': 'rgba(0, 0, 0, 0)' });
  titleBarOverlayMod.syncTitleBarOverlay({ win: W, doc, isDark: true, palette: 'host' });
  assert.deepEqual(overlayCalls.at(-1), { color: '#10100f', symbolColor: '#fafafa' });

  // 3) Empty / transparent values use exact light & dark fallbacks
  setComputedVars({ '--sidebar': 'transparent', '--secondary-foreground': '' });
  titleBarOverlayMod.syncTitleBarOverlay({ win: W, doc, isDark: false, palette: 'obsidian', lightPreset: 'crystal' });
  assert.deepEqual(overlayCalls.at(-1), { color: '#e8eef6', symbolColor: '#334155' });
  titleBarOverlayMod.syncTitleBarOverlay({ win: W, doc, isDark: true, palette: 'obsidian' });
  assert.deepEqual(overlayCalls.at(-1), { color: '#09090b', symbolColor: '#c4c4ce' });

  // 4) customWindowControls === true must skip setTitleBarOverlay completely
  const skippedCalls = [];
  const customHarness = makeControllerHarness({
    computedVars: { '--sidebar': '#09090B', '--secondary-foreground': '#C4C4CE' },
    electronNative: {
      customWindowControls: true,
      setTitleBarOverlay(opts) { skippedCalls.push(opts); },
    },
  });
  titleBarOverlayMod.syncTitleBarOverlay({ win: customHarness.W, doc: customHarness.doc, isDark: true, palette: 'obsidian' });
  assert.equal(skippedCalls.length, 0, 'customWindowControls === true must skip setTitleBarOverlay');

  // 5) dispose() restores host native overlay colors
  setComputedVars({ '--sidebar': '#E8EEF6', '--secondary-foreground': '#18181B' });
  titleBarOverlayMod.dispose(doc, W);
  assert.deepEqual(overlayCalls.at(-1), { color: '#e8eef6', symbolColor: '#18181b' });
});

test('3. style.css removes blue dot pseudo-element and aligns #ag-prism-theme-toggle, while dock-shell hosts ag-prism-dock-trigger CSS', () => {
  const styleCss = fs.readFileSync(path.join(ROOT, 'style.css'), 'utf8');
  const shellSrc = fs.readFileSync(path.join(ROOT, 'vendor', 'prism-dock', 'dock-shell.js'), 'utf8');
  const uiRuntimeSrc = fs.readFileSync(path.join(ROOT, 'ui-runtime.js'), 'utf8');

  assertCssHygiene(styleCss, 'style.css');
  assert.equal(styleCss.includes('[data-override]:not([data-override="auto"])::after'), false, 'style.css must remove the misleading blue dot pseudo-element');
  assert.equal(styleCss.includes('ag-prism-dock-trigger'), false, 'style.css must offload dock-trigger rules to Ch20 dock-shell.js');
  assert.match(styleCss, /\[data-testid="pane-titlebar-toolbar"\]\{[^}]*gap:4px!important\}/, 'style.css must enforce 4px gap on pane-titlebar-toolbar');
  assert.match(
    styleCss,
    /#ag-prism-theme-toggle\{[^\n]*width:28px;height:28px;[^\n]*border-radius:6px!important;[^\n]*color:var\(--secondary-foreground,var\(--muted-foreground\)\)/,
    'style.css must style #ag-prism-theme-toggle with 28x28, 6px radius and secondary-foreground color'
  );
  assert.match(
    styleCss,
    /#ag-prism-theme-toggle\{[^\n]*& svg\{[^}]*width:18px;height:18px;[^}]*stroke-width:1\.8/,
    'style.css must style #ag-prism-theme-toggle svg with 18x18 and 1.8 stroke-width'
  );
  assert.match(
    shellSrc,
    /ag-prism-dock-trigger-css[\s\S]*\.ag-prism-dock-trigger\[data-testid="ag-prism-dock-trigger"\][\s\S]*width:28px;height:28px;[\s\S]*border-radius:6px!important;[\s\S]*width:18px;height:18px;[\s\S]*stroke-width:1\.8/,
    'dock-shell.js must inject unified 28x28, 6px radius, 18x18 SVG styles for ag-prism-dock-trigger'
  );
  assert.ok(uiRuntimeSrc.includes('syncTitleBarOv(false)'), 'ui-runtime.js must invoke syncTitleBarOv(false) via unified titlebar-overlay SSOT');
  assert.ok(uiRuntimeSrc.includes("'ag-prism-wp-vars-updated'"), 'ui-runtime.js must bind ag-prism-wp-vars-updated listener');
  const cdp = require(path.join(ROOT, 'cdp.js'));
  const { CHANNEL_STATIC_SPECS } = require(path.join(ROOT, 'src', 'channels', 'registry.cjs'));
  const dockSpec = CHANNEL_STATIC_SPECS.find((s) => s.id === 'prismDock');
  assert.equal(cdp.RUNTIME_PARTS.includes('src/runtime/theme-toggle.js'), false, 'Ch1 RUNTIME_PARTS must offload theme-toggle.js to Ch20');
  assert.ok(dockSpec?.files?.includes('src/runtime/theme-toggle.js'), 'Ch20 prismDock must own src/runtime/theme-toggle.js');
});

test('4. Wave F: 24x24 optically aligned SVG paths & wallpaper-aware TitleBarOverlay with hole/off/destroy fallback', () => {
  const overlayCalls = [];
  let destroyed = false;
  const { doc, W, ctl, setComputedVars } = makeControllerHarness({
    initialClass: 'theme-dark',
    isD: () => destroyed,
    computedVars: {
      '--sidebar': '#0B0D14',
      '--secondary-foreground': '#C4C8D4',
      '--ag-wp-titlebar-overlay-bg': '#1F2A38',
      '--ag-wp-titlebar-overlay-fg': '#F8FAFC',
    },
    electronNative: {
      customWindowControls: false,
      setTitleBarOverlay(opts) { overlayCalls.push(opts); },
    },
  });

  // 1) Mount SVG uses 24x24 viewBox and optically centered moon/sun paths
  const toolbar = doc.createElement('div');
  toolbar.setAttribute('data-testid', 'pane-titlebar-toolbar');
  doc.body.appendChild(toolbar);
  ctl.mount();
  const btn = toolbar.querySelector('#ag-prism-theme-toggle');
  assert.ok(btn, '#ag-prism-theme-toggle must mount into pane-titlebar-toolbar');
  const svg = btn.querySelector('svg');
  assert.equal(svg?.getAttribute('viewBox'), '0 0 24 24', 'theme toggle SVG must use 0 0 24 24 viewBox');
  const moon = svg?.children?.find((n) => n.getAttribute('class') === 'ag-th-moon');
  const sun = svg?.children?.find((n) => n.getAttribute('class') === 'ag-th-sun');
  assert.ok(moon && sun, 'theme toggle SVG must render both moon and sun paths');
  assert.ok(moon.getAttribute('d')?.includes('20.2 12') && moon.getAttribute('d')?.includes('4.2'), 'moon path must be calibrated to 24x24 optical center');
  assert.ok(sun.getAttribute('d')?.includes('M16 12a4 4') && sun.getAttribute('d')?.includes('V20'), 'sun path must be calibrated to 24x24 optical center');

  // 2) Wallpaper on (no hole) prefers --ag-wp-titlebar-overlay-bg/fg via unified titlebar-overlay
  const h = doc.documentElement;
  h.setAttribute('data-ag-prism-wallpaper', 'on');
  titleBarOverlayMod.syncTitleBarOverlay({ win: W, doc, isDark: true, palette: 'host' });
  assert.deepEqual(overlayCalls.at(-1), { color: '#1f2a38', symbolColor: '#f8fafc' });

  // 3) Missing --ag-wp-titlebar-overlay-fg falls back to dark symbol color while wallpaper stage is active
  setComputedVars({
    '--sidebar': '#0B0D14',
    '--secondary-foreground': '#C4C8D4',
    '--ag-wp-titlebar-overlay-bg': '#223344',
    '--ag-wp-titlebar-overlay-fg': '',
  });
  titleBarOverlayMod.syncTitleBarOverlay({ win: W, doc, isDark: false, palette: 'host' });
  assert.deepEqual(overlayCalls.at(-1), { color: '#223344', symbolColor: '#fafafa' });
  titleBarOverlayMod.syncTitleBarOverlay({ win: W, doc, isDark: true, palette: 'host' });
  assert.deepEqual(overlayCalls.at(-1), { color: '#223344', symbolColor: '#fafafa' });

  // 4) Hole state immediately reverts to native --sidebar / --secondary-foreground
  h.setAttribute('data-ag-prism-wallpaper-hole', '1');
  titleBarOverlayMod.syncTitleBarOverlay({ win: W, doc, isDark: true, palette: 'host' });
  assert.deepEqual(overlayCalls.at(-1), { color: '#0b0d14', symbolColor: '#c4c8d4' });

  // 5) Clearing hole restores wallpaper overlay, turning wallpaper off reverts cleanly
  h.removeAttribute('data-ag-prism-wallpaper-hole');
  titleBarOverlayMod.syncTitleBarOverlay({ win: W, doc, isDark: true, palette: 'host' });
  assert.deepEqual(overlayCalls.at(-1), { color: '#223344', symbolColor: '#fafafa' });
  h.removeAttribute('data-ag-prism-wallpaper');
  titleBarOverlayMod.syncTitleBarOverlay({ win: W, doc, isDark: true, palette: 'host' });
  assert.deepEqual(overlayCalls.at(-1), { color: '#0b0d14', symbolColor: '#c4c8d4' });

  // 6) Teardown ignores lingering wallpaper attrs and restores native host overlay
  h.setAttribute('data-ag-prism-wallpaper', 'on');
  titleBarOverlayMod.syncTitleBarOverlay({ win: W, doc, isDark: true, palette: 'host' });
  assert.deepEqual(overlayCalls.at(-1), { color: '#223344', symbolColor: '#fafafa' });
  destroyed = true;
  ctl.dispose();
  titleBarOverlayMod.dispose(doc, W);
  assert.deepEqual(overlayCalls.at(-1), { color: '#0b0d14', symbolColor: '#c4c8d4' });
});

test('5. Wave O: ui-runtime locks dark stage on wallpaper without mutating themeOverride, and sun click pauses wallpaper + 4s undo toast (0 innerHTML)', async () => {
  const vm = require('node:vm');
  const cdp = require(path.join(ROOT, 'cdp.js'));

  // Part A: ui-runtime.js locks data-ag-cs-theme="dark" on data-ag-prism-wallpaper="on" / data-ag-wp-live="1" without mutating cfg.themeOverride
  const { doc: rtDoc } = createSettingsMiniDom();
  rtDoc.body.className = 'theme-standalone theme-light';
  const rtStyle = rtDoc.createElement('style');
  rtStyle.id = cdp.STYLE_ID;
  rtDoc.head.appendChild(rtStyle);
  const moList = [];
  const rtSb = {
    document: rtDoc,
    location: { pathname: '/', href: 'app://antigravity/' },
    navigator: { language: 'zh-CN', languages: ['zh-CN'] },
    electronNative: { customWindowControls: false, setTitleBarOverlay() {} },
    MutationObserver: class { constructor(cb) { this.cb = cb; moList.push(this); } observe() {} disconnect() {} takeRecords() { return []; } },
    performance: { now: () => 1000 },
    setTimeout, clearTimeout, setInterval() { return 0; }, clearInterval() {},
    requestAnimationFrame(fn) { return setTimeout(fn, 0); }, cancelAnimationFrame() {},
    addEventListener() {}, removeEventListener() {},
    getComputedStyle: () => ({ getPropertyValue: () => '' }),
    Set, WeakSet, Map, WeakMap, Array, Object, Number, Math, String, Boolean, JSON, Promise, Date, RegExp, Error,
  };
  rtSb.window = rtSb.globalThis = rtSb;
  vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'src', 'runtime', 'titlebar-overlay.js'), 'utf8'), rtSb);
  const uiFactory = require(path.join(ROOT, 'ui-runtime.js'));
  vm.runInNewContext(`(${uiFactory.toString()})(${JSON.stringify({ ...cdp.DEFAULT_CONFIG, themeOverride: 'light' })})`, rtSb);
  const api = rtSb.__agPrism;
  const rtHtml = rtDoc.documentElement;
  const rootMo = moList[0];
  try {
    assert.equal(rtHtml.getAttribute('data-ag-cs-theme'), 'light');
    assert.equal(rtHtml.getAttribute('data-ag-cs-theme-override'), 'light');

    // Activate wallpaper -> forces data-ag-cs-theme="dark" while preserving cfg.themeOverride === 'light'
    rtHtml.setAttribute('data-ag-prism-wallpaper', 'on');
    rootMo.cb([{ type: 'attributes', target: rtHtml, attributeName: 'data-ag-prism-wallpaper' }]);
    assert.equal(rtHtml.getAttribute('data-ag-cs-theme'), 'dark');
    assert.equal(rtHtml.getAttribute('data-ag-cs-theme-override'), 'light');
    assert.equal(api.getState().cfg.themeOverride, 'light');

    // Disable wallpaper -> immediately restores light
    rtHtml.removeAttribute('data-ag-prism-wallpaper');
    rootMo.cb([{ type: 'attributes', target: rtHtml, attributeName: 'data-ag-prism-wallpaper' }]);
    assert.equal(rtHtml.getAttribute('data-ag-cs-theme'), 'light');

    // data-ag-wp-live="1" also activates dark stage
    rtHtml.setAttribute('data-ag-wp-live', '1');
    rootMo.cb([{ type: 'attributes', target: rtHtml, attributeName: 'data-ag-wp-live' }]);
    assert.equal(rtHtml.getAttribute('data-ag-cs-theme'), 'dark');
    rtHtml.removeAttribute('data-ag-wp-live');
    rootMo.cb([{ type: 'attributes', target: rtHtml, attributeName: 'data-ag-wp-live' }]);
    assert.equal(rtHtml.getAttribute('data-ag-cs-theme'), 'light');
  } finally {
    api.destroy();
  }

  // Part B: theme-toggle sun click pauses wallpaper + shows 4s restore toast
  const { doc } = createSettingsMiniDom();
  const origCreate = doc.createElement.bind(doc);
  doc.createElement = (tag) => {
    const el = origCreate(tag);
    if (typeof el.append !== 'function') el.append = (...ns) => { for (const n of ns) if (n) el.appendChild(n); };
    const sm = new Map();
    el.style = {
      setProperty(k, v) { sm.set(String(k), String(v)); },
      getPropertyValue(k) { return sm.get(String(k)) || ''; },
      removeProperty(k) { sm.delete(String(k)); },
    };
    return el;
  };
  doc.createElementNS = (_ns, tag) => doc.createElement(tag);
  doc.body.className = 'theme-light';

  const toolbar = doc.createElement('div');
  toolbar.setAttribute('data-testid', 'pane-titlebar-toolbar');
  doc.body.appendChild(toolbar);

  const wpCalls = [];
  const cfg = { themeOverride: 'auto', language: 'zh-CN', performanceMode: 'balanced' };
  const h = doc.documentElement;
  h.setAttribute('data-ag-prism-wallpaper', 'on');

  const W = { innerWidth: 1280, innerHeight: 800, dispatchEvent() {} };
  const ctl = createThemeToggleController({
    W,
    D: doc,
    gC: () => cfg,
    sO: (v) => { cfg.themeOverride = v; },
    gL: () => cfg.language,
    isD: () => false,
    mR: () => true,
    aR: () => { ctl.dom(ctl.isWpOn() ? 'dark' : (cfg.themeOverride || 'auto'), h); ctl.syncBtn(); },
    eO: (v) => { cfg.themeOverride = v; },
    oT: () => {},
    gM: (fn) => fn(),
    sA: (el, k, v) => { if (el.getAttribute(k) !== String(v)) el.setAttribute(k, String(v)); },
    wP: async (action, payload) => { wpCalls.push({ action, payload }); return { ok: true }; },
  });

  ctl.dom('dark', h);
  ctl.mount();
  const btn = toolbar.querySelector('#ag-prism-theme-toggle');
  assert.equal(ctl.isWpOn(), true);
  assert.equal(ctl.dk(), true);
  assert.equal(cfg.themeOverride, 'auto');
  assert.ok(btn.getAttribute('title').includes('壁纸模式'));

  const res = W.__agPrismToggleTheme('toggle');
  assert.equal(res.ok, true);
  assert.equal(res.pausedWallpaper, true);
  assert.equal(res.preWallpaperTheme, 'auto');
  assert.equal(res.resolvedTheme, 'light');
  assert.deepEqual(wpCalls[0], { action: 'save-config', payload: { enabled: false, preWallpaperTheme: 'auto' } });
  assert.equal(h.getAttribute('data-ag-prism-wallpaper'), null);
  assert.equal(doc.body.classList.contains('theme-light'), true);

  const toast = doc.querySelector('.ag-prism-theme-toast');
  assert.ok(toast && toast.textContent.includes('已切换浅色模式，壁纸已暂停'));
  assert.equal(toast.style.getPropertyValue('bottom'), '24px', 'undo toast must float at bottom-center');
  assert.equal(toast.style.getPropertyValue('top'), 'auto', 'undo toast must anchor at bottom rather than top');
  assert.equal(toast.style.getPropertyValue('border-radius'), '999px', 'undo toast must use capsule pill radius');
  assert.ok(toast.style.getPropertyValue('background').includes('255,255,255'), 'light undo toast must use soft white frosted glass');
  const restoreBtn = toast.querySelector('[data-testid="ag-prism-wp-restore-btn"]');
  assert.ok(restoreBtn && restoreBtn.textContent.includes('切回壁纸模式'));
  assert.equal(restoreBtn.style.getPropertyValue('border-radius'), '999px', 'restore button must use refined capsule pill radius');
  assert.equal(restoreBtn.style.getPropertyValue('border'), '0', 'restore button must clear native border');
  assert.equal(restoreBtn.style.getPropertyValue('background'), '#18181b', 'light restore capsule must use obsidian fill');
  assert.equal(restoreBtn.style.getPropertyValue('color'), '#fff', 'light restore capsule must use crisp white ink');

  restoreBtn.click();
  assert.deepEqual(wpCalls[1], { action: 'save-config', payload: { enabled: true, preWallpaperTheme: 'auto' } });
  assert.equal(h.getAttribute('data-ag-prism-wallpaper'), 'on');
  assert.equal(cfg.themeOverride, 'auto');
  assert.equal(ctl.dk(), true);
  assert.equal(doc.querySelector('.ag-prism-theme-toast'), null);

  const src = fs.readFileSync(path.join(ROOT, 'src', 'runtime', 'theme-toggle.js'), 'utf8');
  assert.ok(src.includes('}, 6000);'), 'Wallpaper Mode exit undo toast must use 6000ms (6s) timeout');
  const codeOnly = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
  assert.equal(/\b(?:innerHTML|outerHTML|insertAdjacentHTML)\b/.test(codeOnly), false);
  const cjkRe = /[\u3400-\u9FFF\uF900-\uFAFF]/;
  for (const loc of ['en', 'ko', 'es', 'fr', 'de', 'tr']) {
    const m = src.match(new RegExp(`${loc}:\\s*'([^']*)'`));
    assert.ok(m, `Missing locale ${loc} in theme-toggle.js`);
    assert.equal(cjkRe.test(m[1]), false, `Non-CJK locale ${loc} leaked Hanzi: ${m[1]}`);
  }
  // Part C (Codex P1/P2): 迟到 wpSave(false) 不覆盖恢复态 + 过渡中恢复立即清理 ag-prism-no-transitions + OS 深色切换不恢复旧浅色
  let mmDark = false;
  let rejectStalePause = null;
  const wpEvents = [];
  const doc2 = createSettingsMiniDom().doc;
  const origC2 = doc2.createElement.bind(doc2);
  doc2.createElement = (tag) => { const el = origC2(tag); if (typeof el.append !== 'function') el.append = (...ns) => { for (const n of ns) if (n) el.appendChild(n); }; return el; };
  doc2.body.className = 'theme-light';
  const tb2 = doc2.createElement('div');
  tb2.setAttribute('data-testid', 'pane-titlebar-toolbar');
  doc2.body.appendChild(tb2);
  const h2 = doc2.documentElement;
  h2.setAttribute('data-ag-prism-wallpaper', 'on');
  const cfg2 = { themeOverride: 'auto', language: 'zh-CN', performanceMode: 'balanced' };
  const W2 = {
    innerWidth: 1280,
    innerHeight: 800,
    matchMedia: () => ({ matches: mmDark }),
    dispatchEvent() {},
  };
  let syncedEnabled = true;
  W2.__agPrismWallpaper = {
    getState: () => ({ enabled: syncedEnabled }),
    applyConfig: (c) => {
      syncedEnabled = Boolean(c?.enabled);
      if (syncedEnabled) h2.setAttribute('data-ag-prism-wallpaper', 'on');
      else h2.removeAttribute('data-ag-prism-wallpaper');
    },
  };
  const ctl2 = createThemeToggleController({
    W: W2, D: doc2, gC: () => cfg2, sO: (v) => { cfg2.themeOverride = v; }, gL: () => cfg2.language,
    isD: () => false, mR: () => false,
    aR: () => { ctl2.dom(ctl2.isWpOn() ? 'dark' : (cfg2.themeOverride || 'auto'), h2); ctl2.syncBtn(); },
    eO: (v) => { cfg2.themeOverride = v; }, oT: () => {}, gM: (fn) => fn(),
    sA: (el, k, v) => { if (el.getAttribute(k) !== String(v)) el.setAttribute(k, String(v)); },
    wP: (action, payload) => {
      wpEvents.push({ action, payload });
      if (payload?.enabled === false) {
        return new Promise((res) => { rejectStalePause = () => res({ ok: true, config: { enabled: false } }); });
      }
      return Promise.resolve({ ok: true, config: { enabled: true } });
    },
  });
  doc2.startViewTransition = (cb) => {
    cb();
    return { ready: Promise.resolve(), finished: new Promise(() => {}) };
  };
  ctl2.dom('dark', h2);
  ctl2.mount();
  W2.__agPrismToggleTheme('toggle');
  assert.equal(h2.classList.contains('no-transitions'), true);
  doc2.querySelector('[data-testid="ag-prism-wp-restore-btn"]').click();
  assert.equal(h2.classList.contains('no-transitions'), false, '过渡中撤销恢复必须立即清理 no-transitions');
  rejectStalePause?.();
  await Promise.resolve();
  assert.equal(h2.getAttribute('data-ag-prism-wallpaper'), 'on', '迟到的 wpSave(false) 响应不得撤销已恢复的壁纸');
  mmDark = true;
  h2.removeAttribute('data-ag-prism-wallpaper');
  ctl2.dom('auto', h2);
  assert.equal(doc2.body.classList.contains('theme-dark'), true, '壁纸锁期间 OS 切深后关壁纸不得恢复旧 theme-light');
  ctl2.dispose();
});

test('titlebar theme-toggle and prism-dock trigger buttons declare app-region no-drag for macOS clickability', () => {
  const styleCss = fs.readFileSync(path.join(ROOT, 'style.css'), 'utf8');
  const dockShellSrc = fs.readFileSync(path.join(ROOT, 'vendor', 'prism-dock', 'dock-shell.js'), 'utf8');

  const themeRule = styleCss.match(/#ag-prism-theme-toggle\{[^}]+\}/);
  assert.ok(themeRule, 'style.css must define #ag-prism-theme-toggle rule');
  assert.ok(themeRule[0].includes('-webkit-app-region:no-drag'), '#ag-prism-theme-toggle must declare -webkit-app-region:no-drag');
  assert.ok(themeRule[0].includes('app-region:no-drag'), '#ag-prism-theme-toggle must declare app-region:no-drag');

  const dockTrigRule = dockShellSrc.match(/\.ag-prism-dock-trigger\.ag-prism-dock-trigger\[data-testid="ag-prism-dock-trigger"\]\{[^}]+\}/);
  assert.ok(dockTrigRule, 'dock-shell.js TRIG_CSS must define .ag-prism-dock-trigger rule');
  assert.ok(dockTrigRule[0].includes('-webkit-app-region:no-drag'), 'dock trigger must declare -webkit-app-region:no-drag');
  assert.ok(dockTrigRule[0].includes('app-region:no-drag'), 'dock trigger must declare app-region:no-drag');

  const dockTokensCss = fs.readFileSync(path.join(ROOT, 'vendor', 'prism-dock', 'dock-tokens.css'), 'utf8');
  const dockHostRule = dockTokensCss.match(/:host\s*\{[^}]+\}/);
  assert.ok(dockHostRule, 'dock-tokens.css must define :host rule');
  assert.ok(dockHostRule[0].includes('-webkit-app-region: no-drag'), 'dock :host must declare -webkit-app-region: no-drag');
  assert.ok(dockHostRule[0].includes('app-region: no-drag'), 'dock :host must declare app-region: no-drag');
});
