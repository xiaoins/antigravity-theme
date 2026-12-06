import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { EventEmitter } from 'node:events';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(import.meta.dirname, '..');
const cdp = require(path.join(ROOT, 'cdp.js'));
const injectMod = require(path.join(ROOT, 'inject.js'));

function createVmWindow(setup = {}) {
  const byId = new Map();
  if (Array.isArray(setup.elementIds)) {
    for (const id of setup.elementIds) {
      byId.set(id, {
        id,
        removed: false,
        remove() {
          this.removed = true;
          byId.delete(id);
        },
      });
    }
  }
  const attrs = new Map();
  const doc = {
    documentElement: {
      removeAttribute(k) { attrs.delete(k); },
      setAttribute(k, v) { attrs.set(k, String(v)); },
      getAttribute(k) { return attrs.get(k) || null; },
    },
    getElementById(id) { return byId.get(id) || null; },
    querySelectorAll() { return []; },
  };
  const win = {
    document: doc,
    ...(setup.globals || {}),
  };
  win.window = win;
  win.globalThis = win;
  return { win, doc, byId };
}

function createVmSession(vmWin) {
  const evaluated = [];
  let closed = false;
  return {
    evaluated,
    get closed() { return closed; },
    async evaluate(expr) {
      evaluated.push(expr);
      if (typeof expr === 'string' && expr.startsWith('/*')) return { ok: true, version: 'test', status: 'ok' };
      return vm.runInNewContext(expr, vmWin);
    },
    async send() { return {}; },
    close() { closed = true; },
  };
}

function loadInjectOnceHarness({ config, session, cdpOverrides = {} }) {
  const injectSrc = fs.readFileSync(path.join(ROOT, 'inject.js'), 'utf8');
  const mockCdp = {
    ...cdp,
    readPort: () => 9222,
    listPages: async () => [{ id: 'w1', title: 'Antigravity', url: 'vscode-file://vscode-app/index.html', webSocketDebuggerUrl: 'ws://127.0.0.1:9222/page/1' }],
    isEligibleTarget: () => true,
    readConfig: () => ({ ...cdp.DEFAULT_CONFIG, ...config }),
    CdpSession: { connect: async () => session },
    buildInjectExpression: () => '/*MAIN_EXPR*/',
    buildSettingsChannelExpression: () => '',
    buildOmniClientExpression: () => '',
    buildSidebarStudioExpression: () => '',
    buildHostI18nExpression: () => '',
    buildInlineDiffInjectExpression: () => '',
    buildThoughtExpression: () => '/*THOUGHT_EXPR*/',
    THOUGHT_REMOVE_EXPRESSION: '/*THOUGHT_REMOVE_EXPR*/',
    MASCOT_REMOVE_EXPRESSION: '/*MASCOT_REMOVE_EXPR*/',
    PERIODIC_PICKER_REMOVE_EXPRESSION: '/*PERIODIC_PICKER_REMOVE_EXPR*/',
    ...cdpOverrides,
  };
  const mockProcess = new EventEmitter();
  mockProcess.argv = ['node', 'inject.js'];
  mockProcess.pid = 424242;
  mockProcess.platform = process.platform;
  mockProcess.env = process.env;
  mockProcess.kill = () => { throw new Error('ESRCH'); };
  mockProcess.exit = () => {};

  const modObj = { exports: {} };
  const sandboxRequire = (id) => {
    if (id === './cdp') return mockCdp;
    return require(id);
  };
  const fn = new Function('require', 'module', 'exports', '__dirname', '__filename', 'process', 'console', injectSrc);
  fn(sandboxRequire, modObj, modObj.exports, ROOT, path.join(ROOT, 'inject.js'), mockProcess, { log() {}, error() {} });
  return modObj.exports;
}

