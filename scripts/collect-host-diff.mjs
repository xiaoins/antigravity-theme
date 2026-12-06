#!/usr/bin/env node
// Antigravity 宿主只读 Diff 采集脚本：支持 --help / --snapshot <htmlPath> / --live（严格 127.0.0.1 + CDP Runtime.evaluate 只读）
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { parseHtmlToReadonlyDoc } from './probe-host-compat.mjs';

const require = createRequire(import.meta.url);
const __filename = fileURLToPath(import.meta.url);
const ROOT_DIR = path.resolve(path.dirname(__filename), '..');
const DEFAULT_DICT_PATH = path.join(ROOT_DIR, 'vendor', 'host-i18n', 'zh-CN.json');
const DEFAULT_BASELINE_PATH = path.join(ROOT_DIR, 'workbench', 'compat-v237-fixture.html');

const {
  HOST_SELECTOR_CONTRACTS,
  HOST_INTERACTION_SELECTORS,
} = require(path.join(ROOT_DIR, 'src', 'compat', 'host-selectors.cjs'));

const decodeEntities = (s) =>
  String(s || '')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');

function extractTestIdsFromSelector(selector) {
  const ids = [];
  const re = /\[data-testid\s*=\s*["']([^"']+)["']\]/g;
  let m;
  while ((m = re.exec(String(selector || '')))) {
    if (m[1]) ids.push(m[1]);
  }
  return ids;
}

export function extractKnownSelectorTestIds() {
  const primarySet = new Set();
  const allContractSet = new Set();
  const contractPrimaryGroups = [];
  for (const c of HOST_SELECTOR_CONTRACTS) {
    const pIds = extractTestIdsFromSelector(c.primary?.selector);
    contractPrimaryGroups.push({ id: c.id, selector: c.primary?.selector || '', testIds: pIds });
    for (const id of pIds) {
      primarySet.add(id);
      allContractSet.add(id);
    }
    for (const id of extractTestIdsFromSelector(c.fallback?.selector)) allContractSet.add(id);
    for (const id of extractTestIdsFromSelector(c.structural?.selector)) allContractSet.add(id);
  }
  for (const sel of Object.values(HOST_INTERACTION_SELECTORS || {})) {
    for (const id of extractTestIdsFromSelector(sel)) allContractSet.add(id);
  }
  return {
    primaryTestIds: [...primarySet].sort(),
    allKnownTestIds: [...allContractSet].sort(),
    contractPrimaryGroups,
  };
}

export function loadHostI18nDictionary(dictPath = DEFAULT_DICT_PATH) {
  const absPath = path.resolve(dictPath);
  const raw = JSON.parse(fs.readFileSync(absPath, 'utf8'));
  const exactMap = new Map();
  if (raw && raw.exact && typeof raw.exact === 'object') {
    for (const [k, v] of Object.entries(raw.exact)) {
      if (typeof v === 'string' && v.trim().length > 0) {
        exactMap.set(k, v);
      }
    }
  }
  const patternList = [];
  if (raw && Array.isArray(raw.patterns)) {
    for (const item of raw.patterns) {
      if (!item || typeof item.regex !== 'string' || typeof item.replacement !== 'string') continue;
      try {
        patternList.push(new RegExp(item.regex, typeof item.flags === 'string' ? item.flags : ''));
      } catch {
        // 忽略无效正则条目，确保只读脚本不崩溃
      }
    }
  }
  return {
    dictPath: path.relative(ROOT_DIR, absPath).replace(/\\/g, '/'),
    exactMap,
    patternList,
  };
}

export function isTextCoveredByDict(text, dict) {
  const s = String(text || '').replace(/\s+/g, ' ').trim();
  if (!s) return true;
  if (dict.exactMap.has(s)) return true;
  for (let i = 0; i < dict.patternList.length; i++) {
    if (dict.patternList[i].test(s)) return true;
  }
  return false;
}

