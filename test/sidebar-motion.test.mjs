import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const { create } = createRequire(import.meta.url)('../src/runtime/sidebar-motion.js');

function fixture() {
  let closed = false, reads = 0, narrow = false, overlay = false, detached = false;
  const listeners = new Map(), windowListeners = new Map(), effects = [], attrs = new Map(), styles = [];
  const config = { motionLevel: 'ultra' };
  function node(x, width, change = 0) {
    return {
      isConnected: true, shift: 0,
      getBoundingClientRect() { reads++; return { left: x + (closed ? change : 0) + this.shift, width, top: 0 }; },
      animate(frames, opts) {
        const owner = this;
        let resolve;
        const a = { frames, opts, owner, cancelled: false, finished: new Promise(r => { resolve = r; }),
          finish() { resolve(); }, cancel() { this.cancelled = true; owner.shift = 0; } };
        effects.push(a); return a;
      },
    };
  }
  const inner = node(0, 256, -256), sash = node(256, 1, -256);
  const chat = node(370, 768, -128), composer = node(370, 768, -128), rail = node(257, 28, -256);
  rail.classList = { contains: c => c === 'absolute' };
  const dock = { firstElementChild: composer, contains: () => true };
  const vp = { firstElementChild: chat };
  const conv = { firstElementChild: rail, lastElementChild: dock, querySelector: s => s.includes('autoscroll') ? vp : {} };
  // Native title padding grows from 8px to 175px as the sidebar closes.
  const title = node(265, 310, -89), toolbar = node(1152, 100);
  const header = { firstElementChild: { firstElementChild: title }, lastElementChild: toolbar };
  const main = {
    querySelectorAll: () => [conv],
    querySelector: s => s.includes('pane-titlebar') ? { parentElement: header } :
      s.includes('aux-pane') ? { lastElementChild: { style: { width: '0px' } } } : overlay ? {} : null,
  };
  const split = {
    children: [{ firstElementChild: inner }, sash, main],
    get isConnected() { return !detached; },
    getBoundingClientRect() { reads++; return { width: narrow ? 900 : 1252 }; },
    setAttribute: (k, v) => attrs.set(k, v), removeAttribute: k => attrs.delete(k),
  };
  const button = { closest: s => s.includes('sidebar-split') ? split : button };
  const doc = {
    head: { appendChild: e => styles.push(e) },
    createElement: () => ({ textContent: '', remove() { const i = styles.indexOf(this); if (i >= 0) styles.splice(i, 1); } }),
    addEventListener: (k, f) => listeners.set(k, f),
    removeEventListener: (k, f) => { if (listeners.get(k) === f) listeners.delete(k); },
  };
  const win = {
    matchMedia: () => ({ matches: false }),
    addEventListener: (k, f) => windowListeners.set(k, f),
    removeEventListener: (k, f) => { if (windowListeners.get(k) === f) windowListeners.delete(k); },
    requestAnimationFrame() { assert.fail('Sidebar animation must not run JS every frame'); },
  };
  const controller = create(doc, win, () => config);
  const flush = async () => { for (let i = 0; i < 8; i++) await Promise.resolve(); };
  return {
    controller, effects, attrs, styles, listeners, windowListeners, config, chat, composer, title, toolbar, win, doc,
    get reads() { return reads; }, setNarrow: () => { narrow = true; }, setOverlay: () => { overlay = true; },
    disconnect: () => { detached = true; }, flush,
    click() { windowListeners.get('click')({ target: button, button: 0 }); closed = !closed; },
  };
}