test('applyRuntimeChannelsOnce & injectOnce: 默认 classic+off 未曾挂载可选通道时跳过冗余 teardown Runtime.evaluate', async () => {
  const defaultOffCfg = {
    ...cdp.DEFAULT_CONFIG,
    userBubbleStyle: 'classic',
    permissionIconTone: 'off',
    projectPartitions: 'off',
    mascot: 'off',
    periodicModelPicker: 'off',
    thoughtTranslate: 'off',
  };

  // 1) Direct applyRuntimeChannelsOnce on clean window: 1 single read-only probe, 0 teardown evals
  const cleanEnv = createVmWindow();
  const cleanSession = createVmSession(cleanEnv.win);
  await injectMod._applyRuntimeChannelsOnce(cleanSession, cdp, defaultOffCfg, { noDiskCache: true });
  assert.equal(
    cleanSession.evaluated.includes(cdp.VISUAL_ACCENTS_REMOVE_EXPRESSION),
    false,
    'Unmounted window in classic+off must skip VISUAL_ACCENTS_REMOVE_EXPRESSION'
  );
  assert.equal(
    cleanSession.evaluated.includes(cdp.PROJECT_PARTITIONS_REMOVE_EXPRESSION),
    false,
    'Unmounted window with projectPartitions=off must skip PROJECT_PARTITIONS_REMOVE_EXPRESSION'
  );
  assert.equal(
    cleanSession.evaluated.filter((e) => e.includes('__probe:true')).length,
    1,
    'Disabled runtime channels must share a single read-only probe'
  );

  // 2) Full injectOnce on clean window: skips visualAccents/projectPartitions/mascot/periodicPicker teardowns, preserves THOUGHT_REMOVE_EXPRESSION
  const onceEnv = createVmWindow();
  const onceSession = createVmSession(onceEnv.win);
  const harness = loadInjectOnceHarness({ config: defaultOffCfg, session: onceSession });
  await harness.injectOnce();

  assert.equal(onceSession.evaluated.includes(cdp.VISUAL_ACCENTS_REMOVE_EXPRESSION), false);
  assert.equal(onceSession.evaluated.includes(cdp.PROJECT_PARTITIONS_REMOVE_EXPRESSION), false);
  assert.equal(onceSession.evaluated.includes('/*MASCOT_REMOVE_EXPR*/'), false, 'Unmounted mascot must skip MASCOT_REMOVE_EXPRESSION');
  assert.equal(onceSession.evaluated.includes('/*PERIODIC_PICKER_REMOVE_EXPR*/'), false, 'Unmounted periodicPicker must skip PERIODIC_PICKER_REMOVE_EXPRESSION');
  assert.equal(onceSession.evaluated.includes('/*THOUGHT_REMOVE_EXPR*/'), true, 'Channel 5 THOUGHT_REMOVE_EXPRESSION must remain preserved in injectOnce');
  assert.equal(onceSession.closed, true);
});

test('applyRuntimeChannelsOnce & injectOnce: 已挂载 visualAccents / projectPartitions / mascot 切回 classic+off 必执行完整 teardown', async () => {
  const defaultOffCfg = {
    ...cdp.DEFAULT_CONFIG,
    userBubbleStyle: 'classic',
    permissionIconTone: 'off',
    projectPartitions: 'off',
    mascot: 'off',
    periodicModelPicker: 'off',
  };

  // Case A: __agPrismVisualAccents + __agPrismProjectPartitions mounted as globals
  let vaDestroyed = 0;
  let ppDestroyed = 0;
  const envA = createVmWindow({
    globals: {
      __agPrismVisualAccents: { destroy() { vaDestroyed += 1; } },
      __agPrismProjectPartitions: { destroy() { ppDestroyed += 1; } },
    },
    elementIds: ['ag-prism-visual-accents-css', 'ag-prism-project-partitions-css'],
  });
  const sessA = createVmSession(envA.win);
  await injectMod._applyRuntimeChannelsOnce(sessA, cdp, defaultOffCfg, { noDiskCache: true });
  assert.equal(sessA.evaluated.includes(cdp.VISUAL_ACCENTS_REMOVE_EXPRESSION), true, 'Mounted visualAccents must execute teardown when returning to classic+off');
  assert.equal(sessA.evaluated.includes(cdp.PROJECT_PARTITIONS_REMOVE_EXPRESSION), true, 'Mounted projectPartitions must execute teardown when off');
  assert.equal(vaDestroyed, 1);
  assert.equal(ppDestroyed, 1);
  assert.equal(envA.win.__agPrismVisualAccents, undefined);
  assert.equal(envA.win.__agPrismProjectPartitions, undefined);
  assert.equal(envA.doc.getElementById('ag-prism-visual-accents-css'), null);
  assert.equal(envA.doc.getElementById('ag-prism-project-partitions-css'), null);

  // Case B: Only CSS element #ag-prism-visual-accents-css residue (no global) still triggers teardown
  const envB = createVmWindow({ elementIds: ['ag-prism-visual-accents-css'] });
  const sessB = createVmSession(envB.win);
  await injectMod._applyRuntimeChannelsOnce(sessB, cdp, defaultOffCfg, { noDiskCache: true });
  assert.equal(sessB.evaluated.includes(cdp.VISUAL_ACCENTS_REMOVE_EXPRESSION), true, 'Residual #ag-prism-visual-accents-css must trigger teardown');
  assert.equal(envB.doc.getElementById('ag-prism-visual-accents-css'), null);

  // Case C: injectOnce with mounted mascot & periodicPicker stub runs their teardowns
  const envC = createVmWindow({
    globals: {
      __agDualMascotRig: { dispose() {} },
      __agPrismPeriodicStub: { getStatus: () => ({ status: 'ok' }) },
    },
  });
  const sessC = createVmSession(envC.win);
  const harness = loadInjectOnceHarness({ config: defaultOffCfg, session: sessC });
  await harness.injectOnce();
  assert.equal(sessC.evaluated.includes('/*MASCOT_REMOVE_EXPR*/'), true, 'Mounted mascot must run MASCOT_REMOVE_EXPRESSION when turned off');
  assert.equal(sessC.evaluated.includes('/*PERIODIC_PICKER_REMOVE_EXPR*/'), true, 'Mounted periodicPicker stub must run PERIODIC_PICKER_REMOVE_EXPRESSION when turned off');
});