function isUiTextCandidate(raw) {
  const s = String(raw || '').replace(/\s+/g, ' ').trim();
  if (!s || s.length < 2 || s.length > 96) return false;
  if (!/[A-Za-z]/.test(s)) return false;
  if (/[\u4e00-\u9fff]/.test(s)) return false;
  if (/^(?:https?:\/\/|plugin:\/\/|vscode-file:|file:\/\/|\/|[A-Za-z]:\\)/i.test(s)) return false;
  if (/^#[0-9a-f]{3,8}$/i.test(s)) return false;
  return true;
}

function extractSnapshotMetadata(html) {
  const doc = parseHtmlToReadonlyDoc(html);
  const testIdCounts = Object.create(null);
  for (const el of doc.querySelectorAll('[data-testid]')) {
    const tid = String(el.getAttribute('data-testid') || '').trim();
    if (!tid) continue;
    testIdCounts[tid] = (testIdCounts[tid] || 0) + 1;
  }

  const sidecarIframes = doc.querySelectorAll('iframe[src^="plugin://"]').map((el) => ({
    src: String(el.getAttribute('src') || ''),
    testid: String(el.getAttribute('data-testid') || ''),
    title: String(el.getAttribute('title') || ''),
  }));

  const textSet = new Set();
  for (const el of doc.querySelectorAll('[placeholder], [aria-placeholder], [title], [aria-label]')) {
    if (el.hasAttribute('data-ag-no-i18n')) continue;
    for (const attr of ['placeholder', 'aria-placeholder', 'title', 'aria-label']) {
      const val = el.getAttribute(attr);
      if (isUiTextCandidate(val)) textSet.add(String(val).replace(/\s+/g, ' ').trim());
    }
  }

  // 提取静态 HTML 中标签之间的可见 UI 文本片段（跳过 script/style/注释与长对话正文容器）
  let cleanHtml = String(html || '');
  let prevHtml;
  do {
    prevHtml = cleanHtml;
    cleanHtml = cleanHtml
      .replace(/<!--[\s\S]*?-->/g, ' ')
      .replace(/<\s*script\b[^>]*>[\s\S]*?(?:<\/\s*script\b[^>]*>|$)/gi, ' ')
      .replace(/<\s*style\b[^>]*>[\s\S]*?(?:<\/\s*style\b[^>]*>|$)/gi, ' ')
      .replace(/<\s*title\b[^>]*>[\s\S]*?(?:<\/\s*title\b[^>]*>|$)/gi, ' ');
  } while (cleanHtml !== prevHtml);
  const skipTagStack = [];
  const skipTagSet = new Set(['code', 'pre', 'svg', 'textarea']);
  const skipTestIds = new Set([
    'user-message',
    'user-message-content',
    'planner-response-text',
    'ask-question-entry-readonly',
    'conversation-row-sidebar',
    'project-header',
    'breadcrumb-segment',
  ]);
  const tokenRe = /<([^>]+)>|([^<]+)/g;
  let m;
  while ((m = tokenRe.exec(cleanHtml))) {
    if (m[1]) {
      const rawTag = m[1].trim();
      if (rawTag.startsWith('!')) continue;
      const isClose = rawTag.startsWith('/');
      const nameMatch = /^\/?\s*([A-Za-z][A-Za-z0-9:-]*)/.exec(rawTag);
      const tag = nameMatch ? nameMatch[1].toLowerCase() : '';
      if (!tag) continue;
      if (isClose) {
        for (let i = skipTagStack.length - 1; i >= 0; i--) {
          if (skipTagStack[i] === tag) {
            skipTagStack.length = i;
            break;
          }
        }
      } else if (!rawTag.endsWith('/')) {
        const tidMatch = /\bdata-testid\s*=\s*["']([^"']+)["']/i.exec(rawTag);
        const shouldSkip = skipTagSet.has(tag) || /\bdata-ag-no-i18n\b/i.test(rawTag) || (tidMatch && skipTestIds.has(tidMatch[1]));
        if (shouldSkip) skipTagStack.push(tag);
      }
      continue;
    }
    if (skipTagStack.length > 0) continue;
    const text = decodeEntities(m[2]).replace(/\s+/g, ' ').trim();
    if (isUiTextCandidate(text)) textSet.add(text);
  }

  return {
    title: doc.title || '',
    testIdCounts,
    hasAgyShell: doc.querySelectorAll('.agy-shell').length > 0,
    hasAgyComposerFooter: doc.querySelectorAll('.agy-composer-footer').length > 0,
    sidecarIframes,
    uiCandidates: [...textSet].sort(),
  };
}

export function buildLiveHostDiffExpression() {
  return `(() => {
  const testIdCounts = Object.create(null);
  const tidEls = document.querySelectorAll('[data-testid]');
  for (let i = 0; i < tidEls.length; i++) {
    const id = String(tidEls[i].getAttribute('data-testid') || '').trim();
    if (!id) continue;
    testIdCounts[id] = (testIdCounts[id] || 0) + 1;
  }
  const sidecarIframes = [];
  const iframes = document.querySelectorAll('iframe[src^="plugin://"]');
  for (let i = 0; i < iframes.length; i++) {
    const f = iframes[i];
    sidecarIframes.push({
      src: String(f.getAttribute('src') || ''),
      testid: String(f.getAttribute('data-testid') || ''),
      title: String(f.getAttribute('title') || ''),
    });
  }
  const skipSel = '[data-ag-no-i18n], [data-ag-prism-ui], [data-ag-cs-ui], [data-testid="user-message"], [data-testid="planner-response-text"], [data-testid="ask-question-entry-readonly"], code, pre, .monaco-editor, .xterm';
  const uiSet = new Set();
  const addCand = (raw) => {
    const s = String(raw || '').replace(/\\s+/g, ' ').trim();
    if (!s || s.length < 2 || s.length > 96) return;
    if (!/[A-Za-z]/.test(s) || /[\\u4e00-\\u9fff]/.test(s)) return;
    if (/^(?:https?:\\/\\/|plugin:\\/\\/|file:\\/\\/|\\/)/i.test(s)) return;
    uiSet.add(s);
  };
  const chromeEls = document.querySelectorAll('button, [role="menuitem"], [role="tab"], [role="option"], [data-testid^="overview-panel-row-"], [data-testid="sidebar-navigation-items"] a, [data-testid="title-menu-bar-item"], .agy-composer-footer button, [data-testid="input-box-bottom-toolbar"] button');
  for (let i = 0; i < chromeEls.length; i++) {
    const el = chromeEls[i];
    if (el.closest && el.closest(skipSel)) continue;
    addCand(el.textContent);
    for (const attr of ['aria-label', 'title']) addCand(el.getAttribute(attr));
  }
  const attrEls = document.querySelectorAll('[placeholder], [aria-placeholder]');
  for (let i = 0; i < attrEls.length; i++) {
    const el = attrEls[i];
    if (el.closest && el.closest(skipSel)) continue;
    addCand(el.getAttribute('placeholder'));
    addCand(el.getAttribute('aria-placeholder'));
  }
  return {
    host: {
      title: String(document.title || ''),
      protocol: String((location && location.protocol) || ''),
      userAgent: typeof navigator !== 'undefined' ? String(navigator.userAgent || '') : '',
      prismVersion: document.documentElement ? String(document.documentElement.getAttribute('data-ag-prism') || '') : '',
    },
    testIdCounts,
    hasAgyShell: Boolean(document.querySelector('.agy-shell')),
    hasAgyComposerFooter: Boolean(document.querySelector('.agy-composer-footer')),
    sidecarIframes,
    uiCandidates: Array.from(uiSet).sort(),
  };
})()`;
}

function buildDiffReport(collected, meta, opts = {}) {
  const dict = loadHostI18nDictionary(opts.dictPath || DEFAULT_DICT_PATH);
  const { primaryTestIds, allKnownTestIds, contractPrimaryGroups } = extractKnownSelectorTestIds();
  const knownSet = new Set(allKnownTestIds);
  const observedIds = Object.keys(collected.testIdCounts || {}).sort();
  const observedSet = new Set(observedIds);

  let baselinePath = '';
  let baselineSet = null;
  const resolvedBaseline = opts.baselinePath !== undefined ? opts.baselinePath : DEFAULT_BASELINE_PATH;
  if (resolvedBaseline && fs.existsSync(path.resolve(resolvedBaseline))) {
    const absBase = path.resolve(resolvedBaseline);
    const relBase = path.relative(ROOT_DIR, absBase).replace(/\\/g, '/');
    if (relBase !== meta.snapshotPath) {
      baselinePath = relBase;
      const baseMeta = extractSnapshotMetadata(fs.readFileSync(absBase, 'utf8'));
      baselineSet = new Set(Object.keys(baseMeta.testIdCounts));
    }
  }

  const addedVsContracts = observedIds.filter((id) => !knownSet.has(id));
  const unusedPrimaryAliases = primaryTestIds.filter((id) => !observedSet.has(id));
  const missingPrimaryContracts = contractPrimaryGroups
    .filter((g) => {
      if (g.selector.includes('.agy-shell') && collected.hasAgyShell) return false;
      if (g.selector.includes('.agy-composer-footer') && collected.hasAgyComposerFooter) return false;
      return g.testIds.length > 0 && !g.testIds.some((id) => observedSet.has(id));
    })
    .map((g) => g.id);
  const addedVsBaseline = baselineSet ? observedIds.filter((id) => !baselineSet.has(id)) : [];
  const disappearedFromBaseline = baselineSet ? [...baselineSet].filter((id) => !observedSet.has(id)).sort() : [];

  const candidates = Array.isArray(collected.uiCandidates) ? collected.uiCandidates : [];
  const untranslated = [];
  let coveredCount = 0;
  for (const text of candidates) {
    if (isTextCoveredByDict(text, dict)) coveredCount += 1;
    else untranslated.push(text);
  }

  return {
    ...meta,
    baselinePath,
    testIds: {
      total: observedIds.length,
      counts: collected.testIdCounts || {},
      addedVsContracts,
      missingPrimaryContracts,
      unusedPrimaryAliases,
      addedVsBaseline,
      disappearedFromBaseline,
    },
    sidecarIframes: collected.sidecarIframes || [],
    uiTexts: {
      dictPath: dict.dictPath,
      totalCandidates: candidates.length,
      coveredCount,
      untranslatedCount: untranslated.length,
      untranslated,
    },
  };
}

export function collectSnapshotDiff(htmlPath, opts = {}) {
  const absPath = path.resolve(htmlPath);
  const html = fs.readFileSync(absPath, 'utf8');
  const collected = extractSnapshotMetadata(html);
  const relPath = path.relative(ROOT_DIR, absPath).replace(/\\/g, '/');
  return buildDiffReport(collected, {
    source: 'snapshot',
    snapshotPath: relPath,
    title: collected.title,
  }, opts);
}

function fetchLoopbackJson(port, urlPath, timeoutMs = 2500) {
  return new Promise((resolve) => {
    const req = http.get({ host: '127.0.0.1', port, path: urlPath, timeout: timeoutMs }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (c) => { body += c; });
      res.on('end', () => { try { resolve(JSON.parse(body)); } catch { resolve(null); } });
    });
    req.on('error', () => resolve(null));
    req.on('timeout', () => { req.destroy(); resolve(null); });
  });
}

