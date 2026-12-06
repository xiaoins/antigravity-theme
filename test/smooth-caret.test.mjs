import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const ROOT_DIR = path.resolve(import.meta.dirname, '..');

function withCaretEnv({ padLeft = '6px', padRight = '6px', padTop = '8px', clientWidth, edRect, hostRect } = {}, fn) {
  require(path.join(ROOT_DIR, 'smooth-caret.js'));
  const mod = globalThis.__agPrismSmoothCaret;
  assert.ok(mod && typeof mod.createSmoothCaretController === 'function');

  const prevDoc = globalThis.document;
  const prevWin = globalThis.window;
  const prevGetCs = globalThis.getComputedStyle;
  const prevRaf = globalThis.requestAnimationFrame;

  const hostKids = [];
  const makeEl = (tag) => {
    const attrs = new Map();
    const el = {
      tagName: tag.toUpperCase(),
      nodeName: tag.toUpperCase(),
      nodeType: 1,
      className: '',
      style: {},
      isConnected: true,
      parentNode: null,
      parentElement: null,
      childNodes: [],
      setAttribute(k, v) { attrs.set(k, String(v)); },
      getAttribute(k) { return attrs.has(k) ? attrs.get(k) : null; },
      hasAttribute(k) { return attrs.has(k); },
      removeAttribute(k) { attrs.delete(k); },
      remove() { this.isConnected = false; },
      appendChild(c) {
        c.parentNode = el;
        c.parentElement = el;
        el.childNodes.push(c);
        return c;
      },
      matches(sel) {
        return String(sel).split(',').map((s) => s.trim()).some((tok) => {
          if (tok === '[contenteditable="false"]') return attrs.get('contenteditable') === 'false';
          if (tok === '[data-lexical-decorator]') return attrs.has('data-lexical-decorator');
          return false;
        });
      },
      closest(sel) {
        for (let c = el; c && c.nodeType === 1; c = c.parentElement || c.parentNode) {
          if (c.matches?.(sel)) return c;
        }
        return null;
      },
      querySelectorAll: () => [],
    };
    return el;
  };
  const makeTxt = (v) => ({ nodeType: 3, nodeValue: v, data: v, parentNode: null, parentElement: null });

  const hRect = hostRect || { left: 100, top: 400, right: 500, bottom: 460, width: 400, height: 60 };
  const eRect = edRect || { left: 100, top: 400, right: 500, bottom: 460, width: 400, height: 60 };

  const host = makeEl('div');
  host.clientLeft = 0;
  host.clientTop = 0;
  host.scrollLeft = 0;
  host.scrollTop = 0;
  host.getBoundingClientRect = () => ({ ...hRect });
  host.appendChild = (ch) => { ch.isConnected = true; ch.parentElement = host; hostKids.push(ch); return ch; };
  host.querySelector = (sel) => (sel.startsWith('.ag-cs-smooth-caret') ? hostKids.find((c) => c.className === 'ag-cs-smooth-caret') || null : null);

  const ed = makeEl('div');
  ed.setAttribute('contenteditable', 'true');
  ed.parentElement = host;
  ed.scrollLeft = 0;
  ed.scrollTop = 0;
  ed.scrollHeight = eRect.height;
  ed.clientHeight = eRect.height;
  if (clientWidth !== undefined) ed.clientWidth = clientWidth;
  ed.getBoundingClientRect = () => ({ ...eRect });
  ed.contains = (n) => { for (let c = n; c; c = c.parentNode) if (c === ed) return true; return false; };

  let selState = { rangeCount: 0, isCollapsed: true };
  const setSel = (container, offset, rects = []) => {
    selState = {
      rangeCount: 1,
      isCollapsed: true,
      focusNode: container,
      focusOffset: offset,
      getRangeAt: () => ({
        collapsed: true,
        startContainer: container,
        startOffset: offset,
        endContainer: container,
        endOffset: offset,
        getClientRects: () => rects,
        getBoundingClientRect: () => (rects.length ? rects[rects.length - 1] : { left: 0, top: 0, height: 0 }),
      }),
    };
  };

  globalThis.window = { devicePixelRatio: 1 };
  globalThis.getComputedStyle = () => ({
    paddingLeft: padLeft,
    paddingRight: padRight,
    paddingTop: padTop,
    fontSize: '14px',
    lineHeight: '22px',
  });
  globalThis.requestAnimationFrame = (cb) => { cb(); return 1; };
  globalThis.document = {
    activeElement: ed,
    createElement: (tag) => makeEl(tag),
    getSelection: () => selState,
    querySelectorAll: (sel) => {
      if (sel.includes('[contenteditable="true"]')) return [ed];
      if (sel === '.ag-cs-smooth-caret') return hostKids;
      return [];
    },
  };

  const ctl = mod.createSmoothCaretController({
    isDestroyed: () => false,
    isEnabled: () => true,
    setAttrIfChanged(el, k, v) { if (el.getAttribute(k) !== v) el.setAttribute(k, v); },
    runGuardedMut: (fn) => fn(),
  });

  try {
    return fn({ ctl, host, ed, makeEl, makeTxt, setSel, clearSel: () => { selState = { rangeCount: 0, isCollapsed: true }; } });
  } finally {
    ctl.teardown();
    globalThis.document = prevDoc;
    globalThis.window = prevWin;
    globalThis.getComputedStyle = prevGetCs;
    globalThis.requestAnimationFrame = prevRaf;
  }
}