test('broadcastFastConfigRefresh: hostLocalization=off 未挂载跳过 hostI18nRemoveExpression，从 on 切 off 必执行清理', async () => {
  let cfg = {
    ...cdp.DEFAULT_CONFIG,
    omniModule: 'off',
    sidebarStudio: 'off',
    hostLocalization: 'off',
    thoughtTranslate: 'off',
    periodicModelPicker: 'off',
    mascot: 'off',
  };
  let refreshRefreshed = true;
  const evals = [];
  const sends = [];
  const entry = {
    session: {
      closed: false,
      async evaluate(code) {
        evals.push(code);
        if (code === '__REF__') return { refreshed: refreshRefreshed };
        return { ok: true, status: 'ok' };
      },
      async send(method, params) {
        sends.push({ method, params });
        if (method === 'Page.addScriptToEvaluateOnNewDocument') return { identifier: `id:${params.source}` };
        return {};
      },
    },
    scriptId: 'id:__MAIN__',
    hostI18nScriptId: null,
    hostI18nMounted: false,
    pendingAckEpoch: 0,
  };

  const broadcast = injectMod._createFastConfigRefreshBroadcaster({
    attached: new Map([['w1', entry]]),
    readConfig: () => cfg,
    buildInjectExpression: () => '__MAIN__',
    buildConfigRefreshExpression: () => '__REF__',
    shouldEnableHostI18n: (c) => c.hostLocalization !== 'off',
    buildHostI18nExpression: () => '__HOST_I18N__',
    hostI18nRemoveExpression: '__HOST_I18N_REMOVE__',
    getThoughtHooks: () => ({ shouldEnable: () => false, buildExpression: () => '', removeExpression: '' }),
    getInlineDiffHooks: () => ({ buildExpression: () => '', removeExpression: '' }),
    shouldEnablePeriodicPicker: () => false,
    periodicPickerRemoveExpression: '',
    shouldEnableMascot: () => false,
    mascotRemoveExpression: '',
    getRuntimeChannelCdp: () => cdp,
  });

  // 1) Never mounted + hostLocalization='off' (fast refresh path) -> skips __HOST_I18N_REMOVE__
  await broadcast();
  assert.equal(evals.includes('__HOST_I18N_REMOVE__'), false, 'Fast refresh must skip hostI18nRemoveExpression when never mounted');
  assert.equal(entry.hostI18nMounted, false);
  assert.equal(entry.hostI18nScriptId, null);

  // 2) Never mounted + hostLocalization='off' (fallback full inject path) -> also skips __HOST_I18N_REMOVE__
  evals.length = 0;
  refreshRefreshed = false;
  await broadcast();
  assert.equal(evals.includes('__HOST_I18N_REMOVE__'), false, 'Fallback full inject must skip hostI18nRemoveExpression when never mounted');
  assert.equal(entry.hostI18nMounted, false);

  // 3) Toggle hostLocalization='on' -> mounts & sets hostI18nMounted=true + hostI18nScriptId
  evals.length = 0;
  refreshRefreshed = true;
  cfg = { ...cfg, hostLocalization: 'on' };
  await broadcast();
  assert.equal(evals.includes('__HOST_I18N__'), true);
  assert.equal(entry.hostI18nMounted, true);
  assert.equal(entry.hostI18nScriptId, 'id:__HOST_I18N__');

  // 4) Toggle back to hostLocalization='off' -> MUST execute __HOST_I18N_REMOVE__ & clear state
  evals.length = 0;
  sends.length = 0;
  cfg = { ...cfg, hostLocalization: 'off' };
  await broadcast();
  assert.equal(evals.includes('__HOST_I18N_REMOVE__'), true, 'Turning hostLocalization from on -> off must execute hostI18nRemoveExpression');
  assert.equal(entry.hostI18nMounted, false);
  assert.equal(entry.hostI18nScriptId, null);
  assert.equal(
    sends.some((s) => s.method === 'Page.removeScriptToEvaluateOnNewDocument' && s.params.identifier === 'id:__HOST_I18N__'),
    true
  );

  // 5) Subsequent broadcast while still off -> 0 redundant __HOST_I18N_REMOVE__
  evals.length = 0;
  await broadcast();
  assert.equal(evals.includes('__HOST_I18N_REMOVE__'), false, 'Subsequent off refresh after teardown must skip hostI18nRemoveExpression');
});