test('sidebar moves fixed-width chat and composer by half the sidebar displacement, without scaling text', async () => {
  const f = fixture();
  f.click(); await f.flush();
  assert.equal(f.attrs.get('data-ag-sidebar-motion'), '1');
  for (const target of [f.chat, f.composer]) {
    const a = f.effects.find(x => x.owner === target);
    assert.deepEqual(a.frames, [{ translate: '128px 0' }, { translate: '0 0' }]);
    assert.equal(a.opts.duration, 260);
  }
  assert.equal(f.effects.find(a => a.owner === f.title).frames[0].translate, '89px 0');
  assert.ok(!f.effects.some(a => a.owner === f.toolbar), 'The stationary toolbar must not move');
  const reads = f.reads;
  f.effects.forEach(a => a.finish()); await f.flush();
  assert.equal(f.reads, reads, 'Completion must not remeasure the page');
  assert.equal(f.attrs.size, 0);
  assert.ok(f.effects.every(a => a.cancelled));
  f.controller.destroy();
  assert.equal(f.styles.length, 0); assert.equal(f.listeners.size, 0); assert.equal(f.windowListeners.size, 0);
});

test('reversing a sidebar transition preserves the current visual position and ignores obsolete completions', async () => {
  const f = fixture(); f.click(); await f.flush();
  const old = f.effects.slice();
  f.chat.shift = f.composer.shift = 72;
  f.click(); await f.flush();
  assert.ok(old.every(a => a.cancelled));
  const current = f.effects.slice(old.length);
  assert.equal(current.find(a => a.owner === f.chat).frames[0].translate, '-56px 0');
  old.forEach(a => a.finish()); await f.flush();
  assert.equal(f.attrs.size, 1, 'The first completion must not cancel the reversed animation');
  f.windowListeners.get('resize')();
  assert.equal(f.attrs.size, 0); assert.ok(current.every(a => a.cancelled));
  f.controller.destroy();
});

test('narrow windows, overlays, motion-off and detached views leave native layout in charge', async () => {
  for (const setup of [f => f.setNarrow(), f => f.setOverlay(), f => { f.config.motionLevel = 'off'; },
    f => { f.win.matchMedia = () => ({ matches: true }); }, f => { f.doc.hidden = true; }]) {
    const f = fixture(); setup(f); f.click(); await f.flush();
    assert.equal(f.effects.length, 0); assert.equal(f.attrs.size, 0); assert.equal(f.styles.length, 0);
    f.controller.destroy();
  }
  const f = fixture(); f.click(); f.disconnect(); await f.flush();
  assert.equal(f.effects.length, 0); assert.equal(f.attrs.size, 0);
  f.controller.destroy();
});

test('resizing the sash and leaving the sidebar cancel pending effects without a later restart', async () => {
  for (const event of ['pointerdown', 'click']) {
    const f = fixture(); f.click();
    f.windowListeners.get(event)({ target: { closest: () => event === 'pointerdown' ? {} : null } });
    await f.flush();
    assert.equal(f.effects.length, 0); assert.equal(f.attrs.size, 0);
    f.controller.destroy();
  }
  const f = fixture(); f.click(); f.controller.destroy(); await f.flush();
  assert.equal(f.effects.length, 0); assert.equal(f.styles.length, 0);
});

test('hiding the window releases paused compositor effects and transient styles', async () => {
  const f = fixture(); f.click(); await f.flush();
  f.windowListeners.get('visibilitychange')();
  assert.equal(f.attrs.size, 0); assert.ok(f.effects.every(a => a.cancelled));
  f.controller.destroy();
});

test('batterySaver transient motion=off / battery-saving=1 suppresses and cancels sidebar WAAPI animations', async () => {
  const f = fixture();
  f.doc.documentElement = { getAttribute: (k) => (k === 'data-ag-cs-battery-saving' ? '1' : null) };
  f.click(); await f.flush();
  assert.equal(f.effects.length, 0);
  f.doc.documentElement = { getAttribute: () => null };
  f.click(); await f.flush();
  assert.ok(f.effects.length > 0);
  f.doc.documentElement = { getAttribute: (k) => (k === 'data-ag-cs-motion' ? 'off' : null) };
  f.windowListeners.get('ag-prism-rm-change')?.();
  assert.equal(f.attrs.size, 0);
  assert.ok(f.effects.every(a => a.cancelled));
  f.controller.destroy();
});