test('smooth-caret clamps trailing-space horizontal overflow to visible editor right edge while preserving normal typing, multi-line wrap, and empty editor', () => {
  // 1) Continuous spaces push range.getClientRects().left past edR.right (e.g. 542 > 500) -> clamps to 500 - 6(padR) - 2(caretW) = 492 -> x = 392px
  withCaretEnv({ padLeft: '6px', padRight: '6px', clientWidth: 400 }, ({ ctl, host, ed, makeEl, makeTxt, setSel, clearSel }) => {
    const p = makeEl('p');
    const txt = makeTxt('hello' + ' '.repeat(40));
    p.appendChild(txt);
    ed.appendChild(p);

    // Normal mid-line position within bounds (left=184 -> x=84px) is untouched
    setSel(txt, 10, [{ left: 184, top: 410, height: 18 }]);
    ctl.sync(true, false);
    const caret = host.querySelector('.ag-cs-smooth-caret');
    assert.ok(caret);
    assert.equal(caret.style.transform, 'translate3d(84px, 10px, 0)');

    // Trailing spaces overflow right boundary (left=542 > 500) -> clamped inside [100, 492] -> x = 392px
    setSel(txt, 45, [{ left: 542, top: 410, height: 18 }]);
    ctl.invalidateSelection();
    ctl.sync(true, false);
    assert.equal(caret.style.transform, 'translate3d(392px, 10px, 0)', 'Overflowing spaces must clamp to editor right edge minus paddingRight and caretW');

    // Multi-line wrapped caret on line 2 within normal bounds stays untouched
    setSel(txt, 45, [{ left: 106, top: 432, height: 18 }]);
    ctl.invalidateSelection();
    ctl.sync(true, false);
    assert.equal(caret.style.transform, 'translate3d(6px, 32px, 0)');

    // Empty editor fallback (<p><br></p>) stays at padL=6px, emptyTop=10px
    ed.childNodes = [];
    const emptyP = makeEl('p');
    emptyP.appendChild(makeEl('br'));
    ed.appendChild(emptyP);
    clearSel();
    ctl.invalidateSelection();
    ctl.sync(false, false);
    assert.equal(caret.style.transform, 'translate3d(6px, 10px, 0)');
  });

  // 2) Vertical scrollbar reduces ed.clientWidth (394 < 400) -> clamps before scrollbar & paddingRight (494 - 6 - 2 = 486 -> x = 386px)
  withCaretEnv({ padLeft: '6px', padRight: '6px', clientWidth: 394 }, ({ ctl, host, ed, makeEl, makeTxt, setSel }) => {
    const p = makeEl('p');
    const txt = makeTxt(' '.repeat(60));
    p.appendChild(txt);
    ed.appendChild(p);
    setSel(txt, 60, [{ left: 580, top: 410, height: 18 }]);
    ctl.sync(true, false);
    const caret = host.querySelector('.ag-cs-smooth-caret');
    assert.equal(caret.style.transform, 'translate3d(386px, 10px, 0)');
  });

  // 3) Horizontal scroll + overflow, and left-boundary protection (both left < edR.left and narrow box where padR exceeds width)
  withCaretEnv({ padLeft: '6px', padRight: '12px', edRect: { left: 100, top: 400, right: 110, bottom: 460, width: 10, height: 60 }, hostRect: { left: 100, top: 400, right: 110, bottom: 460, width: 10, height: 60 } }, ({ ctl, host, ed, makeEl, makeTxt, setSel }) => {
    const p = makeEl('p');
    const txt = makeTxt('   ');
    p.appendChild(txt);
    ed.appendChild(p);
    setSel(txt, 3, [{ left: 150, top: 410, height: 18 }]);
    ctl.sync(true, false);
    const caret = host.querySelector('.ag-cs-smooth-caret');
    assert.equal(caret.style.transform, 'translate3d(0px, 10px, 0)', 'Narrow box with large paddingRight must clamp safely to left edge (0px) without inverting bounds');

    setSel(txt, 0, [{ left: 72, top: 410, height: 18 }]);
    ctl.invalidateSelection();
    ctl.sync(false, false);
    assert.equal(caret.style.transform, 'translate3d(0px, 10px, 0)', 'Out-of-bounds left coordinate must clamp to edR.left');
  });
});