export async function runLiveHostDiff(opts = {}) {
  const cdp = require(path.join(ROOT_DIR, 'cdp.js'));
  const port = opts.port || cdp.readPort();
  if (!port) throw new Error(`未发现本机 Antigravity CDP 调试端口（检查 ${cdp.PORT_FILE}）`);
  const versionInfo = await fetchLoopbackJson(port, '/json/version');
  const pages = await cdp.listPages(port);
  const eligible = pages.filter((p) => cdp.isEligibleTarget(p));
  if (!eligible.length) throw new Error(`端口 ${port} 未发现可探测的 Antigravity 主窗口`);
  const target = eligible[0];
  const session = await cdp.CdpSession.connect(target.webSocketDebuggerUrl);
  try {
    const collected = await session.evaluate(buildLiveHostDiffExpression(), false, 6000);
    return buildDiffReport(collected || {}, {
      source: 'live',
      port,
      targetTitle: target.title || '',
      browser: versionInfo?.Browser || '',
      userAgent: versionInfo?.['User-Agent'] || collected?.host?.userAgent || '',
      prismVersion: collected?.host?.prismVersion || '',
    }, opts);
  } finally {
    session.close();
  }
}

export function formatHostDiffReport(report) {
  const lines = [`=== Antigravity Host Diff Report (${report.source}) ===`];
  if (report.snapshotPath) lines.push(`Snapshot : ${report.snapshotPath} (${report.title || 'untitled'})`);
  if (report.browser || report.userAgent) lines.push(`Host     : ${report.browser || 'unknown'} | UA: ${report.userAgent || 'unknown'}`);
  if (report.baselinePath) lines.push(`Baseline : ${report.baselinePath}`);
  lines.push(`TestIDs  : total=${report.testIds.total}, addedVsContracts=${report.testIds.addedVsContracts.length}, missingPrimaryContracts=${report.testIds.missingPrimaryContracts.length}`);
  if (report.baselinePath) {
    lines.push(`BaselineΔ: added=${report.testIds.addedVsBaseline.length}, disappeared=${report.testIds.disappearedFromBaseline.length}`);
  }
  lines.push(`Sidecars : ${report.sidecarIframes.length} iframe[src^="plugin://"]`);
  lines.push(`UI Texts : ${report.uiTexts.coveredCount}/${report.uiTexts.totalCandidates} covered by ${report.uiTexts.dictPath}, untranslated=${report.uiTexts.untranslatedCount}`);
  lines.push('-'.repeat(86));
  if (report.testIds.addedVsContracts.length) {
    lines.push(`[+] New data-testid vs host-selectors.cjs (${report.testIds.addedVsContracts.length}): ${report.testIds.addedVsContracts.join(', ')}`);
  }
  if (report.testIds.missingPrimaryContracts.length) {
    lines.push(`[!] Unmatched primary contract testid (${report.testIds.missingPrimaryContracts.length}): ${report.testIds.missingPrimaryContracts.join(', ')}`);
  }
  if (report.testIds.unusedPrimaryAliases.length) {
    lines.push(`[~] Unused legacy primary aliases (${report.testIds.unusedPrimaryAliases.length}): ${report.testIds.unusedPrimaryAliases.join(', ')}`);
  }
  if (report.testIds.addedVsBaseline.length) {
    lines.push(`[+] New data-testid vs baseline (${report.testIds.addedVsBaseline.length}): ${report.testIds.addedVsBaseline.join(', ')}`);
  }
  if (report.testIds.disappearedFromBaseline.length) {
    lines.push(`[-] Disappeared data-testid vs baseline (${report.testIds.disappearedFromBaseline.length}): ${report.testIds.disappearedFromBaseline.join(', ')}`);
  }
  if (report.sidecarIframes.length) {
    for (const f of report.sidecarIframes) {
      lines.push(`[iframe] ${f.src}${f.testid ? ` (data-testid="${f.testid}")` : ''}`);
    }
  }
  if (report.uiTexts.untranslated.length) {
    lines.push(`[i18n] Untranslated UI candidates (${report.uiTexts.untranslated.length}):`);
    for (const t of report.uiTexts.untranslated.slice(0, 60)) {
      lines.push(`  - ${JSON.stringify(t)}`);
    }
    if (report.uiTexts.untranslated.length > 60) {
      lines.push(`  ... (${report.uiTexts.untranslated.length - 60} more)`);
    }
  }
  return lines.join('\n');
}

