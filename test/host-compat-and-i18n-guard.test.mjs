// Antigravity 宿主兼容性与 host-i18n 防劣化专项守护单测
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const __filename = fileURLToPath(import.meta.url);
const ROOT_DIR = path.resolve(path.dirname(__filename), '..');
const selectorsMod = require(path.join(ROOT_DIR, 'src', 'compat', 'host-selectors.cjs'));
const cdp = require(path.join(ROOT_DIR, 'cdp.js'));
const hostI18nRuntime = require(path.join(ROOT_DIR, 'vendor', 'host-i18n', 'host-i18n-runtime.js'));

function makeMockElement(tag, testid = null, parent = null) {
  return {
    nodeType: 1,
    tagName: String(tag || 'div').toUpperCase(),
    className: '',
    parentElement: parent,
    parentNode: parent,
    getAttribute(k) {
      return k === 'data-testid' ? testid : null;
    },
    hasAttribute(k) {
      return k === 'data-testid' && testid !== null;
    },
  };
}

// 用例 1：probe-host-compat.mjs --snapshot workbench/compat-v237-fixture.html 必须 13/13 OK、0 DEFERRED_DYNAMIC、0 brokenCritical
test('Guard 1: probe-host-compat.mjs 对 workbench/compat-v237-fixture.html 达成 13/13 primary OK 与 0 DEFERRED_DYNAMIC', () => {
  const fixturePath = path.join(ROOT_DIR, 'workbench', 'compat-v237-fixture.html');
  assert.equal(fs.existsSync(fixturePath), true, 'workbench/compat-v237-fixture.html must exist');
  const fixtureHtml = fs.readFileSync(fixturePath, 'utf8');
  assert.equal(/https?:\/\//i.test(fixtureHtml), false, 'compat-v237-fixture.html must make 0 external network requests');

  const stdout = execFileSync(
    process.execPath,
    [path.join(ROOT_DIR, 'scripts', 'probe-host-compat.mjs'), '--snapshot', fixturePath, '--json'],
    { cwd: ROOT_DIR, encoding: 'utf8', windowsHide: true }
  );
  const report = JSON.parse(stdout);
  const expectedTotal = selectorsMod.HOST_SELECTOR_CONTRACTS.length;

  assert.equal(report.overallStatus, 'OK');
  assert.equal(report.mode, 'strict');
  assert.equal(report.total, expectedTotal);
  assert.equal(report.counts.primary, expectedTotal, `Expected ${expectedTotal}/${expectedTotal} primary OK`);
  assert.equal(report.counts.fallback, 0, 'Expected 0 FALLBACK_ONLY on v2.37.0 fixture');
  assert.equal(report.counts.structural, 0, 'Expected 0 structural fallback on v2.37.0 fixture');
  assert.equal(report.counts.deferred, 0, 'Expected 0 DEFERRED_DYNAMIC on v2.37.0 fixture');
  assert.equal(report.counts.missing, 0, 'Expected 0 MISSING on v2.37.0 fixture');
  assert.equal(report.counts.brokenCritical, 0, 'Expected 0 brokenCritical on v2.37.0 fixture');

  for (const row of report.results) {
    assert.equal(row.status, 'OK', `Contract ${row.id} expected OK, got ${row.status}`);
    assert.equal(row.matchedLayer, 'primary', `Contract ${row.id} expected primary, got ${row.matchedLayer}`);
  }
});

// 用例 2：校验 docs/host-compat/matrix.md 包含 2.37.0 登记且文档内相对链接全部有效
test('Guard 2: docs/host-compat/matrix.md 登记 Antigravity 2.37.0 台账且全部相对链接有效', () => {
  const matrixPath = path.join(ROOT_DIR, 'docs', 'host-compat', 'matrix.md');
  assert.equal(fs.existsSync(matrixPath), true, 'docs/host-compat/matrix.md must exist');
  const rawContent = fs.readFileSync(matrixPath, 'utf8');

  for (const needle of [
    '2.37.0',
    'Chrome/152',
    'Electron/44',
    'AGY_CUSTOM_WINDOW_CONTROLS',
    'ask-question-entry-readonly',
    'overview-panel-row-terminal',
    'N-2',
    'v2.33',
    'v2.34',
  ]) {
    assert.ok(rawContent.includes(needle), `docs/host-compat/matrix.md missing expected 2.37.0 ledger entry: ${needle}`);
  }

  const content = rawContent.replace(/```[\s\S]*?```/g, '').replace(/`[^`\n]+`/g, '');
  const docDir = path.dirname(matrixPath);
  const mdLinks = [...content.matchAll(/\]\(([^)\s]+)\)/g)].map((m) => m[1]);
  const htmlRefs = [...content.matchAll(/\b(?:src|srcset|href)="([^"]+)"/g)].map((m) => m[1]);
  const refs = [...mdLinks, ...htmlRefs];
  assert.ok(refs.length >= 4, 'docs/host-compat/matrix.md should maintain clickable relative links');

  for (const rawRef of refs) {
    if (/^(?:https?:|mailto:|#)/i.test(rawRef)) continue;
    const cleanRef = rawRef.split('#')[0].split('?')[0];
    if (!cleanRef) continue;
    const resolved = path.resolve(docDir, cleanRef);
    assert.ok(
      fs.existsSync(resolved),
      `Broken relative link in docs/host-compat/matrix.md: "${rawRef}" -> ${path.relative(ROOT_DIR, resolved)}`
    );
  }
});

// 用例 3：scripts/collect-host-diff.mjs --snapshot workbench/compat-v237-fixture.html 离线冒烟 PASS
test('Guard 3: scripts/collect-host-diff.mjs 离线冒烟与 --help / 只读安全性校验', () => {
  const scriptPath = path.join(ROOT_DIR, 'scripts', 'collect-host-diff.mjs');
  const fixturePath = path.join(ROOT_DIR, 'workbench', 'compat-v237-fixture.html');
  assert.equal(fs.existsSync(scriptPath), true, 'scripts/collect-host-diff.mjs must exist');

  const helpOut = execFileSync(process.execPath, [scriptPath, '--help'], {
    cwd: ROOT_DIR,
    encoding: 'utf8',
    windowsHide: true,
  });
  assert.ok(helpOut.includes('--snapshot') && helpOut.includes('--live'), '--help must document --snapshot and --live');

  const jsonOut = execFileSync(process.execPath, [scriptPath, '--snapshot', fixturePath, '--json'], {
    cwd: ROOT_DIR,
    encoding: 'utf8',
    windowsHide: true,
  });
  const report = JSON.parse(jsonOut);
  assert.equal(report.source, 'snapshot');
  assert.ok(report.testIds.total >= 40, `Expected >= 40 unique data-testid in v2.37.0 fixture, got ${report.testIds.total}`);
  assert.deepEqual(
    report.testIds.missingPrimaryContracts,
    [],
    `Unexpected missing primary contracts in v2.37.0 fixture: ${report.testIds.missingPrimaryContracts.join(', ')}`
  );
  assert.ok(report.sidecarIframes.length >= 1, 'Expected >= 1 plugin:// sidecar iframe detected in fixture');
  assert.equal(report.sidecarIframes[0].src.startsWith('plugin://'), true);
  assert.ok(report.uiTexts.totalCandidates > 0 && report.uiTexts.coveredCount > 0, 'Expected UI text dictionary coverage stats');
});

// 用例 4：host-i18n 防劣化静态与边界守护断言（依赖战线 1 在 host-i18n-runtime.js 落盘）
test('Guard 4: host-i18n-runtime.js 禁绝全局 characterData:true 污染 (Wave P3)、保持 attributes、移除 agent-input-box 误杀且豁免 overview-panel-row-terminal', () => {
  const runtimePath = path.join(ROOT_DIR, 'vendor', 'host-i18n', 'host-i18n-runtime.js');
  const src = fs.readFileSync(runtimePath, 'utf8');

  // 4a) domBusInst.subscribe('host-i18n-dom', ...) 必须启用 attributes: true 且严禁全局 characterData: true (Wave P3)
  const subIdx = src.indexOf("domBusInst.subscribe('host-i18n-dom'");
  assert.ok(subIdx >= 0, "host-i18n-runtime.js must subscribe to 'host-i18n-dom' via domBusInst");
  const subTail = src.slice(subIdx, subIdx + 600);
  const subEnd = subTail.indexOf('});');
  const subCall = subEnd >= 0 ? subTail.slice(0, subEnd + 3) : subTail;
  assert.ok(
    /\bobserveOptions\s*:/.test(subCall) &&
      !/\bcharacterData\s*:\s*true\b/.test(subCall) &&
      /\battributes\s*:\s*true\b/.test(subCall),
    `domBus subscription 'host-i18n-dom' observeOptions must omit global characterData:true and enable attributes:true (got: ${subCall})`
  );

  // 4b) CHAT_PROSE_TESTIDS 不得包含 'agent-input-box'（避免封死输入底栏与权限选择器）
  const chatProseMatch = /\bvar\s+CHAT_PROSE_TESTIDS\s*=\s*\{([\s\S]*?)\}\s*;/.exec(src);
  assert.ok(chatProseMatch, 'CHAT_PROSE_TESTIDS declaration must exist in host-i18n-runtime.js');
  assert.equal(
    /['"]agent-input-box['"]/.test(chatProseMatch[1]),
    false,
    "CHAT_PROSE_TESTIDS must NOT contain 'agent-input-box'"
  );

  // 4c) overview-panel-row-terminal 不得被 terminal 代码容器规则误拦截
  const overviewPanel = makeMockElement('div', 'overview-panel');
  const terminalRowBtn = makeMockElement('button', 'overview-panel-row-terminal', overviewPanel);
  const labelSpan = makeMockElement('span', null, terminalRowBtn);
  const boundary = hostI18nRuntime.measureSafeBoundaryDepth(labelSpan);
  assert.equal(
    boundary.blocked,
    false,
    `overview-panel-row-terminal must NOT be blocked by terminal rule (got state=${boundary.state})`
  );
  assert.equal(
    hostI18nRuntime.isIgnoredBoundary(terminalRowBtn),
    false,
    'isIgnoredBoundary(overview-panel-row-terminal) must be false'
  );
});

// 用例 5：输出全 17 通道预算余量健康快照，对剩余 < 4096 B 或 < 3% 的紧绷通道打印 [BUDGET-WARN] 黄色预警
test('Guard 5: 全 17 通道预算余量健康快照与 [BUDGET-WARN] 紧绷通道预警', () => {
  const allEnabledCfg = {
    ...cdp.DEFAULT_CONFIG,
    omniModule: 'on',
    sidebarStudio: 'on',
    hostLocalization: 'on',
    thoughtTranslate: 'ai',
    periodicModelPicker: 'on',
    mascot: 'crab',
    homeLayout: 'studio',
    telemetryModule: 'auto',
    effortSliderModule: 'on',
    contextMenu: true,
    sidebarNavFold: true,
    projectPartitions: 'on',
    scrollBottomMotion: 'on',
    sidebarRestyle: true,
  };
  const report = cdp.getChannelBudgetReport(allEnabledCfg, { noDiskCache: true });
  assert.ok(Array.isArray(report.channels) && report.channels.length >= 17, 'Expected >= 17 channels in budget report');
  assert.equal(report.ok, true, `Over-budget channels detected: ${report.overBudgetChannels.join(', ')}`);

  const tightChannels = [];
  const snapshotLines = [];
  for (const ch of report.channels) {
    const remainingBytes = ch.budgetBytes - ch.bytes;
    const remainingPct = ch.budgetBytes > 0 ? (remainingBytes / ch.budgetBytes) * 100 : 0;
    const isTight = remainingBytes < 4096 || remainingPct < 3;
    if (isTight) {
      tightChannels.push({ id: ch.id, bytes: ch.bytes, budgetBytes: ch.budgetBytes, remainingBytes, remainingPct });
    }
    snapshotLines.push(
      `  ${isTight ? '[BUDGET-WARN]' : '[OK]         '} ${ch.id.padEnd(20)} ${String(ch.bytes).padStart(7)} / ${String(ch.budgetBytes).padStart(7)} B  (rem=${String(remainingBytes).padStart(6)} B, ${remainingPct.toFixed(2)}%)`
    );
  }

  const yellow = '\x1b[33m';
  const reset = '\x1b[0m';
  console.log('[budget-health] 17-Channel Budget Headroom Snapshot:');
  for (const line of snapshotLines) {
    console.log(line.includes('[BUDGET-WARN]') ? `${yellow}${line}${reset}` : line);
  }
  if (tightChannels.length > 0) {
    const summary = tightChannels
      .map((c) => `${c.id}(rem=${c.remainingBytes}B/${c.remainingPct.toFixed(2)}%)`)
      .join(', ');
    console.log(`${yellow}[BUDGET-WARN] Tight channels (<4096B or <3%): ${summary}${reset}`);
  } else {
    console.log('[budget-health] All channels have >= 4096 B and >= 3% headroom.');
  }
});