test('smooth-caret preserves Issue #210 inline quote chip alignment and clamps only when spaces overflow editor right edge', () => {
  withCaretEnv({ padLeft: '6px', padRight: '6px', clientWidth: 400 }, ({ ctl, host, ed, makeEl, makeTxt, setSel }) => {
    const p = makeEl('p');
    const chip = makeEl('div');
    chip.setAttribute('contenteditable', 'false');
    chip.setAttribute('data-lexical-decorator', 'true');
    chip.getBoundingClientRect = () => ({ left: 106, right: 276, top: 410, bottom: 430, width: 170, height: 20 });
    const zwsp = makeTxt('\u200b');
    p.appendChild(chip);
    p.appendChild(zwsp);
    ed.appendChild(p);

    // #210: ZWSP right after inline quote chip stays aligned to chip.right (276 - 100 = 176px)
    setSel(zwsp, 1, []);
    ctl.sync(false, false);
    const caret = host.querySelector('.ag-cs-smooth-caret');
    assert.equal(caret.style.transform, 'translate3d(176px, 11px, 0)');

    // Typing spaces after the quote chip that overflow past edR.right clamps to 492 -> x = 392px
    const spacesAfterChip = makeTxt(' '.repeat(45));
    p.appendChild(spacesAfterChip);
    setSel(spacesAfterChip, 45, [{ left: 530, top: 411, height: 18 }]);
    ctl.invalidateSelection();
    ctl.sync(true, false);
    assert.equal(caret.style.transform, 'translate3d(392px, 11px, 0)');
  });
});

