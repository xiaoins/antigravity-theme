import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { reindexSelector, create } = require('../src/runtime/host-style-index.js');

test('group descendants retain the same ancestor, subject, and specificity', () => {
  for (const name of ['.group', '.group\\/row']) {
    for (const state of [':hover', ':focus-within', ':has(:is(:focus-visible))', '[aria-expanded="true"]', '[data-armed]', '[data-scope-size="base"]']) {
      assert.equal(reindexSelector(`&:is(:where(${name})${state} *)`), `:where(${name})${state} &`);
    }
  }
});

test('unsupported lists, combinators, escapes and non-group selectors stay intact', () => {
  for (const selector of [
    null, '', '&:hover', '&:is(:where(.peer):hover *)',
    '&:is(:where(.group):hover *), .unrelated',
    '&:is(:where(.group):is(:hover,:focus) *)',
    '&:is(:where(.group):hover > *)', '&:is(:where(.group) *)',
    '&:is(:where(.group):not([title="a,b"]) *)',
    '&:is(:where(.group)[title="a,b"] *)', '&:is(:where(.group)[data-label="two words"] *)',
    '&:is(:where(.group)[data-open] > *)', '&:is(:where(.group)[data-open],body *)',
    '&:is(:where(.group)[data-open="yes"]:hover *)', '&:is(:where(.group)[data-open^="yes"] *)',
    '&:is(:where(.group):hover) *)', '&:is(:where(.group):is(:hover *)',
  ]) assert.equal(reindexSelector(selector), null, String(selector));
});

function fixture() {
  const rule = { selectorText: '&:is(:where(.group):focus-within *)', style: { opacity: '1' } };
  const sheet = { href: 'https://127.0.0.1:47932/compiled_tailwind.css', cssRules: [{ cssRules: [rule] }] };
  const listeners = new Map();
  const doc = {
    baseURI: 'https://127.0.0.1:47932/c/example', styleSheets: [sheet],
    addEventListener: (type, fn) => listeners.set(type, fn),
    removeEventListener: (type, fn) => { if (listeners.get(type) === fn) listeners.delete(type); },
  };
  return { rule, sheet, doc, listeners };
}

test('patch once, leave declarations intact, restore on teardown, support remount', () => {
  const f = fixture(), before = f.rule.selectorText;
  let writes = 0, value = before;
  Object.defineProperty(f.rule, 'selectorText', { get: () => value, set: v => { writes++; value = v; } });
  const ctl = create(f.doc);
  ctl.sync(); ctl.sync();
  assert.equal(writes, 1);
  assert.deepEqual(ctl.getStats(), { indexedRules: 1 });
  assert.deepEqual(f.rule.style, { opacity: '1' });
  ctl.destroy(); ctl.destroy(); ctl.sync();
  assert.equal(f.rule.selectorText, before);
  assert.equal(writes, 2);
  assert.equal(f.listeners.size, 0);
  const next = create(f.doc);
  assert.equal(next.getStats().indexedRules, 1);
  next.destroy();
});

test('only the same-origin host stylesheet is modified; late loads are handled', () => {
  const f = fixture(), other = { selectorText: f.rule.selectorText };
  f.doc.styleSheets = [
    { href: 'https://example.com/compiled_tailwind.css', cssRules: [other] },
    { href: null, cssRules: [other] },
    { href: 'https://127.0.0.1:47932/custom.css', cssRules: [other] },
  ];
  const ctl = create(f.doc);
  assert.equal(ctl.getStats().indexedRules, 0);
  f.doc.styleSheets.push(f.sheet);
  f.listeners.get('load')({ target: { tagName: 'LINK' } });
  assert.equal(ctl.getStats().indexedRules, 1);
  assert.equal(other.selectorText, '&:is(:where(.group):focus-within *)');
  f.rule.selectorText = '.host-updated';
  ctl.destroy();
  assert.equal(f.rule.selectorText, '.host-updated');
});

test('unreadable stylesheets and rejected CSSOM writes fail without breaking mounting', () => {
  const f = fixture();
  Object.defineProperty(f.sheet, 'cssRules', { get() { throw new Error('unavailable'); }, configurable: true });
  const ctl = create(f.doc);
  assert.equal(ctl.getStats().indexedRules, 0);
  Object.defineProperty(f.sheet, 'cssRules', { value: [f.rule], configurable: true });
  Object.defineProperty(f.rule, 'selectorText', { get: () => '&:is(:where(.group):hover *)', set() { throw new Error('readonly'); } });
  ctl.sync();
  assert.equal(ctl.getStats().indexedRules, 0);
  ctl.destroy();
});
