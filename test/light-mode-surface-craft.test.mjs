// 浅色主题（Crystal 冰白 / Alabaster 暖岩）质感层级、控件对比度与深色零回归契约单测
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(import.meta.dirname, '..');
const cdp = require(path.join(ROOT, 'cdp.js'));
const cssFlatten = require(path.join(ROOT, 'src', 'compiler', 'css-flatten.cjs'));
const cssPack = require(path.join(ROOT, 'src', 'compiler', 'css-pack.cjs'));

const STYLE_CSS_PATH = path.join(ROOT, 'style.css');
const DOCK_DIR = path.join(ROOT, 'vendor', 'prism-dock');

test('1) style.css light-mode surface craft upgrades crystal & alabaster readability with 0 dark-mode leak', () => {
  const raw = fs.readFileSync(STYLE_CSS_PATH, 'utf8');
  assert.equal(raw.charCodeAt(0) === 0xfeff, false, 'style.css must have 0 UTF-8 BOM');
  assert.equal(raw.includes('\r\n'), false, 'style.css must be LF-only');
  assert.equal(raw.includes(':has('), false, 'style.css must contain 0 :has(');
  assert.equal(/[^\x00-\x7F]/.test(raw), false, 'style.css must remain 100% ASCII');

  const lightIdx = raw.indexOf('html[data-ag-cs-style][data-ag-cs-theme="light"]');
  assert.ok(lightIdx > 0, 'style.css must have light-theme override block');
  const lightBlock = raw.slice(lightIdx);

  // Alabaster defines dedicated warm parchment active sidebar card & scrollbar tones
  const alabasterStart = raw.indexOf('[data-ag-cs-light-preset="alabaster"][data-ag-cs-theme="light"]');
  assert.ok(alabasterStart > 0, 'alabaster light block must exist');
  const alabasterBlock = raw.slice(alabasterStart, raw.indexOf('\n}', alabasterStart) + 2);
  assert.ok(alabasterBlock.includes('--_ss:#FFFDF9;'), 'alabaster must use warm vellum --_ss surface');
  assert.ok(alabasterBlock.includes('--_sy:inset 0 1px 0 #FFFDF9'), 'alabaster must use warm hairline/shadow for selected sidebar row');
  assert.ok(alabasterBlock.includes('--_s8:#2A201430;--_s9:#2A201452'), 'alabaster must use warm visible scrollbar thumb tokens');

  // Light-only contrast & surface upgrades
  assert.ok(
    lightBlock.includes('[data-testid="model-selector-panel"] :is([role="menuitem"],[data-ces-orch-row="1"])[data-ces-model-selected="true"]'),
    'light block must style active model-selector row with crisp tinted highlight'
  );
  assert.ok(
    lightBlock.includes(':is([data-testid="planner-response-text"],[data-testid="agent-response"],[data-testid="artifact-view"]) :not(pre)>code'),
    'light block must elevate inline code pill contrast'
  );
  assert.ok(
    lightBlock.includes('& [data-testid="side-question-panel"] .agy-card{'),
    'light block must override dark side-question-panel .agy-card surface'
  );
  assert.ok(
    lightBlock.includes('& .ag-prism-thought-raw-toggle{'),
    'light block must crisp up thought raw toggle pill'
  );

  // Zero dark-mode leakage: dark-mode compiled CSS must omit all light-mode blocks
  const darkExpr = cdp.buildInjectExpression({ ...cdp.DEFAULT_CONFIG, themeOverride: 'dark', palette: 'obsidian' });
  assert.equal(darkExpr.includes('[data-ag-cs-theme="light"]'), false, 'Dark obsidian compiled payload must not leak light-mode overrides');

  // Flattened CSS remains valid & balanced
  const flat = cssPack.minifyCss(cssFlatten.flattenNestedCss(cssPack.minifyCss(raw)));
  assert.equal(flat.includes(':has('), false, 'flattened style.css must keep 0 :has(');
});

test('2) Prism Dock light-mode tokens, layout & controls lift crystal/alabaster porcelain craft with 0 dark regression', () => {
  const tokensCss = fs.readFileSync(path.join(DOCK_DIR, 'dock-tokens.css'), 'utf8');
  const layoutCss = fs.readFileSync(path.join(DOCK_DIR, 'dock-layout.css'), 'utf8');
  const compCss = fs.readFileSync(path.join(DOCK_DIR, 'dock-components.css'), 'utf8');

  for (const [name, css] of [['dock-tokens.css', tokensCss], ['dock-layout.css', layoutCss], ['dock-components.css', compCss]]) {
    assert.equal(css.charCodeAt(0) === 0xfeff, false, `${name} must have 0 BOM`);
    assert.equal(css.includes('\r\n'), false, `${name} must be LF-only`);
    assert.equal(css.includes(':has('), false, `${name} must have 0 :has(`);
    assert.equal(/[^\x00-\x7F]/.test(css), false, `${name} must remain 100% ASCII`);
  }

  // Crystal light porcelain ladder (recessed/rail L >= 0.92, readable sapphire accent L <= 0.48)
  const lightHost = tokensCss.match(/:host\(\[data-theme="light"\]\)\s*\{([^}]*)\}/);
  assert.ok(lightHost, 'dock-tokens.css must define :host([data-theme="light"])');
  const railL = Number((lightHost[1].match(/--rail-bg:\s*oklch\((0\.\d+)/) || [])[1]);
  const recL = Number((lightHost[1].match(/--recessed:\s*oklch\((0\.\d+)/) || [])[1]);
  const accL = Number((lightHost[1].match(/--accent:\s*oklch\((0\.\d+)/) || [])[1]);
  assert.ok(railL >= 0.92, `light --rail-bg L=${railL} must be airy porcelain >= 0.92`);
  assert.ok(recL >= 0.92, `light --recessed L=${recL} must be airy porcelain >= 0.92`);
  assert.ok(accL > 0 && accL <= 0.48, `light --accent L=${accL} must stay readable <= 0.48`);

  // Alabaster warm paper accent parity
  assert.ok(
    tokensCss.includes(':host([data-theme="light"][data-light-paper="alabaster"][data-accent="follow"])'),
    'dock-tokens.css must align alabaster follow accent to warm terracotta'
  );

  // Light-only porcelain borders, active rail elevation, search focus ring, and crisp light switch thumb
  assert.ok(layoutCss.includes(':host([data-theme="light"]) .dock-rail { border-left: 1px solid var(--hairline); }'));
  assert.ok(layoutCss.includes(':host([data-theme="light"]) .rail-btn.is-active { background: var(--seg-active-bg);'));
  assert.ok(layoutCss.includes(':host([data-theme="light"]) .dock-search-wrap:focus-within {'));
  assert.ok(layoutCss.includes(':host([data-theme="light"]) .dock-group,'));
  assert.ok(compCss.includes(':host([data-theme="light"]) .prism-switch::after, :host([data-theme="light"]) .dock-switch::after {'));
});