test('smooth-caret (#232 / PR #275): clamps caret against narrower outer host clientWidth and horizontal scrollLeft with zero reflow in applyMutations', () => {
  withCaretEnv({
    padLeft: '6px',
    padRight: '6px',
    clientWidth: 800,
    edRect: { left: 100, top: 400, right: 900, bottom: 460, width: 800, height: 60 },
    hostRect: { left: 100, top: 400, right: 460, bottom: 460, width: 360, height: 60 },
  }, ({ ctl, host, ed, makeEl, makeTxt, setSel }) => {
    let hostRectReads = 0;
    let hostCWReads = 0;
    Object.defineProperty(host, 'clientWidth', {
      configurable: true,
      get() { hostCWReads += 1; return 360; },
    });
    const origHostRect = host.getBoundingClientRect;
    host.getBoundingClientRect = () => { hostRectReads += 1; return origHostRect(); };

    const p = makeEl('p');
    const txt = makeTxt('x'.repeat(120));
    p.appendChild(txt);
    ed.appendChild(p);

    // 1) ed.clientWidth=800 > host.clientWidth=360, caret at x=700 -> clamps to 460 - 6 - 2 = 452 -> translate3d(352px, ...)
    setSel(txt, 100, [{ left: 700, top: 410, height: 18 }]);
    const snap1 = ctl.measureSnapshot(false, true);
    const readsAfterMeasure = hostRectReads + hostCWReads;
    assert.ok(readsAfterMeasure >= 2, 'measureSnapshot must read hostRect & host.clientWidth in read phase');
    ctl.applyMutations(snap1, true);
    assert.equal(hostRectReads + hostCWReads, readsAfterMeasure, 'applyMutations must perform 0 layout reads');
    const caret = host.querySelector('.ag-cs-smooth-caret');
    assert.equal(caret.style.transform, 'translate3d(352px, 10px, 0)');

    // 2) With host.scrollLeft=100 (ed shifted left by 100px in viewport), overflowing caret stays inside visible host right edge
    host.scrollLeft = 100;
    ed.getBoundingClientRect = () => ({ left: 0, top: 400, right: 800, bottom: 460, width: 800, height: 60 });
    setSel(txt, 110, [{ left: 600, top: 410, height: 18 }]);
    ctl.invalidateSelection();
    ctl.sync(true, false);
    // Clamped viewport x = 452; host-local x = 452 - 100 + 100(scrollLeft) = 452 -> renders at viewport 100 + 452 - 100 = 452
    assert.equal(caret.style.transform, 'translate3d(452px, 10px, 0)');

    // 3) Caret scrolled past host left edge (viewport left=50 < hostRect.left=100) clamps to host visible left edge (viewport 100 -> local 100px)
    setSel(txt, 5, [{ left: 50, top: 410, height: 18 }]);
    ctl.invalidateSelection();
    ctl.sync(false, false);
    assert.equal(caret.style.transform, 'translate3d(100px, 10px, 0)');
  });
});

