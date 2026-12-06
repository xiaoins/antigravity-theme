import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const require = createRequire(import.meta.url);

test('W11-U3: Prism Dock overlay scrim keeps pointer-events:none for native left-page wheel scroll while preserving click-outside close, pin mode, drag-release safety, and clean teardown', () => {
  const layoutCss = fs.readFileSync(path.join(ROOT, 'vendor', 'prism-dock', 'dock-layout.css'), 'utf8');
  const scrimBlock = layoutCss.match(/\.dock-backdrop-scrim\s*\{[^}]+\}/)?.[0] || '';
  assert.ok(scrimBlock.includes('pointer-events: none'), '.dock-backdrop-scrim must use pointer-events:none so left main page receives native wheel scroll');
  assert.equal(scrimBlock.includes('pointer-events: auto'), false, '.dock-backdrop-scrim must NOT block left page wheel events');

  const dockShellMod = require(path.join(ROOT, 'vendor', 'prism-dock', 'dock-shell.js'));
  const docListeners = new Map();
  const winListeners = new Map();

  const makeEl = (tag) => {
    const attrs = new Map();
    const listeners = new Map();
    const el = {
      nodeType: 1,
      tagName: tag.toUpperCase(),
      children: [],
      parentNode: null,
      style: { setProperty(k, v) { el.style[k] = v; }, removeProperty(k) { delete el.style[k]; } },
      classList: {
        _set: new Set(),
        add(...cs) { cs.forEach((c) => el.classList._set.add(c)); },
        remove(...cs) { cs.forEach((c) => el.classList._set.delete(c)); },
        toggle(c, on) { if (on === undefined ? !el.classList._set.has(c) : !!on) el.classList._set.add(c); else el.classList._set.delete(c); },
        contains(c) { return el.classList._set.has(c); },
      },
      get className() { return [...el.classList._set].join(' '); },
      set className(v) { el.classList._set = new Set(String(v || '').split(/\s+/).filter(Boolean)); },
      setAttribute(k, v) { attrs.set(k, String(v)); },
      getAttribute(k) { return attrs.has(k) ? attrs.get(k) : null; },
      removeAttribute(k) { attrs.delete(k); },
      hasAttribute(k) { return attrs.has(k); },
      appendChild(c) { c.parentNode = el; el.children.push(c); return c; },
      insertBefore(c, ref) { c.parentNode = el; const i = el.children.indexOf(ref); if (i >= 0) el.children.splice(i, 0, c); else el.children.push(c); return c; },
      remove() { if (el.parentNode) el.parentNode.children = el.parentNode.children.filter((x) => x !== el); el.parentNode = null; },
      contains(target) {
        if (target && !target.nodeType) throw new TypeError("Failed to execute 'contains' on 'Node': parameter 1 is not of type 'Node'.");
        for (let cur = target; cur; cur = cur.parentNode) if (cur === el) return true;
        return false;
      },
      querySelectorAll(sel) {
        const out = [];
        const walk = (n) => {
          for (const c of n.children || []) {
            if (c.nodeType === 1 && (sel.startsWith('#') ? c.id === sel.slice(1) : sel.startsWith('.') ? c.classList?.contains(sel.slice(1)) : false)) out.push(c);
            walk(c);
          }
        };
        walk(el);
        return out;
      },
      querySelector(sel) { return el.querySelectorAll(sel)[0] || null; },
      addEventListener(type, fn) { if (!listeners.has(type)) listeners.set(type, []); listeners.get(type).push(fn); },
      removeEventListener(type, fn) { if (listeners.has(type)) listeners.set(type, listeners.get(type).filter((f) => f !== fn)); },
      dispatch(type, ev = {}) { for (const fn of [...(listeners.get(type) || [])]) fn({ target: el, ...ev }); },
      attachShadow() {
        const sr = makeEl('shadow-root');
        sr.host = el;
        el.shadowRoot = sr;
        return sr;
      },
    };
    return el;
  };

  const html = makeEl('html');
  const body = makeEl('body');
  const leftPage = makeEl('div');
  leftPage.id = 'left-chat-pane';
  body.appendChild(leftPage);
  html.appendChild(body);

  const doc = {
    documentElement: html,
    body,
    head: makeEl('head'),
    createElement: makeEl,
    createElementNS: (_, tag) => makeEl(tag),
    createTextNode: (txt) => ({ nodeType: 3, textContent: String(txt || '') }),
    getElementById: (id) => (id === 'left-chat-pane' ? leftPage : body.querySelector('#' + id)),
    querySelector: (sel) => body.querySelector(sel),
    querySelectorAll: (sel) => body.querySelectorAll(sel),
    addEventListener(type, fn, cap = false) {
      const k = `${type}|${cap ? 1 : 0}`;
      if (!docListeners.has(k)) docListeners.set(k, []);
      docListeners.get(k).push(fn);
    },
    removeEventListener(type, fn, cap = false) {
      const k = `${type}|${cap ? 1 : 0}`;
      if (docListeners.has(k)) docListeners.set(k, docListeners.get(k).filter((f) => f !== fn));
    },
    emit(type, ev) {
      for (const fn of [...(docListeners.get(`${type}|1`) || [])]) fn(ev);
      for (const fn of [...(docListeners.get(`${type}|0`) || [])]) fn(ev);
    },
  };

  const win = {
    document: doc,
    innerWidth: 1600,
    innerHeight: 1000,
    addEventListener(type, fn) { if (!winListeners.has(type)) winListeners.set(type, []); winListeners.get(type).push(fn); },
    removeEventListener(type, fn) { if (winListeners.has(type)) winListeners.set(type, winListeners.get(type).filter((f) => f !== fn)); },
    matchMedia: () => ({ matches: false }),
    requestAnimationFrame: (cb) => setTimeout(() => cb(Date.now()), 0),
    cancelAnimationFrame: (id) => clearTimeout(id),
  };

  const shell = dockShellMod.createDockShell({ window: win, document: doc });
  shell.open();
  assert.equal(shell.getState().open, true);
  assert.equal(shell.getState().layout, 'overlay');

  const portal = body.children.find((c) => c.id === 'ag-prism-overlay-portal');
  const host = portal.children[0];
  const dockAside = host.shadowRoot.children.find((c) => c.classList.contains('prism-dock'));
  assert.ok(dockAside, 'Dock aside must be mounted inside shadow root');

  // 1) Clicking inside dock keeps overlay open
  doc.emit('pointerdown', { target: host, composedPath: () => [dockAside, host.shadowRoot, host, body] });
  doc.emit('click', { target: host, composedPath: () => [dockAside, host.shadowRoot, host, body] });
  assert.equal(shell.getState().open, true, 'Clicking inside Prism Dock must keep overlay open');

  // 2) Dragging slider/resizer starting inside Dock and releasing outside must NOT close Dock
  doc.emit('pointerdown', { target: host, composedPath: () => [dockAside, host.shadowRoot, host, body] });
  doc.emit('click', { target: leftPage, composedPath: () => [leftPage, body] });
  assert.equal(shell.getState().open, true, 'Pointer drag starting inside Dock and releasing outside must NOT dismiss Dock');

  // 3) Clicking outside on left main page cleanly closes overlay Dock (even when composedPath ends with Document & Window like real Chromium)
  doc.emit('pointerdown', { target: leftPage, composedPath: () => [leftPage, body, html, doc, win] });
  doc.emit('click', { target: leftPage, composedPath: () => [leftPage, body, html, doc, win] });
  assert.equal(shell.getState().open, false, 'Clicking blank left page in overlay mode must close Dock');

  // 4) In pinned mode, clicking left page must NOT close Dock
  shell.open({ pinned: true });
  assert.equal(shell.getState().open, true);
  assert.equal(shell.getState().layout, 'pinned');
  doc.emit('pointerdown', { target: leftPage, composedPath: () => [leftPage, body] });
  doc.emit('click', { target: leftPage, composedPath: () => [leftPage, body] });
  assert.equal(shell.getState().open, true, 'Pinned Dock must remain open when clicking left page');

  // 5) destroy() detaches document outside-click listeners with 0 leak
  shell.destroy();
  assert.equal((docListeners.get('pointerdown|1') || []).length, 0, 'destroy() must remove document pointerdown listener');
  assert.equal((docListeners.get('click|1') || []).length, 0, 'destroy() must remove document click listener');
});