function printHelp() {
  console.log([
    '用法: node scripts/collect-host-diff.mjs [选项]',
    '',
    '模式（二选一）:',
    '  --snapshot <htmlPath>   离线扫描 HTML 快照（零网络、零浏览器）',
    '  --live                  连接本机 127.0.0.1 CDP 主窗口执行只读 Runtime.evaluate 采集',
    '',
    '可选参数:',
    '  --port <n>              指定 CDP 调试端口（默认读取 .cdp-port）',
    '  --baseline <htmlPath>   指定基线快照以计算新增/消失 testid（默认 workbench/compat-v237-fixture.html）',
    '  --dict <jsonPath>       指定 host-i18n 词典路径（默认 vendor/host-i18n/zh-CN.json）',
    '  --json                  输出 JSON 格式报告',
    '  -h, --help              显示此帮助信息',
  ].join('\n'));
}

function parseCliArgs(argv) {
  const args = { snapshot: '', live: false, json: false, help: false, port: 0, baseline: undefined, dict: '' };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--help' || a === '-h') args.help = true;
    else if (a === '--snapshot' && argv[i + 1]) args.snapshot = argv[++i];
    else if (a === '--live') args.live = true;
    else if (a === '--json') args.json = true;
    else if (a === '--port' && argv[i + 1]) args.port = Number(argv[++i]) || 0;
    else if (a === '--baseline' && argv[i + 1]) args.baseline = argv[++i];
    else if (a === '--dict' && argv[i + 1]) args.dict = argv[++i];
  }
  return args;
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(__filename)) {
  const args = parseCliArgs(process.argv.slice(2));
  if (args.help) {
    printHelp();
    process.exit(0);
  }
  if (!args.snapshot && !args.live) {
    printHelp();
    process.exit(1);
  }
  (async () => {
    const opts = { port: args.port, baselinePath: args.baseline, dictPath: args.dict || DEFAULT_DICT_PATH };
    const report = args.live ? await runLiveHostDiff(opts) : collectSnapshotDiff(args.snapshot, opts);
    console.log(args.json ? JSON.stringify(report, null, 2) : formatHostDiffReport(report));
  })().catch((err) => {
    console.error(`[compat:diff] ${err.message}`);
    process.exit(1);
  });
}