test('smooth-caret P1-1: caches ed & host getBoundingClientRect across typing burst, invalidates via dom-bus.observeSize & scroll, and batches queue() via dom-bus.measure/mutate', () => {
  withCaretEnv({ padLeft: '6px', padRight: '6px', clientWidth: 400 }, ({ ctl, host, ed, makeEl, makeTxt, setSel }) => {
    const winLs = new Map();
    const sizeCbs = new Map();
    const measureQ = [];
    const mutateQ = [];
    const prevBus = globalThis.__agDomBus;

    globalThis.window.addEventListener = (t, fn) => { if (!winLs.has(t)) winLs.set(t, new Set()); winLs.get(t).add(fn); };
    globalThis.window.removeEventListener = (t, fn) => winLs.get(t)?.delete(fn);
    globalThis.__agDomBus = {
      observeSize(el, cb) { sizeCbs.set(el, cb); return () => sizeCbs.delete(el); },
      measure(_k, fn) { measureQ.push(fn); },
      mutate(_k, fn) { mutateQ.push(fn); },
    };

    let hostRectReads = 0, edRectReads = 0, rangeRectReads = 0;
    const origHR = host.getBoundingClientRect;
    const origER = ed.getBoundingClientRect;
    host.getBoundingClientRect = () => { hostRectReads += 1; return origHR(); };
    ed.getBoundingClientRect = () => { edRectReads += 1; return origER(); };

    const p = makeEl('p');
    const txt = makeTxt('a');
    p.appendChild(txt);
    ed.appendChild(p);

    const rawGetSel = globalThis.document.getSelection;
    const setTrackedSel = (offset, left) => {
      setSel(txt, offset, [{ left, top: 410, height: 18 }]);
      const base = rawGetSel();
      const origRange = base.getRangeAt(0);
      base.getRangeAt = () => ({
        ...origRange,
        getClientRects() { rangeRectReads += 1; return origRange.getClientRects(); },
      });
      globalThis.document.getSelection = () => base;
    };

    try {
      // 1) Typing 10 consecutive chars: host & ed rects read strictly ONCE, only range.getClientRects() per keystroke!
      for (let i = 1; i <= 10; i++) {
        txt.data = txt.nodeValue = 'a'.repeat(i);
        setTrackedSel(i, 110 + i * 8);
        ctl.sync(true, false, false);
      }
      assert.equal(hostRectReads, 1, '10-char typing burst must read host.getBoundingClientRect() strictly once (cached)');
      assert.equal(edRectReads, 1, '10-char typing burst must read ed.getBoundingClientRect() strictly once (cached)');
      assert.equal(rangeRectReads, 10, 'Each keystroke reads strictly its single range.getClientRects()');
      assert.ok(sizeCbs.has(host) && sizeCbs.has(ed), 'Both host and ed must register with dom-bus.observeSize');

      // 2) observeSize callback invalidates cached rects AND auto-requeues a measure pass
      sizeCbs.get(ed)();
      assert.equal(measureQ.length, 1, 'dom-bus.observeSize callback must auto-requeue measure pass to heal upward growth');
      measureQ.length = 0;
      txt.data = txt.nodeValue = 'a'.repeat(11);
      setTrackedSel(11, 206);
      ctl.sync(true, false, false);
      assert.equal(edRectReads, 2, 'dom-bus.observeSize callback must invalidate ed rect cache');
      assert.equal(hostRectReads, 2, 'ed resize must also invalidate parent host rect cache');

      // 3) window scroll invalidates cached rects on next sync
      for (const fn of winLs.get('scroll') || []) fn({ target: globalThis.window });
      txt.data = txt.nodeValue = 'a'.repeat(12);
      setTrackedSel(12, 214);
      ctl.sync(true, false, false);
      assert.equal(hostRectReads, 3, 'window scroll must invalidate cached host rect');
      assert.equal(edRectReads, 3, 'window scroll must invalidate cached ed rect');

      // 4) Same-frame queue() burst coalesces into single dom-bus.measure -> dom-bus.mutate micro-batch
      txt.data = txt.nodeValue = 'a'.repeat(13);
      setTrackedSel(13, 222);
      ctl.queue(true, false, false, false);
      ctl.queue(false, false, false, false);
      ctl.queue(true, false, false, false);
      assert.equal(measureQ.length, 1, '3 same-frame queue() calls must coalesce into 1 dom-bus.measure batch');
      assert.equal(mutateQ.length, 0, 'No DOM mutation before measure phase executes');
      measureQ.shift()();
      assert.equal(mutateQ.length, 1, 'Measure phase must enqueue single dom-bus.mutate batch');
      mutateQ.shift()();
      assert.equal(host.querySelector('.ag-cs-smooth-caret').style.transform, 'translate3d(122px, 10px, 0)');
    } finally {
      ctl.teardown();
      assert.equal(sizeCbs.size, 0, 'teardown() must unsubscribe all dom-bus.observeSize handles');
      assert.equal(winLs.get('scroll')?.size || 0, 0, 'teardown() must remove window scroll listener');
      if (prevBus === undefined) delete globalThis.__agDomBus; else globalThis.__agDomBus = prevBus;
    }
  });
});

