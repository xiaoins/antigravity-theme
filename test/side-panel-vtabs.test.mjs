// Channel 18 (sidePanelVtabs) unit & integration tests
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import { assertCssHygiene, assertFileHygiene } from './helpers/mini-dom.mjs';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(import.meta.dirname, '..');
const VENDOR_DIR = path.join(ROOT, 'vendor', 'side-panel-vtabs');
const {
  buildSidePanelVtabsChannel,
  SIDE_PANEL_VTABS_REMOVE_EXPRESSION,
  createCh18Ch19ChannelBuilders,
  shouldEnableSidePanelVtabs,
  SIDE_PANEL_VTABS_JS_FILES,
  SIDE_PANEL_VTABS_CSS_FILES,
} = require(path.join(ROOT, 'src', 'channels', 'builders-ch18-ch19.cjs'));

const vtabsApi = require(path.join(VENDOR_DIR, 'vtabs-controller.js'));

const CANONICAL_9_LOCALES = ['zh-CN', 'zh-TW', 'en', 'ja', 'ko', 'es', 'fr', 'de', 'tr'];
const NON_CJK_LOCALES = ['en', 'ko', 'es', 'fr', 'de', 'tr'];
const CJK_RE = /[\u3400-\u9FFF\uF900-\uFAFF]/;
const BANNED_TERM_RE = /octopath|\u516b\u65b9\u65c5\u4eba/i;
const DOM_SINK_RE = /\b(?:innerHTML|outerHTML|insertAdjacentHTML)\b/;
const CH18_BUDGET_BYTES = 98_304;