test('applyRuntimeChannelsOnce 探针异常保守清理 & broadcastFastConfigRefresh 接管已注入窗口并受 skippedStale 保护', async () => {
  const defaultOffCfg = {
    ...cdp.DEFAULT_CONFIG,
    userBubbleStyle: 'classic',
    permissionIconTone: 'off',
    projectPartitions: 'off',
    mascot: 'off',
    periodicModelPicker: 'off',
    thoughtTranslate: 'off',
  };

  // 1) Probe failure in applyRuntimeChannelsOnce must defensively run teardown for mountGlobal channels
  const failEvals = [];
  const failSess = {
    async evaluate(expr) {
      failEvals.push(expr);
      if (typeof expr === 'string' && expr.includes('__probe:true')) throw new Error('probe timeout');
      return { ok: true };
    },
  };
  await injectMod._applyRuntimeChannelsOnce(failSess, cdp, defaultOffCfg, { noDiskCache: true });
  assert.equal(failEvals.includes(cdp.VISUAL_ACCENTS_REMOVE_EXPRESSION), true, 'Failed probe must defensively run visualAccents teardown');

  // 2) Takeover of window that already had visualAccents mounted by prior injectOnce:
  //    fresh watch entry has mounted=false, scriptId=null, docGen=0, probedDocGen=-1
  const vmEnv = createVmWindow({
    globals: { __agPrismVisualAccents: { destroy() {} } },
    elementIds: ['ag-prism-visual-accents-css'],
  });
  const evals = [];
  const sends = [];
  const entry = {
    session: {
      closed: false,
      async evaluate(code) {
        evals.push(code);
        if (code === '__REF__') return { refreshed: true, skippedStale: false };
        return vm.runInNewContext(code, vmEnv.win);
      },
      async send(method, params) {
        sends.push({ method, params });
        return {};
      },
    },
    scriptId: 'id:__MAIN__',
    hostI18nScriptId: null,
    hostI18nMounted: false,
    periodicPickerScriptId: null,
    periodicPickerMounted: false,
    mascotScriptId: null,
    mascotMounted: false,
    projectPartitionsScriptId: null,
    projectPartitionsMounted: false,
    visualAccentsScriptId: null,
    visualAccentsMounted: false,
    probedDocGen: -1,
    docGen: 0,
    pendingAckEpoch: 0,
  };
  const broadcast = injectMod._createFastConfigRefreshBroadcaster({
    attached: new Map([['w2', entry]]),
    readConfig: () => defaultOffCfg,
    buildInjectExpression: () => '__MAIN__',
    buildConfigRefreshExpression: () => '__REF__',
    shouldEnableHostI18n: () => false,
    buildHostI18nExpression: () => '',
    hostI18nRemoveExpression: '',
    getThoughtHooks: () => ({ shouldEnable: () => false, buildExpression: () => '', removeExpression: '' }),
    getInlineDiffHooks: () => ({ buildExpression: () => '', removeExpression: '' }),
    shouldEnablePeriodicPicker: () => false,
    periodicPickerRemoveExpression: '',
    shouldEnableMascot: () => false,
    mascotRemoveExpression: '',
    getRuntimeChannelCdp: () => cdp,
  });
  await broadcast();
  assert.equal(evals.includes(cdp.VISUAL_ACCENTS_REMOVE_EXPRESSION), true, 'Takeover watch tick must probe and clean prior injectOnce visualAccents');
  assert.equal(vmEnv.win.__agPrismVisualAccents, undefined);
  assert.equal(entry.probedDocGen, 0);

  // Subsequent tick on clean same docGen skips both probe & teardown
  evals.length = 0;
  await broadcast();
  assert.equal(evals.some((e) => e.includes('__probe:true')), false, 'Clean docGen must not re-probe');
  assert.equal(evals.includes(cdp.VISUAL_ACCENTS_REMOVE_EXPRESSION), false, 'Clean docGen must not re-run teardown');

  // skippedStale tick must NOT call addScriptToEvaluateOnNewDocument
  sends.length = 0;
  entry.session.evaluate = async (code) => (code === '__REF__' ? { refreshed: true, skippedStale: true } : { ok: true });
  await broadcast();
  assert.equal(sends.some((s) => s.method === 'Page.addScriptToEvaluateOnNewDocument'), false, 'skippedStale must skip syncing future-doc scripts');
});