test('smooth-caret #1753 P0: Ctrl+Enter upward composer growth & soft-wrap never jump back to line 1 col 0; invalidateLayout & ResizeObserver heal accurately', () => {
  withCaretEnv({ padLeft: '8px', padRight: '8px', clientWidth: 400 }, ({ ctl, host, ed, makeEl, makeTxt, setSel }) => {
    const sizeCbs = new Map(), measureQ = [], mutateQ = [];
    const prevBus = globalThis.__agDomBus, prevPerf = globalThis.performance;
    let now = 1000;
    globalThis.performance = { now: () => now };
    globalThis.__agDomBus = {
      observeSize(el, cb) { sizeCbs.set(el, cb); return () => sizeCbs.delete(el); },
      measure(_k, fn) { measureQ.push(fn); },
      mutate(_k, fn) { mutateQ.push(fn); },
    };
    const drainBus = () => {
      while (measureQ.length || mutateQ.length) {
        while (measureQ.length) measureQ.shift()();
        while (mutateQ.length) mutateQ.shift()();
      }
    };

    // Dynamic host/ed geometry anchored at bottom=440 (grows UPWARD by ΔH=22px on newline!)
    let hTop = 400, hHeight = 40;
    const mkRect = () => ({ left: 100, top: hTop, right: 500, bottom: hTop + hHeight, width: 400, height: hHeight });
    host.getBoundingClientRect = mkRect;
    ed.getBoundingClientRect = mkRect;
    Object.defineProperty(ed, 'clientHeight', { get: () => hHeight, configurable: true });
    Object.defineProperty(ed, 'scrollHeight', { get: () => hHeight, configurable: true });

    const p1 = makeEl('p');
    const txt1 = makeTxt('hello');
    p1.appendChild(txt1);
    ed.appendChild(p1);

    try {
      // Initial typing on line 1 (top=400, caret at x=148, y=410 -> local 48px, 10px)
      setSel(txt1, 5, [{ left: 148, top: 410, height: 18 }]);
      ctl.sync(true, false, false);
      assert.equal(host.querySelector('.ag-cs-smooth-caret').style.transform, 'translate3d(48px, 10px, 0)');

      // Case 1: Ctrl+Enter adds <p><br></p> and composer grows UPWARD by 22px (top 400->378, height 40->62)
      // Live <br> rect on line 2 sits at old line-1 screen Y (378 + 10 + 22 = 410) & left = 108!
      hTop = 378; hHeight = 62;
      const p2 = makeEl('p');
      const br2 = makeEl('br');
      br2.getBoundingClientRect = () => ({ left: 108, top: 410, right: 108, bottom: 428, width: 0, height: 18 });
      p2.appendChild(br2);
      ed.appendChild(p2);
      setSel(p2, 0, []);
      // Even BEFORE ResizeObserver fires, frame-1 queue() must immediately miss rCache (cKey changed) -> line 2 (y=32px)!
      ctl.queue(true, false, false, false);
      drainBus();
      assert.equal(
        host.querySelector('.ag-cs-smooth-caret').style.transform,
        'translate3d(8px, 32px, 0)',
        'Ctrl+Enter adding <p><br></p> must place caret on line 2 (y=32px), never line 1 (y=10px)'
      );

      // Case 2: Soft-wrap inside same text node (cc/fpL/gpL unchanged, |dx|<=48 so Frame 1 hits rCache!) grows UPWARD another 22px (top 378->356, height 62->84)
      // Simulate real Chromium order: rAF fires BEFORE ResizeObserver, then ResizeObserver fires!
      const txt2 = makeTxt('wrapped line content');
      p2.replaceChildren ? p2.replaceChildren(txt2) : (p2.childNodes.length = 0, p2.appendChild(txt2));
      setSel(txt2, 10, [{ left: 130, top: 410, height: 18 }]);
      ctl.sync(true, false, false); // caches hTop=378, hHeight=62 with txt2 structure
      hTop = 356; hHeight = 84;
      setSel(txt2, 20, [{ left: 112, top: 410, height: 18 }]); // screen Y=410 is now line 3 (410 - 356 = 54px), |dx|=18<=48!
      ctl.queue(true, false, false, false);
      drainBus(); // frame 1 ran before ResizeObserver
      // Now Chromium delivers ResizeObserver with new height=84 -> invEl must bump rEpoch + auto-requeue!
      sizeCbs.get(host)({ borderBoxSize: [{ inlineSize: 400, blockSize: 84 }] });
      assert.equal(measureQ.length, 1, 'ResizeObserver height change must auto-requeue measure pass');
      drainBus();
      assert.equal(
        host.querySelector('.ag-cs-smooth-caret').style.transform,
        'translate3d(12px, 54px, 0)',
        'ResizeObserver post-rAF healing must escape sigCache via rEpoch and place caret on line 3 (y=54px)'
      );

      // Case 3: invalidateLayout() API explicitly heals pure vertical translation without ResizeObserver
      hTop = 300;
      setSel(txt2, 20, [{ left: 112, top: 354, height: 18 }]); // same selection offset!
      ctl.invalidateLayout();
      ctl.queue(false, false, false, false);
      drainBus();
      assert.equal(
        host.querySelector('.ag-cs-smooth-caret').style.transform,
        'translate3d(12px, 54px, 0)',
        'invalidateLayout() must invalidate both rEpoch and sEpoch so next pass recomputes accurate local Y'
      );
    } finally {
      ctl.teardown();
      if (prevBus === undefined) delete globalThis.__agDomBus; else globalThis.__agDomBus = prevBus;
      globalThis.performance = prevPerf;
    }
  });
});