function matchCompound(el, raw) {
  const s = raw.trim();
  if (!s || el.nodeType !== 1) return false;
  if (s === '*') return true;
  let rest = s;
  const idHead = rest.match(/^#([a-zA-Z0-9_-]+)/);
  if (idHead) { if (el.id !== idHead[1]) return false; rest = rest.slice(idHead[0].length); }
  const tagHead = rest.match(/^[a-zA-Z][a-zA-Z0-9-]*/);
  if (tagHead) { if (el.tagName !== tagHead[0].toUpperCase()) return false; rest = rest.slice(tagHead[0].length); }
  for (const m of rest.matchAll(/#([a-zA-Z0-9_-]+)/g)) if (el.id !== m[1]) return false;
  for (const m of rest.matchAll(/\.([a-zA-Z0-9_-]+)/g)) if (!el.classList.contains(m[1])) return false;
  for (const m of rest.matchAll(/\[([^\]=]+)(?:="([^"]*)")?\]/g)) {
    if (!el.hasAttribute(m[1])) return false;
    if (m[2] !== undefined && el.getAttribute(m[1]) !== m[2]) return false;
  }
  return true;
}

function matchSelector(el, selList) {
  return String(selList || '').split(',').some((raw) => {
    const parts = raw.trim().split(/\s+/).filter(Boolean);
    if (!parts.length || !matchCompound(el, parts[parts.length - 1])) return false;
    let cur = el.parentElement;
    for (let i = parts.length - 2; i >= 0; i--) {
      while (cur && !matchCompound(cur, parts[i])) cur = cur.parentElement;
      if (!cur) return false;
      cur = cur.parentElement;
    }
    return true;
  });
}

function createVtabsTestEnv({
  sheetW = 1400, hostW = 560, dockW = 420, winW = 1440, withTopInsetCluster = false, lang = 'en',
} = {}) {
  const moInstances = new Set();
  const roInstances = new Set();
  const storeMap = new Map();
  const winListeners = new Map();
  const docListeners = new Map();

  const notifyAttrMutation = (target, attributeName) => {
    for (const obs of moInstances) {
      if (!obs.active) continue;
      for (const entry of obs.targets) {
        const hit = entry.target === target || (entry.opts.subtree && entry.target.contains(target));
        if (!hit || !entry.opts.attributes) continue;
        if (entry.opts.attributeFilter && !entry.opts.attributeFilter.includes(attributeName)) continue;
        obs.queue.push({ type: 'attributes', target, attributeName });
        break;
      }
    }
  };

  class MockMutationObserver {
    constructor(cb) { this.cb = cb; this.targets = []; this.queue = []; this.active = false; }
    observe(target, opts = {}) { this.targets.push({ target, opts }); this.active = true; moInstances.add(this); }
    disconnect() { this.active = false; this.targets = []; this.queue = []; moInstances.delete(this); }
    takeRecords() { const out = this.queue.slice(); this.queue.length = 0; return out; }
  }

  class MockResizeObserver {
    constructor(cb) { this.cb = cb; this.targets = new Set(); this.active = false; }
    observe(target) { this.targets.add(target); this.active = true; roInstances.add(this); }
    unobserve(target) { this.targets.delete(target); }
    disconnect() { this.active = false; this.targets.clear(); roInstances.delete(this); }
  }

  class MockEvent { constructor(type) { this.type = type; } }

  const makeEl = (tag, doc) => {
    const attrs = new Map();
    const cssProps = new Map();
    const listeners = new Map();
    const style = {
      display: '', visibility: '', opacity: '', left: '', top: '', height: '',
      setProperty(k, v) { cssProps.set(String(k), String(v)); },
      getPropertyValue(k) { return cssProps.get(String(k)) || ''; },
      removeProperty(k) { const prev = cssProps.get(String(k)) || ''; cssProps.delete(String(k)); return prev; },
    };
    const el = {
      tagName: String(tag).toUpperCase(), nodeType: 1, ownerDocument: doc,
      parentElement: null, parentNode: null, children: [], hidden: false, disabled: false,
      type: '', _text: '', _boxWidth: 0, _boxHeight: 36, style,
      get childNodes() { return el.children; },
      get firstElementChild() { return el.children[0] || null; },
      get firstChild() { return el.children[0] || null; },
      get id() { return attrs.get('id') || ''; },
      set id(v) { const s = String(v ?? ''); if (s) attrs.set('id', s); else attrs.delete('id'); },
      get className() { return attrs.get('class') || ''; },
      set className(v) { const s = String(v ?? '').trim(); if (s) attrs.set('class', s); else attrs.delete('class'); },
      classList: {
        add(...cs) {
          const set = new Set((attrs.get('class') || '').split(/\s+/).filter(Boolean));
          for (const c of cs) if (c) set.add(String(c));
          attrs.set('class', [...set].join(' '));
        },
        remove(...cs) {
          const drop = new Set(cs.map(String));
          const next = (attrs.get('class') || '').split(/\s+/).filter((x) => x && !drop.has(x)).join(' ');
          if (next) attrs.set('class', next); else attrs.delete('class');
        },
        contains(c) { return (attrs.get('class') || '').split(/\s+/).includes(String(c)); },
      },
      get isConnected() {
        let p = el;
        while (p) { if (p === doc.documentElement) return true; p = p.parentElement; }
        return false;
      },
      get clientWidth() { return el._boxWidth; },
      getBoundingClientRect() {
        return { left: 0, top: 0, width: el._boxWidth, right: el._boxWidth, height: el._boxHeight, bottom: el._boxHeight };
      },
      get textContent() { return el.children.length ? el._text + el.children.map((c) => c.textContent).join('') : el._text; },
      set textContent(v) {
        el._text = String(v ?? '');
        for (const c of el.children) { c.parentElement = null; c.parentNode = null; }
        el.children.length = 0;
      },
      setAttribute(k, v) {
        const key = String(k);
        attrs.set(key, String(v));
        if (key === 'hidden') el.hidden = true;
        notifyAttrMutation(el, key);
      },
      getAttribute(k) { return attrs.has(String(k)) ? attrs.get(String(k)) : null; },
      hasAttribute(k) { return attrs.has(String(k)); },
      removeAttribute(k) {
        const key = String(k);
        attrs.delete(key);
        if (key === 'hidden') el.hidden = false;
        notifyAttrMutation(el, key);
      },
      getAttributeNames() { return Array.from(attrs.keys()); },
      contains(node) {
        let cur = node;
        while (cur) { if (cur === el) return true; cur = cur.parentNode || cur.parentElement; }
        return false;
      },
      appendChild(c) {
        if (c.parentElement) c.parentElement.removeChild(c);
        c.parentElement = el; c.parentNode = el; el.children.push(c); return c;
      },
      removeChild(c) {
        const idx = el.children.indexOf(c);
        if (idx >= 0) el.children.splice(idx, 1);
        c.parentElement = null; c.parentNode = null; return c;
      },
      remove() { if (el.parentElement) el.parentElement.removeChild(el); },
      matches(sel) { return matchSelector(el, sel); },
      closest(sel) {
        let cur = el;
        while (cur) { if (matchSelector(cur, sel)) return cur; cur = cur.parentElement; }
        return null;
      },
      querySelector(sel) { return el.querySelectorAll(sel)[0] || null; },
      querySelectorAll(sel) {
        const out = [];
        const walk = (n) => { for (const c of n.children) { if (matchSelector(c, sel)) out.push(c); walk(c); } };
        walk(el);
        return out;
      },
      addEventListener(ev, fn) { if (!listeners.has(ev)) listeners.set(ev, []); listeners.get(ev).push(fn); },
      removeEventListener(ev, fn) {
        const list = listeners.get(ev);
        const idx = list ? list.indexOf(fn) : -1;
        if (idx >= 0) list.splice(idx, 1);
      },
      dispatchEvent(ev) {
        const e = ev && typeof ev === 'object' ? ev : { type: String(ev || '') };
        if (!e.preventDefault) e.preventDefault = () => {};
        if (!e.stopPropagation) e.stopPropagation = () => {};
        for (const fn of [...(listeners.get(e.type) || [])]) fn(e);
        return true;
      },
      click() { if (!el.disabled) el.dispatchEvent({ type: 'click', target: el }); },
      setPointerCapture() {},
      releasePointerCapture() {},
    };
    return el;
  };

  const doc = {
    title: 'Antigravity', readyState: 'complete', hidden: false, head: null, body: null, documentElement: null,
    createElement(tag) { return makeEl(tag, doc); },
    createElementNS(_ns, tag) { return makeEl(tag, doc); },
    getElementById(id) { return doc.documentElement.querySelector(`#${id}`); },
    querySelector(sel) { return matchSelector(doc.documentElement, sel) ? doc.documentElement : doc.documentElement.querySelector(sel); },
    querySelectorAll(sel) {
      const out = [];
      if (matchSelector(doc.documentElement, sel)) out.push(doc.documentElement);
      return out.concat(doc.documentElement.querySelectorAll(sel));
    },
    addEventListener(ev, fn) { if (!docListeners.has(ev)) docListeners.set(ev, []); docListeners.get(ev).push(fn); },
    removeEventListener(ev, fn) {
      const list = docListeners.get(ev);
      const idx = list ? list.indexOf(fn) : -1;
      if (idx >= 0) list.splice(idx, 1);
    },
  };

  doc.documentElement = makeEl('html', doc);
  doc.documentElement.setAttribute('data-ag-cs-style', '1');
  doc.documentElement.setAttribute('data-ag-cs-side-panel-vertical-tabs', 'on');
  doc.documentElement.setAttribute('data-ag-cs-lang', lang);
  doc.head = makeEl('head', doc);
  doc.body = makeEl('body', doc);
  doc.documentElement.appendChild(doc.head);
  doc.documentElement.appendChild(doc.body);

  const shell = makeEl('div', doc);
  shell.className = withTopInsetCluster ? 'agy-shell agy-inset-shell' : 'agy-shell';
  if (withTopInsetCluster) {
    const topBtn = makeEl('button', doc);
    topBtn.setAttribute('data-testid', 'toggle-aux-sidebar');
    shell.appendChild(topBtn);
  }

  const sheet = makeEl('div', doc);
  sheet.className = 'agy-sheet';
  sheet._boxWidth = sheetW;

  const auxSplit = makeEl('div', doc);
  auxSplit.setAttribute('data-testid', 'aux-pane-split');

  const host = makeEl('div', doc);
  host.className = 'side-panel-host';
  host._boxWidth = hostW;

  const strip = makeEl('div', doc);
  strip.setAttribute('data-side-panel-strip', 'true');
  const tabList = makeEl('div', doc);
  tabList.className = 'tab-list';

  const makeTab = (id, label, selected) => {
    const tab = makeEl('div', doc);
    tab.className = 'agy-aux-tab';
    tab.setAttribute('role', 'tab');
    tab.setAttribute('data-tab-id', id);
    tab.setAttribute('aria-selected', selected ? 'true' : 'false');
    const icon = makeEl('svg', doc);
    const span = makeEl('span', doc);
    span.className = 'tab-title';
    span.textContent = label;
    const closeBtn = makeEl('button', doc);
    closeBtn.setAttribute('aria-label', 'Close tab');
    closeBtn.textContent = 'x';
    tab.appendChild(icon);
    tab.appendChild(span);
    tab.appendChild(closeBtn);
    return tab;
  };

  const tab1 = makeTab('doc-1', 'plan.md', true);
  const tab2 = makeTab('doc-2', 'spec.md', false);
  tabList.appendChild(tab1);
  tabList.appendChild(tab2);
  strip.appendChild(tabList);

  const body = makeEl('div', doc);
  body.setAttribute('data-side-panel-body', 'true');
  host.appendChild(strip);
  host.appendChild(body);
  auxSplit.appendChild(host);

  const pinnedDock = makeEl('div', doc);
  pinnedDock.setAttribute('data-testid', 'ag-prism-dock-host');
  pinnedDock.setAttribute('data-dock-layout', 'pinned');
  pinnedDock._boxWidth = dockW;

  sheet.appendChild(auxSplit);
  sheet.appendChild(pinnedDock);
  shell.appendChild(sheet);
  doc.body.appendChild(shell);

  const storage = {
    getItem(k) { return storeMap.has(k) ? storeMap.get(k) : null; },
    setItem(k, v) { storeMap.set(String(k), String(v)); },
    removeItem(k) { storeMap.delete(String(k)); },
    clear() { storeMap.clear(); },
  };

  const win = {
    document: doc, localStorage: storage, innerWidth: winW, navigator: { language: lang },
    location: { href: 'vscode-file://vscode-app/workbench.html', pathname: '/c/conv-1', search: '' },
    MutationObserver: MockMutationObserver, ResizeObserver: MockResizeObserver, Event: MockEvent,
    setTimeout, clearTimeout,
    addEventListener(ev, fn) { if (!winListeners.has(ev)) winListeners.set(ev, []); winListeners.get(ev).push(fn); },
    removeEventListener(ev, fn) {
      const list = winListeners.get(ev);
      const idx = list ? list.indexOf(fn) : -1;
      if (idx >= 0) list.splice(idx, 1);
    },
    dispatchEvent(ev) {
      const e = ev && typeof ev === 'object' ? ev : { type: String(ev || '') };
      for (const fn of [...(winListeners.get(e.type) || [])]) fn(e);
      return true;
    },
  };
  win.window = win;
  win.self = win;
  win.top = win;

  const flushMutations = () => {
    for (const obs of [...moInstances]) {
      const recs = obs.takeRecords();
      if (recs.length) obs.cb(recs, obs);
    }
  };

  const emitResize = (entries) => {
    const normalized = entries.map(({ target, width }) => {
      target._boxWidth = width;
      return { target, contentRect: { width }, borderBoxSize: [{ inlineSize: width }] };
    });
    for (const obs of [...roInstances]) {
      const relevant = normalized.filter((e) => obs.targets.has(e.target));
      if (relevant.length) obs.cb(relevant, obs);
    }
  };

  const createVmContext = () => vm.createContext({
    window: win, self: win, top: win, document: doc, localStorage: storage,
    navigator: win.navigator, MutationObserver: MockMutationObserver, ResizeObserver: MockResizeObserver,
    Event: MockEvent, URLSearchParams, setTimeout, clearTimeout, console,
  });

  return {
    win, doc, storage, shell, sheet, auxSplit, host, strip, tabList, body, tab1, tab2,
    pinnedDock, moInstances, roInstances, flushMutations, emitResize, createVmContext,
  };
}

test('Ch18 default off & triple-zero contract + vm runtime budget and sink hygiene', () => {
  assert.equal(shouldEnableSidePanelVtabs({ sidePanelVerticalTabs: 'off' }), false);
  assert.equal(shouldEnableSidePanelVtabs({}), false);
  assert.equal(shouldEnableSidePanelVtabs({ sidePanelVerticalTabs: 'on' }), true);
  assert.equal(shouldEnableSidePanelVtabs({ sidePanelVerticalTabs: true }), true);

  assert.equal(buildSidePanelVtabsChannel({ sidePanelVerticalTabs: 'off' }), '');
  assert.equal(buildSidePanelVtabsChannel({}), '');

  const customBuilders = createCh18Ch19ChannelBuilders({ rootDir: ROOT });
  assert.equal(customBuilders.buildSidePanelVtabsChannel({ sidePanelVerticalTabs: 'off' }), '');
  assert.equal(customBuilders.buildSidePanelVtabsChannel({}), '');

  const expr = buildSidePanelVtabsChannel({ sidePanelVerticalTabs: 'on' }, { noCache: true });
  assert.equal(typeof expr, 'string');
  assert.ok(expr.length > 0, 'enabled Ch18 expression must be non-empty');
  const exprBytes = Buffer.byteLength(expr, 'utf8');
  assert.ok(exprBytes <= CH18_BUDGET_BYTES, `Ch18 payload ${exprBytes} B exceeds ${CH18_BUDGET_BYTES} B budget`);
  assert.equal(/:has\(/.test(expr), false, 'Ch18 compiled payload must have 0 :has(');
  assert.equal(DOM_SINK_RE.test(expr), false, 'Ch18 compiled payload must have 0 innerHTML/outerHTML/insertAdjacentHTML');

  const env = createVtabsTestEnv();
  const ctx = env.createVmContext();
  const res = vm.runInContext(expr, ctx);
  assert.equal(res.ok, true);
  assert.equal(res.status, 'mounted');
  assert.ok(ctx.window.__agPrismSidePanelVtabs, 'window.__agPrismSidePanelVtabs must be mounted');
  assert.equal(vm.runInContext('globalThis.__agPrismSidePanelVtabs', ctx), ctx.window.__agPrismSidePanelVtabs);
  assert.equal(ctx.window.__agPrismSidePanelVtabs.getState().mounted, true);

  const reused = vm.runInContext(expr, ctx);
  assert.equal(reused.ok, true);
  assert.equal(reused.reused, true);

  vm.runInContext(SIDE_PANEL_VTABS_REMOVE_EXPRESSION, ctx);
});

test('Ch18 CSS hygiene, Law 6 custom-property declarations & .agy-sheet sibling yield rules', () => {
  const layoutPath = path.join(VENDOR_DIR, 'vtabs-layout.css');
  const themePath = path.join(VENDOR_DIR, 'vtabs-theme.css');
  assertFileHygiene([
    ...SIDE_PANEL_VTABS_JS_FILES.map((f) => path.join(VENDOR_DIR, f)),
    ...SIDE_PANEL_VTABS_CSS_FILES.map((f) => path.join(VENDOR_DIR, f)),
  ]);

  const layoutCss = fs.readFileSync(layoutPath, 'utf8');
  const themeCss = fs.readFileSync(themePath, 'utf8');
  assertCssHygiene(layoutCss, 'vtabs-layout.css');
  assertCssHygiene(themeCss, 'vtabs-theme.css');

  for (const [label, css] of [['vtabs-layout.css', layoutCss], ['vtabs-theme.css', themeCss]]) {
    const noComments = css.replace(/\/\*[\s\S]*?\*\//g, '');
    const decls = [...noComments.matchAll(/(?:^|[{;}\s])(--[a-zA-Z0-9_-]+)\s*:/g)].map((m) => m[1]);
    assert.ok(decls.length > 0, `${label} should declare at least one CSS custom property`);
    for (const varName of decls) {
      assert.equal(varName.startsWith('--_'), false, `${label} must not declare --_* var: ${varName}`);
      assert.ok(varName.length > 4, `${label} must not declare <=4-char var: ${varName}`);
      assert.ok(varName.slice(2).length > 4, `${label} custom property name too short: ${varName}`);
    }
  }

  const layoutNoComments = layoutCss.replace(/\/\*[\s\S]*?\*\//g, '');
  assert.equal(
    /aux-pane-split["'\]]*\s*>\s*div:last-child/i.test(layoutNoComments),
    false,
    'vtabs-layout.css must never target [data-testid="aux-pane-split"] > div:last-child'
  );

  const yieldPrefix = 'html[data-ag-cs-style][data-ag-cs-side-panel-vertical-tabs="on"][data-ag-dock-sheet-yield="1"]';
  assert.ok(layoutNoComments.includes(yieldPrefix), 'vtabs-layout.css must contain .agy-sheet sibling yield rule');
  assert.match(
    layoutNoComments,
    /html\[data-ag-cs-style\]\[data-ag-cs-side-panel-vertical-tabs="on"\]\[data-ag-dock-sheet-yield="1"\]\s+\[data-ag-vtabs-host="1"\]\s*\{[^}]*min-width:\s*0\s*!important;[^}]*max-width:\s*100%\s*!important;[^}]*overflow:\s*hidden\s*!important;/
  );
});

test('Ch18 Grill-Me .agy-sheet pinned dock yield auto-collapse & lossless user state restore', () => {
  const env = createVtabsTestEnv({ sheetW: 1400, hostW: 560, dockW: 420, winW: 1440 });
  const ctl = vtabsApi.createSidePanelVerticalTabsController({
    win: env.win, doc: env.doc, storage: env.storage, cssText: '/* test */',
  });

  let st = ctl.sync({ sidePanelVerticalTabs: 'on' });
  assert.equal(st.active, true);
  assert.equal(st.mounted, true);
  assert.equal(st.collapsed, false);
  assert.equal(st.autoCollapsed, false);
  assert.equal(st.dockYieldAutoCollapsed, false);
  assert.equal(st.effectiveWidth, 180);
  assert.equal(env.host.style.getPropertyValue('--ag-vtabs-w'), '180px');

  st = ctl.setExpandedWidth(240);
  assert.equal(st.expandedWidth, 240);
  assert.equal(st.effectiveWidth, 240);
  assert.equal(st.userCollapsed, false);
  assert.equal(env.host.style.getPropertyValue('--ag-vtabs-w'), '240px');
  assert.equal(env.strip.style.getPropertyValue('--ag-vtabs-w'), '240px');

  // Pure .agy-sheet sibling squeeze (hostW still 560 >= 420, sheetW=1100 - dockW=420 < 880) via MO
  env.sheet._boxWidth = 1100;
  env.doc.documentElement.setAttribute('data-ag-dock-sheet-yield', '1');
  env.flushMutations();
  st = ctl.getState();
  assert.equal(st.autoCollapsed, true);
  assert.equal(st.dockYieldAutoCollapsed, true);
  assert.equal(st.collapsed, true);
  assert.equal(st.effectiveWidth, 42);
  assert.equal(st.expandedWidth, 240, 'userExpandedWidth must not be overwritten');
  assert.equal(st.userCollapsed, false, 'userCollapsed must not be overwritten');

  // Also verify squeezed hostW=360 + refresh()/sync() stay consistent
  env.emitResize([{ target: env.sheet, width: 1100 }, { target: env.host, width: 360 }]);
  st = ctl.getState();
  assert.equal(st.autoCollapsed, true);
  assert.equal(st.dockYieldAutoCollapsed, true);
  assert.equal(st.collapsed, true);
  assert.equal(st.effectiveWidth, 42);
  assert.equal(st.expandedWidth, 240, 'userExpandedWidth must not be overwritten');
  assert.equal(st.userCollapsed, false, 'userCollapsed must not be overwritten');
  assert.equal(env.host.style.getPropertyValue('--ag-vtabs-w'), '42px');
  assert.equal(env.strip.style.getPropertyValue('--ag-vtabs-w'), '42px');
  assert.equal(env.host.getAttribute('data-ag-vtabs-auto-collapsed'), '1');
  assert.equal(env.host.getAttribute('data-ag-vtabs-dock-yield'), '1');
  assert.equal(env.strip.getAttribute('data-ag-vtabs-auto-collapsed'), '1');
  assert.equal(env.strip.getAttribute('data-ag-vtabs-dock-yield'), '1');
  assert.equal(env.storage.getItem(vtabsApi.STORAGE_WIDTH_KEY), '240');

  st = ctl.refresh();
  assert.equal(st.autoCollapsed, true);
  assert.equal(st.dockYieldAutoCollapsed, true);
  assert.equal(st.effectiveWidth, 42);
  assert.equal(st.expandedWidth, 240);
  assert.equal(st.userCollapsed, false);
  st = ctl.sync({ sidePanelVerticalTabs: 'on' });
  assert.equal(st.autoCollapsed, true);
  assert.equal(st.dockYieldAutoCollapsed, true);
  assert.equal(st.effectiveWidth, 42);

  // Remove dock yield and restore wide layout -> lossless restore to 240px
  env.sheet._boxWidth = 1400;
  env.emitResize([{ target: env.sheet, width: 1400 }, { target: env.host, width: 560 }]);
  env.doc.documentElement.removeAttribute('data-ag-dock-sheet-yield');
  env.flushMutations();

  st = ctl.getState();
  assert.equal(st.autoCollapsed, false);
  assert.equal(st.dockYieldAutoCollapsed, false);
  assert.equal(st.collapsed, false);
  assert.equal(st.userCollapsed, false);
  assert.equal(st.effectiveWidth, 240);
  assert.equal(env.host.style.getPropertyValue('--ag-vtabs-w'), '240px');
  assert.equal(env.host.hasAttribute('data-ag-vtabs-auto-collapsed'), false);
  assert.equal(env.host.hasAttribute('data-ag-vtabs-dock-yield'), false);

  // When userCollapsed === true before dock yield, removing yield keeps userCollapsed === true (42px)
  st = ctl.setCollapsed(true);
  assert.equal(st.userCollapsed, true);
  assert.equal(st.collapsed, true);
  assert.equal(st.effectiveWidth, 42);

  env.sheet._boxWidth = 1100;
  env.emitResize([{ target: env.sheet, width: 1100 }, { target: env.host, width: 360 }]);
  env.doc.documentElement.setAttribute('data-ag-dock-sheet-yield', '1');
  env.flushMutations();
  st = ctl.getState();
  assert.equal(st.autoCollapsed, true);
  assert.equal(st.dockYieldAutoCollapsed, true);
  assert.equal(st.userCollapsed, true);
  assert.equal(st.effectiveWidth, 42);

  env.sheet._boxWidth = 1400;
  env.emitResize([{ target: env.sheet, width: 1400 }, { target: env.host, width: 560 }]);
  env.doc.documentElement.removeAttribute('data-ag-dock-sheet-yield');
  env.flushMutations();
  st = ctl.getState();
  assert.equal(st.autoCollapsed, false);
  assert.equal(st.dockYieldAutoCollapsed, false);
  assert.equal(st.userCollapsed, true);
  assert.equal(st.collapsed, true);
  assert.equal(st.effectiveWidth, 42);
  assert.equal(env.host.style.getPropertyValue('--ag-vtabs-w'), '42px');

  ctl.destroy();
});

test('Ch18 sash drag, snap-collapse, double-click reset, toggle button & auto-collapse guard', () => {
  const env = createVtabsTestEnv({ sheetW: 1600, hostW: 720, dockW: 420, winW: 1600 });
  const ctl = vtabsApi.createSidePanelVerticalTabsController({
    win: env.win, doc: env.doc, storage: env.storage, cssText: '/* test */',
  });
  ctl.sync({ sidePanelVerticalTabs: 'on' });

  // setExpandedWidth clamping (120..320) & NaN ignore
  assert.equal(ctl.setExpandedWidth(240).expandedWidth, 240);
  assert.equal(ctl.getState().effectiveWidth, 240);
  assert.equal(ctl.setExpandedWidth(60).expandedWidth, 120);
  assert.equal(ctl.getState().effectiveWidth, 120);
  assert.equal(ctl.setExpandedWidth(500).expandedWidth, 320);
  assert.equal(ctl.getState().effectiveWidth, 320);
  assert.equal(ctl.setExpandedWidth(Number.NaN).expandedWidth, 320);
  assert.equal(ctl.setExpandedWidth(180).expandedWidth, 180);

  // setCollapsed / toggleCollapsed / toggle button click
  const toggleBtn = env.doc.querySelector('.ag-cs-vtabs-toggle');
  assert.ok(toggleBtn, 'toggle button must be mounted');
  assert.equal(toggleBtn.getAttribute('aria-expanded'), 'true');

  let st = ctl.setCollapsed(true);
  assert.equal(st.collapsed, true);
  assert.equal(st.userCollapsed, true);
  assert.equal(st.effectiveWidth, 42);
  assert.equal(toggleBtn.getAttribute('aria-expanded'), 'false');

  st = ctl.setCollapsed(false);
  assert.equal(st.collapsed, false);
  assert.equal(st.userCollapsed, false);
  assert.equal(st.effectiveWidth, 180);

  toggleBtn.click();
  assert.equal(ctl.getState().collapsed, true);
  assert.equal(ctl.toggleCollapsed().collapsed, false);

  // Sash drag resize (180 -> 250)
  const sash = env.doc.querySelector('.ag-cs-vtabs-sash');
  assert.ok(sash, 'sash handle must be mounted');
  sash.dispatchEvent({ type: 'pointerdown', button: 0, clientX: 500, pointerId: 1 });
  assert.equal(ctl.getState().dragging, true);
  assert.equal(env.host.getAttribute('data-ag-vtabs-dragging'), '1');

  env.win.dispatchEvent({ type: 'pointermove', clientX: 430, pointerId: 1, pointerType: 'mouse', buttons: 1 });
  assert.equal(ctl.getState().effectiveWidth, 250);
  env.win.dispatchEvent({ type: 'pointerup', clientX: 430, pointerId: 1 });
  assert.equal(ctl.getState().dragging, false);
  assert.equal(ctl.getState().expandedWidth, 250);
  assert.equal(env.host.hasAttribute('data-ag-vtabs-dragging'), false);
  assert.equal(env.storage.getItem(vtabsApi.STORAGE_WIDTH_KEY), '250');

  // Sash snap-collapse when dragged below 88px (250 + (430 - 610) = 70 < 88)
  sash.dispatchEvent({ type: 'pointerdown', button: 0, clientX: 430, pointerId: 2 });
  env.win.dispatchEvent({ type: 'pointermove', clientX: 610, pointerId: 2, pointerType: 'mouse', buttons: 1 });
  env.win.dispatchEvent({ type: 'pointerup', clientX: 610, pointerId: 2 });
  st = ctl.getState();
  assert.equal(st.userCollapsed, true);
  assert.equal(st.collapsed, true);
  assert.equal(st.effectiveWidth, 42);
  assert.equal(st.expandedWidth, 250, 'snap-collapse must preserve previous userExpandedWidth');

  // Sash double-click resets to 180px expanded
  sash.dispatchEvent({ type: 'dblclick' });
  st = ctl.getState();
  assert.equal(st.userCollapsed, false);
  assert.equal(st.collapsed, false);
  assert.equal(st.expandedWidth, 180);
  assert.equal(st.effectiveWidth, 180);
  assert.equal(env.host.style.getPropertyValue('--ag-vtabs-w'), '180px');

  // Blocked manual toggle while autoCollapsed === true
  env.emitResize([{ target: env.host, width: 380 }]);
  st = ctl.getState();
  assert.equal(st.autoCollapsed, true);
  assert.equal(st.collapsed, true);
  assert.equal(st.userCollapsed, false);
  assert.equal(toggleBtn.getAttribute('aria-disabled'), 'true');

  toggleBtn.click();
  assert.equal(ctl.getState().userCollapsed, false);
  assert.equal(ctl.getState().collapsed, true);
  assert.equal(ctl.toggleCollapsed().userCollapsed, false);
  assert.equal(ctl.setCollapsed(true).userCollapsed, false);
  assert.equal(ctl.setCollapsed(false).collapsed, true);

  ctl.destroy();
});

test('Ch18 9-locale i18n completeness, 0 CJK in non-CJK, 0 yue dict & 0 forbidden terms', () => {
  const { VTABS_I18N, normalizeLang } = vtabsApi;
  assert.deepEqual(Object.keys(VTABS_I18N).sort(), [...CANONICAL_9_LOCALES].sort());
  assert.equal(Object.prototype.hasOwnProperty.call(VTABS_I18N, 'yue'), false);
  assert.equal(normalizeLang('yue'), 'zh-CN');
  assert.equal(normalizeLang('yue-HK'), 'zh-CN');
  assert.equal(normalizeLang('zh-yue'), 'zh-CN');
  assert.equal(normalizeLang('cantonese'), 'zh-CN');
  assert.equal(normalizeLang('zh-HK'), 'zh-TW');
  assert.equal(normalizeLang('zh-CN'), 'zh-CN');
  assert.equal(normalizeLang('ja-JP'), 'ja');
  assert.equal(normalizeLang('ko-KR'), 'ko');
  assert.equal(normalizeLang('tr-TR'), 'tr');
  assert.equal(normalizeLang('auto'), '');

  for (const locale of CANONICAL_9_LOCALES) {
    const pack = VTABS_I18N[locale];
    assert.ok(pack && typeof pack === 'object', `missing pack for ${locale}`);
    assert.equal(typeof pack.collapse, 'string');
    assert.equal(typeof pack.expand, 'string');
    assert.ok(pack.collapse.trim().length > 0, `${locale}.collapse must be non-empty`);
    assert.ok(pack.expand.trim().length > 0, `${locale}.expand must be non-empty`);
    assert.notEqual(pack.collapse, pack.expand, `${locale} collapse/expand labels must differ`);
    assert.equal(BANNED_TERM_RE.test(`${pack.collapse} ${pack.expand}`), false, `${locale} has banned term`);
    if (NON_CJK_LOCALES.includes(locale)) {
      assert.equal(CJK_RE.test(pack.collapse), false, `${locale}.collapse must have 0 CJK chars`);
      assert.equal(CJK_RE.test(pack.expand), false, `${locale}.expand must have 0 CJK chars`);
    }
  }

  for (const name of [...SIDE_PANEL_VTABS_JS_FILES, ...SIDE_PANEL_VTABS_CSS_FILES]) {
    const content = fs.readFileSync(path.join(VENDOR_DIR, name), 'utf8');
    assert.equal(BANNED_TERM_RE.test(content), false, `${name} must not contain forbidden terms`);
  }
});

test('Ch18 100% zero-residue teardown via SIDE_PANEL_VTABS_REMOVE_EXPRESSION & destroy()', () => {
  const env = createVtabsTestEnv({
    sheetW: 1100, hostW: 360, dockW: 420, winW: 1440, withTopInsetCluster: true,
  });
  env.doc.documentElement.setAttribute('data-ag-dock-sheet-yield', '1');

  const expr = buildSidePanelVtabsChannel({ sidePanelVerticalTabs: 'on' }, { noCache: true });
  const ctx = env.createVmContext();
  const mounted = vm.runInContext(expr, ctx);
  assert.equal(mounted.ok, true);
  assert.equal(mounted.status, 'mounted');

  // Pre-teardown sanity: verify style, owned chrome, ordinal chips, attrs, and inline vars exist
  assert.ok(env.doc.getElementById('ag-prism-side-panel-vtabs-css'), 'style tag must exist before teardown');
  assert.ok(env.doc.querySelector('.ag-cs-vtabs-head'), 'head chrome must exist before teardown');
  assert.ok(env.doc.querySelector('.ag-cs-vtabs-toggle'), 'toggle chrome must exist before teardown');
  assert.ok(env.doc.querySelector('.ag-cs-vtabs-sash'), 'sash chrome must exist before teardown');
  assert.ok(env.doc.querySelector('.ag-cs-vtabs-glide-bar'), 'glide bar must exist before teardown');
  assert.equal(env.doc.querySelectorAll('.ag-cs-vtabs-ord').length, 2, '2 doc tabs must have ordinal chips');
  assert.equal(env.host.getAttribute('data-ag-vtabs-host'), '1');
  assert.equal(env.host.getAttribute('data-ag-vtabs-dock-yield'), '1');
  assert.ok(env.host.style.getPropertyValue('--ag-vtabs-w'), '--ag-vtabs-w must exist before teardown');
  assert.ok(env.strip.style.getPropertyValue('--ag-vtabs-top-inset'), '--ag-vtabs-top-inset must exist before teardown');
  assert.equal(env.tab1.getAttribute('data-ag-vtabs-title'), '1');
  assert.equal(env.tab1.getAttribute('title'), 'plan.md');

  // Execute remove expression
  const removed = vm.runInContext(SIDE_PANEL_VTABS_REMOVE_EXPRESSION, ctx);
  assert.deepEqual({ ...removed }, { ok: true, status: 'off' });

  assert.equal(env.doc.getElementById('ag-prism-side-panel-vtabs-css'), null);
  assert.equal(
    env.doc.querySelectorAll(
      '.ag-cs-vtabs-head, .ag-cs-vtabs-toggle, .ag-cs-vtabs-sash, .ag-cs-vtabs-glide-bar, .ag-cs-vtabs-ord, [data-ag-owned="1"]'
    ).length,
    0
  );
  assert.equal(env.doc.documentElement.hasAttribute('data-ag-cs-side-panel-vertical-tabs'), false);
  assert.equal(env.tab1.hasAttribute('title'), false);
  assert.equal(ctx.window.__agPrismSidePanelVtabs, undefined);
  assert.equal(vm.runInContext('globalThis.__agPrismSidePanelVtabs', ctx), undefined);
  assert.equal(ctx.window.__agPrismSidePanelVtabsCss, undefined);
  assert.equal(vm.runInContext('globalThis.__agPrismSidePanelVtabsCss', ctx), undefined);

  for (const node of env.doc.querySelectorAll('*')) {
    for (const attr of node.getAttributeNames()) {
      assert.equal(attr.startsWith('data-ag-vtabs-'), false, `residual vtabs attr ${attr} on <${node.tagName}>`);
    }
    assert.equal(node.style.getPropertyValue('--ag-vtabs-w'), '', `residual --ag-vtabs-w on <${node.tagName}>`);
    assert.equal(node.style.getPropertyValue('--ag-vtabs-top-inset'), '', `residual --ag-vtabs-top-inset on <${node.tagName}>`);
  }
  assert.equal(env.moInstances.size, 0, 'all MutationObservers must be disconnected');
  assert.equal(env.roInstances.size, 0, 'all ResizeObservers must be disconnected');

  // Direct controller.destroy() cleanup & inertness after destroy
  const env2 = createVtabsTestEnv({ sheetW: 1400, hostW: 560, dockW: 420 });
  const ctl2 = vtabsApi.createSidePanelVerticalTabsController({
    win: env2.win, doc: env2.doc, storage: env2.storage, cssText: '/* direct */',
  });
  assert.equal(ctl2.sync({ sidePanelVerticalTabs: 'on' }).mounted, true);
  ctl2.destroy();
  assert.equal(ctl2.getState().mounted, false);
  assert.equal(ctl2.getState().active, false);
  assert.equal(ctl2.sync({ sidePanelVerticalTabs: 'on' }).mounted, false);
  assert.equal(env2.doc.getElementById('ag-prism-side-panel-vtabs-css'), null);
  assert.equal(env2.moInstances.size, 0);
  assert.equal(env2.roInstances.size, 0);
});

test('Ch18 vtabs-fiber enforces read-only peek(), zero Redux subscribe, extractUnsubFn===null circuit breaker, rAF throttling & host-selectors.cjs registration', () => {
  const fiberSrc = fs.readFileSync(path.join(VENDOR_DIR, 'vtabs-fiber.js'), 'utf8');
  assert.equal(/agentMgr\s*\.\s*subscribe/.test(fiberSrc), false, 'vtabs-fiber.js must NEVER invoke host agentMgr.subscribe()');
  assert.equal(
    /(?:reduxStore|targetStore)\s*\.\s*subscribe/.test(fiberSrc),
    false,
    'vtabs-fiber.js must NEVER invoke host reduxStore.subscribe() / targetStore.subscribe()'
  );
  assert.equal(/\.\s*subscribe\s*\(/.test(fiberSrc), false, 'vtabs-fiber.js must NEVER call .subscribe() on any host store or manager');

  const hostSelectors = require(path.join(ROOT, 'src', 'compat', 'host-selectors.cjs'));
  assert.equal(hostSelectors.HOST_SELECTOR_CONTRACTS.length, 13);
  for (const k of ['sidePanelBody', 'sidePanelStrip', 'sidePanelMobileLayout', 'auxDrawerPopup', 'auxDrawerBackdrop', 'sideQuestionConversation', 'statusLoadingSpinner', 'inputCancelButton']) {
    assert.equal(typeof hostSelectors.HOST_INTERACTION_SELECTORS[k], 'string', `HOST_INTERACTION_SELECTORS.${k} must exist`);
  }

  const initFiber = require(path.join(VENDOR_DIR, 'vtabs-fiber.js'));
  const ns = {
    REDUX_MISS_COOLDOWN_MS: 2500,
    safe: (fn) => { try { return fn(); } catch { return undefined; } },
    isFn: (v) => typeof v === 'function',
    ga: (el, k) => el?.getAttribute?.(k) ?? null,
    qs: (r, s) => r?.querySelector?.(s) || null,
    qa: (r, s) => r?.querySelectorAll?.(s) || [],
    isTreeVisible: () => true,
    isOwnNode: () => false,
    getTabId: () => '',
  };
  initFiber(ns);

  // 1) agentMgr without subscribe() still passes isAgentStateMgr; detectBtwRunning reads peek() only
  let subscribeCalled = 0;
  let onDidChangeCalls = 0;
  const prov = {
    getState: () => ({ status: 2 }),
    onDidChange: () => { onDidChangeCalls += 1; return { notUnsub: true }; }, // invalid unsub -> trips circuit breaker
  };
  const agentMgr = {
    getAgentStates: () => ({}),
    peek: (id) => (id === 'sq-1' ? prov : null),
    subscribe: () => { subscribeCalled += 1; return () => {}; },
  };
  assert.equal(ns.isAgentStateMgr({ getAgentStates: () => ({}), peek: () => null }), true);
  assert.deepEqual(ns.detectBtwRunning(null, null, null, false, null, null, agentMgr, 'sq-1', null), { running: true, scope: 'tab' });

  // 2) Zero reduxStore.subscribe() calls & extractUnsubFn === null hard circuit breaker on onDidChange
  let reduxSubCalls = 0;
  let syncCount = 0;
  const rafQueue = [];
  const win = {
    requestAnimationFrame: (cb) => { rafQueue.push(cb); return rafQueue.length; },
    cancelAnimationFrame: () => {},
    setTimeout: (cb) => { rafQueue.push(cb); return rafQueue.length; },
    clearTimeout: () => {},
  };
  const curSnap = { sidePanelV2: { a: 1 }, sidePanel: null, sideQuestion: null, multiConvoLayout: null };
  const reduxStore = {
    getState: () => curSnap,
    subscribe: () => {
      reduxSubCalls += 1;
      return () => {};
    },
  };
  const mgr = ns.createHostSubscriptionManager({
    doc: { defaultView: win },
    win,
    isActive: () => true,
    getBoundStrip: () => ({}),
    scheduleSync: () => { syncCount += 1; },
  });
  const sqSet = new Set(['sq-1']);
  for (let i = 0; i < 4; i++) mgr.syncBtwLiveSubscriptions(agentMgr, reduxStore, curSnap, sqSet);
  assert.equal(subscribeCalled, 0, 'Must perform 0 agentMgr.subscribe() calls');
  assert.equal(reduxSubCalls, 0, 'Must perform 0 reduxStore.subscribe() calls');
  assert.equal(onDidChangeCalls, 1, 'Invalid onDidChange unsub must trip circuit breaker after 1st attempt');
  assert.deepEqual(mgr.isSubscriptionCircuitBroken(), { agentDidChangeUnsupported: true, reduxSubUnsupported: false });

  // 3) After invalidate() with valid prov.onDidChange unsub, burst notifications coalesce via rAF throttle
  mgr.invalidate();
  assert.deepEqual(mgr.isSubscriptionCircuitBroken(), { agentDidChangeUnsupported: false, reduxSubUnsupported: false });
  let didChangeCb = null;
  let unsubCalled = 0;
  const validProv = {
    getState: () => ({ status: 2 }),
    onDidChange: (cb) => {
      didChangeCb = cb;
      return () => { unsubCalled += 1; };
    },
  };
  const validAgentMgr = {
    getAgentStates: () => ({}),
    peek: (id) => (id === 'sq-1' ? validProv : null),
    subscribe: () => { subscribeCalled += 1; return () => {}; },
  };
  mgr.syncBtwLiveSubscriptions(validAgentMgr, reduxStore, curSnap, sqSet);
  assert.equal(subscribeCalled, 0, 'Must perform 0 agentMgr.subscribe() calls');
  assert.equal(reduxSubCalls, 0, 'Must perform 0 reduxStore.subscribe() calls even with active BTW tab');
  assert.equal(mgr.hasActiveSubscriptions(), true);
  assert.equal(typeof didChangeCb, 'function', 'Valid prov.onDidChange must register callback');
  for (let i = 0; i < 15; i++) didChangeCb();
  assert.equal(syncCount, 0, 'Burst prov.onDidChange notifications must coalesce until rAF/timer flushes');
  while (rafQueue.length) rafQueue.shift()();
  assert.equal(syncCount, 1, 'Coalesced burst must trigger only 1 scheduleSync');
  mgr.teardownAll();
  assert.equal(unsubCalled, 1, 'teardownAll must invoke provider unsubscribe');
  assert.equal(mgr.hasActiveSubscriptions(), false);
});