test('smooth-caret #1753 Carbon P1-2: container translation with unchanged width/height heals via instant OOB self-heal (<250ms) and 250ms TTL', () => {
  withCaretEnv({ padLeft: '8px', padRight: '8px', clientWidth: 400 }, ({ ctl, host, ed, makeEl, makeTxt, setSel }) => {
    const prevPerf = globalThis.performance;
    let now = 2000;
    globalThis.performance = { now: () => now };

    let hLeft = 100, hTop = 400;
    const mkRect = () => ({ left: hLeft, top: hTop, right: hLeft + 400, bottom: hTop + 40, width: 400, height: 40 });
    host.getBoundingClientRect = mkRect;
    ed.getBoundingClientRect = mkRect;

    const p = makeEl('p');
    const txt = makeTxt('abc');
    p.appendChild(txt);
    ed.appendChild(p);

    try {
      setSel(txt, 3, [{ left: 130, top: 410, height: 18 }]);
      ctl.sync(true, false, false);
      assert.equal(host.querySelector('.ag-cs-smooth-caret').style.transform, 'translate3d(30px, 10px, 0)');

      // 1) Sudden vertical shift (+80px, e.g., queued card inserted above composer) within 20ms (<250ms TTL), width/height UNCHANGED!
      now += 20;
      hTop = 480;
      txt.data = txt.nodeValue = 'abcd';
      setSel(txt, 4, [{ left: 138, top: 490, height: 18 }]);
      ctl.sync(true, false, false);
      const caret = host.querySelector('.ag-cs-smooth-caret');
      assert.equal(caret.getAttribute('data-ag-cs-caret-visible'), '1', 'Caret must not vanish when shifted container triggers OOB self-heal');
      assert.equal(caret.style.transform, 'translate3d(38px, 10px, 0)', 'Instant OOB self-heal must re-read host/ed rects once for 0px vertical drift');

      // 2) Sudden horizontal shift (+260px, sidebar opened) within 20ms (<250ms TTL), width/height UNCHANGED!
      now += 20;
      hLeft = 360;
      txt.data = txt.nodeValue = 'abcde';
      setSel(txt, 5, [{ left: 406, top: 490, height: 18 }]);
      ctl.sync(true, false, false);
      assert.equal(caret.style.transform, 'translate3d(46px, 10px, 0)', 'Instant OOB self-heal must heal horizontal sidebar shift with 0px drift');

      // 3) Tiny 3px vertical shift inside cached edR heals automatically after >= 250ms TTL expires
      now += 260;
      hTop = 483;
      txt.data = txt.nodeValue = 'abcdef';
      setSel(txt, 6, [{ left: 414, top: 493, height: 18 }]);
      ctl.sync(true, false, false);
      assert.equal(caret.style.transform, 'translate3d(54px, 10px, 0)', '250ms rCache TTL must auto-heal sub-threshold container shifts');
    } finally {
      ctl.teardown();
      globalThis.performance = prevPerf;
    }
  });
});
