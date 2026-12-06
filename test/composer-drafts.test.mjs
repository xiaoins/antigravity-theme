// Ch25 composerDrafts 域回归：关态三零、原子存储与安全边界、客户端状态机、RPC 与卸载清理
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(import.meta.dirname, '..');
const cdp = require(path.join(ROOT, 'cdp.js'));
const client = require(path.join(ROOT, 'vendor', 'composer-drafts', 'composer-drafts-client.js'));
const { PURGE_DATA_FILES } = await import('../src/platform/install-manifest.cjs');
const {
  ComposerDraftsStore,
  DRAFTS_STORE_FILENAME,
  DRAFTS_MAX_CHARS,
  DRAFTS_MAX_ENTRIES,
  DRAFTS_MAX_FILE_BYTES,
} = await import('../src/daemon/composer-drafts-store.mjs');
const { handleComposerDraftsBinding } = await import('../src/daemon/composer-drafts-rpc.mjs');
const { ChannelOrchestrator } = await import('../src/daemon/channel-orchestrator.mjs');
const { handleDockActions } = await import('../src/daemon/prism-dock-actions.mjs');

function makeTmpDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function readRaw(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

async function canSymlink(dir) {
  const target = path.join(dir, 'symlink-target.txt');
  const link = path.join(dir, 'symlink-probe.txt');
  try {
    fs.writeFileSync(target, 'x', 'utf8');
    fs.symlinkSync(target, link, 'file');
    fs.unlinkSync(link);
    fs.unlinkSync(target);
    return true;
  } catch {
    try { fs.unlinkSync(target); } catch {}
    return false;
  }
}

test('1. Off-state is strictly three-zero and Ch25 registers in CHANNEL_REGISTRY', () => {
  const offCfg = { ...cdp.DEFAULT_CONFIG, composerDrafts: 'off' };
  assert.equal(cdp.shouldEnableComposerDrafts(offCfg), false);
  assert.equal(cdp.buildComposerDraftsChannel(offCfg), '');
  assert.equal(cdp.CHANNEL_REGISTRY.length, 26);
  const offRow = cdp.getChannelBudgetReport(offCfg, { noDiskCache: true }).channels.find((c) => c.id === 'composerDrafts');
  assert.ok(offRow);
  assert.equal(offRow.enabled, false);
  assert.equal(offRow.bytes, 0);

  const onCfg = { ...cdp.DEFAULT_CONFIG, composerDrafts: 'on' };
  assert.equal(cdp.shouldEnableComposerDrafts(onCfg), true);
  const expr = cdp.buildComposerDraftsChannel(onCfg, { noDiskCache: true });
  const bytes = Buffer.byteLength(expr, 'utf8');
  assert.ok(bytes > 0 && bytes <= 32768, `Ch25 build must fit budget, got ${bytes} B`);
  assert.ok(expr.includes('__agPrismComposerDrafts'));
});

test('2. ComposerDraftsStore: atomic 0o600 write, prototype-pollution filtering, symlink rejection and purge', async (t) => {
  const dir = makeTmpDir('prism-drafts-store-');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, DRAFTS_STORE_FILENAME);
  const store = new ComposerDraftsStore({ filePath: file });

  store.upsert('c:1', 'hello', 1000);
  const raw = readRaw(file);
  assert.equal(raw.version, 1);
  assert.equal(raw.entries['c:1'].text, 'hello');
  assert.equal(raw.entries['c:1'].updatedAt, 1000);
  if (process.platform !== 'win32') {
    assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  }

  // 原型污染键在读取时被完全过滤，且不会污染 Object.prototype
  fs.writeFileSync(file, JSON.stringify({
    version: 1,
    entries: {
      __proto__: { text: 'evil', updatedAt: 1 },
      constructor: { text: 'evil', updatedAt: 1 },
      prototype: { text: 'evil', updatedAt: 1 },
      'c:1': { text: 'safe', updatedAt: 2 },
    },
  }), 'utf8');
  const loaded = store.load('c:1');
  assert.equal(loaded.text, 'safe');
  assert.equal(Object.prototype.hasOwnProperty.call(store.entries, '__proto__'), false);
  assert.equal(Object.prototype.hasOwnProperty.call(store.entries, 'constructor'), false);
  assert.equal(Object.prototype.hasOwnProperty.call(store.entries, 'prototype'), false);
  assert.equal({}.text, undefined);

  assert.deepEqual(store.upsert('', 'x'), { ok: false, error: 'invalid_scope_key' });
  assert.deepEqual(store.load('bad key with spaces'), { ok: false, error: 'invalid_scope_key', text: '', found: false });
});

test('3. ComposerDraftsStore truncates > 32768 chars and evicts oldest beyond 80 entries / 1 MiB', async (t) => {
  const dir = makeTmpDir('prism-drafts-limits-');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const store = new ComposerDraftsStore({ filePath: path.join(dir, DRAFTS_STORE_FILENAME) });

  store.upsert('c:big', 'x'.repeat(40000), 1);
  assert.equal(store.load('c:big').text.length, DRAFTS_MAX_CHARS);

  for (let i = 0; i < 90; i++) store.upsert(`c:${i}`, `draft-${i}`, 1000 + i);
  const raw = readRaw(path.join(dir, DRAFTS_STORE_FILENAME));
  const keys = Object.keys(raw.entries);
  assert.ok(keys.length <= DRAFTS_MAX_ENTRIES, `entries must stay <= ${DRAFTS_MAX_ENTRIES}`);
  assert.equal(keys.length, DRAFTS_MAX_ENTRIES);
  assert.equal(Object.prototype.hasOwnProperty.call(raw.entries, 'c:0'), false, 'oldest entry must be evicted first');
  assert.ok(Object.prototype.hasOwnProperty.call(raw.entries, 'c:89'), 'newest entry must be kept');

  const sizeDir = makeTmpDir('prism-drafts-bytes-');
  t.after(() => fs.rmSync(sizeDir, { recursive: true, force: true }));
  const file2 = path.join(sizeDir, DRAFTS_STORE_FILENAME);
  const store2 = new ComposerDraftsStore({ filePath: file2 });
  for (let i = 0; i < 45; i++) store2.upsert(`c:${i}`, 'y'.repeat(DRAFTS_MAX_CHARS), 2000 + i);
  assert.ok(fs.statSync(file2).size <= DRAFTS_MAX_FILE_BYTES, 'serialized file must stay <= 1 MiB');
  const raw2 = readRaw(file2);
  assert.ok(Object.keys(raw2.entries).length <= DRAFTS_MAX_ENTRIES);
});

test('4. Multi-window writes merge on disk instead of clobbering other scope keys', async (t) => {
  const dir = makeTmpDir('prism-drafts-multi-');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, DRAFTS_STORE_FILENAME);
  const winA = new ComposerDraftsStore({ filePath: file });
  const winB = new ComposerDraftsStore({ filePath: file });

  winA.upsert('c:1', 'typed in A', 100);
  winB.upsert('home:projA', 'typed in B', 200);

  assert.equal(new ComposerDraftsStore({ filePath: file }).load('c:1').text, 'typed in A');
  assert.equal(winA.load('home:projA').text, 'typed in B');
  assert.equal(winB.load('c:1').text, 'typed in A');

  winB.delete('c:1');
  assert.equal(new ComposerDraftsStore({ filePath: file }).load('home:projA').text, 'typed in B');
});

test('5. Symlink attacks are refused on read, write and purge without following links', async (t) => {
  const dir = makeTmpDir('prism-drafts-link-');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  if (!(await canSymlink(dir))) {
    t.skip('symlink creation not permitted on this platform');
    return;
  }
  const target = path.join(dir, 'target.json');
  fs.writeFileSync(target, JSON.stringify({ version: 1, entries: {} }), 'utf8');
  const link = path.join(dir, DRAFTS_STORE_FILENAME);
  fs.symlinkSync(target, link, 'file');
  const store = new ComposerDraftsStore({ filePath: link });

  assert.throws(() => store.load('c:1'), /symbolic link|non-regular/i);
  assert.throws(() => store.upsert('c:1', 'x'), /symbolic link|non-regular/i);
  assert.throws(() => store.purgeDraftsSync(), /symbolic link|non-regular/i);
  assert.equal(fs.existsSync(target), true, 'symlink target must never be deleted');

  const dirLink = path.join(dir, 'linked-dir');
  fs.mkdirSync(path.join(dir, 'real-dir'));
  fs.symlinkSync(path.join(dir, 'real-dir'), dirLink, 'dir');
  const nested = new ComposerDraftsStore({ filePath: path.join(dirLink, DRAFTS_STORE_FILENAME) });
  assert.throws(() => nested.upsert('c:1', 'x'), /symbolic link|non-directory/i);
});

test('6. Client ignores /btw panels, dialogs and unstable scope keys', async () => {
  const env = createFakeEnv({ excludedEditor: true });
  const runtime = client.createRuntime({ window: env.win, document: env.doc, call: env.call, config: { composerDrafts: 'on' } });
  assert.equal(env.actions.length, 0, 'excluded /btw editor must never be read');

  const env2 = createFakeEnv({ pathname: '/home', search: '' });
  const runtime2 = client.createRuntime({ window: env2.win, document: env2.doc, call: env2.call, config: { composerDrafts: 'on' } });
  assert.equal(client.resolveDraftScopeKey(env2.doc, env2.win, env2.root, env2.editor), '');
  env2.typeInto('orphan text');
  await wait(320);
  assert.equal(env2.actions.filter((a) => a.action === 'drafts-upsert').length, 0, 'no stable scopeKey must not persist');

  runtime.destroy();
  runtime2.destroy();
});

test('7. Client debounces upsert/delete, flushes on submit, and discards late loads', async () => {
  const env = createFakeEnv({ pathname: '/c/abc' });
  const origPush = env.win.history.pushState;
  const runtime = client.createRuntime({ window: env.win, document: env.doc, call: env.call, config: { composerDrafts: 'on' } });
  await flushMicrotasks();
  const initialLoad = env.takeLoad('c:abc');
  assert.ok(initialLoad, 'initial drafts-load fires for resolved scope');
  initialLoad.resolve({ ok: true, text: '', found: false });
  await flushMicrotasks();

  env.typeInto('hello composer');
  await wait(320);
  const upsert = env.actions.filter((a) => a.action === 'drafts-upsert').pop();
  assert.ok(upsert, 'input debounce must send drafts-upsert');
  assert.equal(upsert.payload.scopeKey, 'c:abc');
  assert.equal(upsert.payload.text, 'hello composer');

  env.typeInto('');
  await wait(320);
  const del = env.actions.filter((a) => a.action === 'drafts-delete').pop();
  assert.ok(del, 'clearing the editor must send drafts-delete');
  assert.equal(del.payload.scopeKey, 'c:abc');

  // P1-3: preventDefault / isComposing 绝不误删草稿
  env.typeInto('send me');
  env.editor.dispatchEvent(fakeEvent('keydown', { key: 'Enter', shiftKey: false, defaultPrevented: true, target: env.editor }));
  env.editor.dispatchEvent(fakeEvent('keydown', { key: 'Enter', shiftKey: false, isComposing: true, target: env.editor }));
  await flushMicrotasks();
  await wait(50);
  assert.equal(env.actions.filter((a) => a.action === 'drafts-delete').length, 1, 'preventDefault or composing Enter must NOT delete draft');

  env.editor.dispatchEvent(fakeEvent('keydown', { key: 'Enter', shiftKey: false, target: env.editor }));
  env.editor.value = '';
  await flushMicrotasks();
  await wait(50);
  const submitDel = env.actions.filter((a) => a.action === 'drafts-delete').pop();
  assert.equal(submitDel.payload.scopeKey, 'c:abc', 'confirmed Enter submit + cleared editor must delete the draft');

  // 迟到的 drafts-load 在已切换 scope 后必须丢弃（不覆盖新会话输入框）
  env.editor.value = '';
  env.win.location.pathname = '/c/abc2';
  runtime.refreshTarget();
  await flushMicrotasks();
  const staleLoad = env.takeLoad('c:abc2');
  env.win.location.pathname = '/c/xyz';
  runtime.refreshTarget();
  await flushMicrotasks();
  const nextLoad = env.takeLoad('c:xyz');
  assert.ok(staleLoad, 'first conversation switch must trigger drafts-load');
  assert.ok(nextLoad, 'second conversation switch must trigger drafts-load for the new conversation');
  staleLoad.resolve({ ok: true, text: 'STALE DRAFT' });
  await flushMicrotasks();
  assert.equal(env.editor.value, '', 'late load after scope switch must not overwrite the editor');

  // 用户已键入时，迟到的加载同样不得覆盖
  env.editor.value = 'user typed';
  nextLoad.resolve({ ok: true, text: 'STALE AGAIN' });
  await flushMicrotasks();
  assert.equal(env.editor.value, 'user typed');

  // P1-1 / P1-5: 防抖尚未触发时快速切对话且 React 清空同一 editor：旧会话必须提交冻结快照 c:xyz，绝不误用新 URL c:next-conv
  env.typeInto('pending before fast switch');
  env.win.location.pathname = '/c/next-conv';
  env.editor.value = '';
  runtime.refreshTarget();
  await flushMicrotasks();
  const flushedPrev = env.actions.filter((a) => a.action === 'drafts-upsert' && a.payload.scopeKey === 'c:xyz').pop();
  assert.ok(flushedPrev && flushedPrev.payload.text === 'pending before fast switch', 'fast scope switch must flush frozen previous draft under old scopeKey');
  assert.equal(env.actions.some((a) => a.action === 'drafts-upsert' && a.payload.scopeKey === 'c:next-conv'), false, 'new scope must not receive old draft');

  // 首页 ?project= 推导 home:<id>
  env.win.location.pathname = '/';
  env.win.location.search = '?project=ws-alpha';
  assert.equal(client.resolveDraftScopeKey(env.doc, env.win, env.root, env.editor), 'home:ws-alpha');

  runtime.destroy();
  assert.equal(runtime.getDebugState().destroyed, true);
  assert.equal(env.win.history.pushState, origPush, 'destroy must restore history.pushState hooks');
  env.typeInto('after destroy');
  await wait(320);
  const before = env.actions.length;
  env.editor.dispatchEvent(fakeEvent('input', { target: env.editor }));
  await wait(320);
  assert.equal(env.actions.length, before, 'destroy must unbind all listeners');
});

test('7b. P1-2/P1-4/P1-6/P1-8/P2-B: split-pane isolation, untouched blur safety, multiline & focus preservation, retryPendingLoad and RPC retry', async () => {
  // P1-4: 未加载完成或未编辑的空框 blur / pagehide 绝不发 delete
  {
    const env = createFakeEnv({ pathname: '/c/clean-box' });
    const rt = client.createRuntime({ window: env.win, document: env.doc, call: env.call, config: { composerDrafts: 'on' } });
    await flushMicrotasks();
    env.editor.dispatchEvent(fakeEvent('blur', { target: env.editor }));
    env.win.dispatchEvent('pagehide');
    await flushMicrotasks();
    assert.equal(env.actions.filter((a) => a.action === 'drafts-delete').length, 0, 'untouched empty box must never emit drafts-delete');
    rt.destroy();
  }

  // P1-2: 分屏多输入框按局部 pane cascadeId 隔离；无局部 ID 时绝不用 URL 兜底
  {
    const docHandlers = new Map();
    const winHandlers = new Map();
    const mkBox = (cid) => {
      const edH = new Map();
      const pane = {
        closest: () => null,
        getAttribute: (k) => (k === 'data-cascade-id' ? cid : null),
        querySelectorAll: () => [],
      };
      const ed = {
        tagName: 'TEXTAREA',
        value: '',
        hidden: false,
        isConnected: true,
        style: {},
        closest: (sel) => (String(sel).includes('conversation-view') ? pane : null),
        getAttribute: () => null,
        contains: (n) => n === ed,
        addEventListener(t, fn) { (edH.get(t) || edH.set(t, []).get(t)).push(fn); },
        removeEventListener(t, fn) { const a = edH.get(t) || []; const i = a.indexOf(fn); if (i >= 0) a.splice(i, 1); },
        dispatchEvent(ev) { for (const fn of [...(edH.get(ev.type) || [])]) fn(ev); return true; },
      };
      const box = {
        tagName: 'DIV',
        hidden: false,
        isConnected: true,
        style: {},
        closest: (sel) => (String(sel).includes('conversation-view') ? pane : null),
        getAttribute: () => null,
        querySelectorAll: () => [ed],
        addEventListener() {},
        removeEventListener() {},
      };
      return { box, ed };
    };
    const p1 = mkBox('pane-1');
    const p2 = mkBox('pane-2');
    const pAmbiguous = mkBox('');
    const doc = {
      hidden: false,
      visibilityState: 'visible',
      documentElement: { isConnected: true },
      addEventListener(t, fn) { (docHandlers.get(t) || docHandlers.set(t, []).get(t)).push(fn); },
      removeEventListener() {},
      querySelectorAll: (sel) => (String(sel).includes('agent-input-box') ? [p1.box, p2.box, pAmbiguous.box] : []),
      querySelector: () => null,
    };
    const win = {
      location: { pathname: '/c/url-only', search: '', hash: '' },
      document: doc,
      history: { pushState() {}, replaceState() {} },
      Event: function E(t, i) { return fakeEvent(t, i || {}); },
      addEventListener(t, fn) { (winHandlers.get(t) || winHandlers.set(t, []).get(t)).push(fn); },
      removeEventListener() {},
    };
    const calls = [];
    const rt = client.createRuntime({
      window: win,
      document: doc,
      call: (action, payload) => { calls.push({ action, payload }); return Promise.resolve({ ok: true, text: '' }); },
      config: { composerDrafts: 'on' },
    });
    await flushMicrotasks();
    const loads = calls.filter((c) => c.action === 'drafts-load').map((c) => c.payload.scopeKey);
    assert.deepEqual(loads, ['c:pane-1', 'c:pane-2'], 'split panes must resolve independent cascadeIds and skip ambiguous box');
    p2.ed.value = 'in pane 2';
    p2.ed.dispatchEvent(fakeEvent('input', { target: p2.ed }));
    p2.ed.dispatchEvent(fakeEvent('blur', { target: p2.ed }));
    await flushMicrotasks();
    const up = calls.find((c) => c.action === 'drafts-upsert');
    assert.equal(up?.payload?.scopeKey, 'c:pane-2');
    assert.equal(up?.payload?.text, 'in pane 2');
    rt.destroy();
  }

  // P1-6 & P1-8 & P2-B: contenteditable 多行保留、不抢焦点、失败后 retryPendingLoad 重试以及 RPC 失败保留 dirty 重试
  {
    const otherFocused = { focusCalls: 0, focus() { this.focusCalls += 1; } };
    const mkLine = (txt) => ({
      nodeType: 1,
      tagName: 'P',
      childNodes: txt === '' ? [{ nodeType: 1, tagName: 'BR', childNodes: [] }] : [{ nodeType: 3, textContent: txt }],
    });
    const ceEd = {
      tagName: 'DIV',
      hidden: false,
      isConnected: true,
      style: {},
      childNodes: [mkLine('line 1'), mkLine(''), mkLine('line 3')],
      textContent: 'line 1line 3',
      firstChild: null,
      closest: () => null,
      getAttribute: () => null,
      contains: () => false,
      appendChild(n) { this.childNodes.push(n); this.firstChild = this.childNodes[0] || null; return n; },
      removeChild(n) { const i = this.childNodes.indexOf(n); if (i >= 0) this.childNodes.splice(i, 1); this.firstChild = this.childNodes[0] || null; return n; },
      addEventListener() {},
      removeEventListener() {},
      dispatchEvent() { return true; },
      focus() { throw new Error('must not steal focus when another element is active'); },
    };
    ceEd.firstChild = ceEd.childNodes[0];
    assert.equal(client.readEditorPlainText(ceEd), 'line 1\n\nline 3');

    const fakeDoc = {
      activeElement: otherFocused,
      body: {},
      documentElement: {},
      createElement: (tag) => ({ nodeType: 1, tagName: tag.toUpperCase(), childNodes: [], appendChild(n) { this.childNodes.push(n); return n; } }),
      createTextNode: (t) => ({ nodeType: 3, textContent: t }),
      execCommand: () => { throw new Error('must not invoke execCommand when another element is focused'); },
    };
    ceEd.childNodes = [];
    ceEd.firstChild = null;
    assert.equal(client.writeEditorPlainText({}, fakeDoc, ceEd, 'row A\n\nrow C'), true);
    assert.equal(client.readEditorPlainText(ceEd), 'row A\n\nrow C');
    assert.equal(fakeDoc.activeElement, otherFocused);

    // P1-8 + P2-B: 首笔 load 被拒绝后保留 failed 状态，retryPendingLoad 成功恢复；保存失败后保留 dirty 并于下次 blur 重试成功
    const env = createFakeEnv({ pathname: '/c/retry-scope' });
    let failLoad = true;
    let failUpsert = true;
    const rt = client.createRuntime({
      window: env.win,
      document: env.doc,
      call: (action, payload) => {
        env.actions.push({ action, payload });
        if (action === 'drafts-load') {
          if (failLoad) return Promise.resolve({ ok: false, error: 'untrusted' });
          return Promise.resolve({ ok: true, text: 'recovered draft' });
        }
        if (action === 'drafts-upsert' && failUpsert) {
          return Promise.resolve({ ok: false, error: 'transient_io' });
        }
        return Promise.resolve({ ok: true });
      },
      config: { composerDrafts: 'on' },
    });
    await flushMicrotasks();
    assert.equal(env.editor.value, '', 'failed initial load leaves editor empty');
    failLoad = false;
    rt.retryPendingLoad();
    await flushMicrotasks();
    assert.equal(env.editor.value, 'recovered draft', 'retryPendingLoad recovers draft after trust succeeds');

    env.typeInto('unsaved edit');
    env.editor.dispatchEvent(fakeEvent('blur', { target: env.editor }));
    await flushMicrotasks();
    const upCallsBefore = env.actions.filter((a) => a.action === 'drafts-upsert').length;
    assert.equal(upCallsBefore, 1);
    failUpsert = false;
    env.win.dispatchEvent('pagehide');
    await flushMicrotasks();
    const upCallsAfter = env.actions.filter((a) => a.action === 'drafts-upsert').length;
    assert.equal(upCallsAfter, 2, 'failed upsert keeps dirty snapshot for retry on next lifecycle flush');
    rt.destroy();
  }
});

test('8. RPC handler validates host context, disabled state, safe JSON reply and store actions', async (t) => {
  const dir = makeTmpDir('prism-drafts-rpc-');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const store = new ComposerDraftsStore({ filePath: path.join(dir, DRAFTS_STORE_FILENAME) });
  const evals = [];
  const helpers = {
    isTrustedHostContext: (_entry, _ctxId, _docGen, opts) => !opts?.stopped,
    resolveTrustedBroadcastContextId: () => ({ ok: false }),
    sendFireAndForgetEval: async (_session, expr) => { evals.push(expr); },
  };
  let enabled = true;
  const rpc = {
    getCdp: () => ({
      readConfig: () => ({ composerDrafts: enabled ? 'on' : 'off' }),
      shouldEnableComposerDrafts: (cfg) => cfg.composerDrafts === 'on',
    }),
    channelOrchestrator: { ensureComposerDraftsStore: () => store },
  };
  const entry = { session: {}, contextFrames: new Map(), sidebarDocument: 1 };

  const payload = JSON.stringify({ id: 7, action: 'drafts-upsert', payload: { scopeKey: 'c:1', text: '</script><b>x</b>' } });
  const res = await handleComposerDraftsBinding(rpc, entry, payload, undefined, helpers);
  assert.equal(res.ok, true);
  assert.equal(store.load('c:1').text, '</script><b>x</b>');
  assert.equal(evals.length, 1);
  assert.ok(evals[0].includes('__agPrismComposerDraftsResolve(7'));
  assert.equal(evals[0].includes('</script>'), false, 'reply must serialize unsafe characters without raw script tags');

  const load = await handleComposerDraftsBinding(
    rpc, entry, JSON.stringify({ id: 8, action: 'drafts-load', payload: { scopeKey: 'c:1' } }), undefined, helpers
  );
  assert.equal(load.text, '</script><b>x</b>');

  enabled = false;
  const disabled = await handleComposerDraftsBinding(
    rpc, entry, JSON.stringify({ id: 9, action: 'drafts-load', payload: { scopeKey: 'c:1' } }), undefined, helpers
  );
  assert.deepEqual(disabled, { ok: false, error: 'composer_drafts_disabled' });

  const untrusted = handleComposerDraftsBinding(
    { ...rpc, getCdp: () => ({ readConfig: () => ({ composerDrafts: 'on' }) }) },
    entry,
    JSON.stringify({ id: 10, action: 'drafts-load', payload: { scopeKey: 'c:1' } }),
    undefined,
    { ...helpers, isTrustedHostContext: () => false }
  );
  await untrusted;
  assert.equal(evals.length, 3, 'untrusted contexts must not receive any reply');

  enabled = true;
  const stoppedEntry = { session: {}, contextFrames: new Map(), sidebarDocument: 1 };
  await handleComposerDraftsBinding(
    { ...rpc, channelOrchestrator: { ...rpc.channelOrchestrator, services: { _composerDraftsStopped: true } } },
    stoppedEntry,
    JSON.stringify({ id: 12, action: 'drafts-load', payload: { scopeKey: 'c:1' } }),
    undefined,
    helpers
  );
  assert.equal(evals.length, 3, 'stopped _composerDraftsStopped must reject RPC without eval reply');

  const unknown = await handleComposerDraftsBinding(
    rpc, entry, JSON.stringify({ id: 11, action: 'drafts-hack', payload: {} }), undefined, helpers
  );
  assert.equal(unknown.ok, false);

  // P2: % in URL-encoded scopeKey must work identically across upsert and load
  const pctUpsert = await handleComposerDraftsBinding(
    rpc, entry, JSON.stringify({ id: 81, action: 'drafts-upsert', payload: { scopeKey: 'home:proj%20alpha', text: 'pct draft', updatedAt: 42 } }), undefined, helpers
  );
  assert.equal(pctUpsert.ok, true);
  const pctLoad = await handleComposerDraftsBinding(
    rpc, entry, JSON.stringify({ id: 82, action: 'drafts-load', payload: { scopeKey: 'home:proj%20alpha' } }), undefined, helpers
  );
  assert.equal(pctLoad.found, true);
  assert.equal(pctLoad.text, 'pct draft');
});

test('9. Turning composerDrafts off purges the persisted drafts file and uninstall whitelist includes it', async (t) => {
  const dir = makeTmpDir('prism-drafts-purge-');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, DRAFTS_STORE_FILENAME);
  const store = new ComposerDraftsStore({ filePath: file });
  store.upsert('c:1', 'pending draft', 1);
  assert.equal(fs.existsSync(file), true);

  const cfg = { ...cdp.DEFAULT_CONFIG, composerDrafts: 'on' };
  const orch = new ChannelOrchestrator({
    rootDir: dir,
    sessionRegistry: { sessions: new Map() },
    composerDraftsStore: store,
    getCdp: () => ({
      readConfig: () => cfg,
      validateConfigEntry: () => true,
      reconcileConfigAliases: (v) => v,
      invalidateConfigCache: () => {},
    }),
  });
  const res = orch.updateConfigBatchWithResult({ composerDrafts: 'off' });
  assert.equal(res.ok, true);
  assert.equal(fs.existsSync(file), false, 'opting out must purge obsidian-prism-drafts.json');
  assert.equal(orch._composerDraftsStore, null, 'off-state must not retain resident store instance');

  // P1-8: builders-ch25 复用分支调用 existing.retryPendingLoad()
  const ch25Expr = cdp.buildComposerDraftsChannel({ ...cdp.DEFAULT_CONFIG, composerDrafts: 'on' }, { noDiskCache: true });
  assert.ok(ch25Expr.includes('retryPendingLoad'), 'Ch25 runtime wrapper reuse branch must invoke retryPendingLoad');

  // P1-7: module-disable / config-reset / config-import / snapshot-restore 多入口切回 off 均统一 purge
  const { createSnapshot } = await import('../src/daemon/config-snapshot-service.mjs');
  for (const [label, runAction] of [
    ['module-disable', async (ctx) => handleDockActions('module-disable', { id: 'composerDrafts' }, ctx)],
    ['config-reset', async (ctx) => handleDockActions('config-reset', {}, ctx)],
    ['config-import', async (ctx) => handleDockActions('config-import', { config: { composerDrafts: 'off' } }, ctx)],
    ['snapshot-restore', async (ctx) => {
      const snap = createSnapshot(dir, 'manual', { ...cdp.DEFAULT_CONFIG, composerDrafts: 'off' });
      return handleDockActions('snapshot-restore', { id: snap.id }, ctx);
    }],
  ]) {
    store.upsert('c:retest', `draft-${label}`, 10);
    assert.equal(fs.existsSync(file), true);
    let liveCfg = { ...cdp.DEFAULT_CONFIG, composerDrafts: 'on' };
    const cfgFile = path.join(dir, 'config.json');
    fs.writeFileSync(cfgFile, JSON.stringify(liveCfg), 'utf8');
    const env = {
      baseDir: dir,
      configDir: dir,
      readConfig: () => liveCfg,
      markConfig: (c) => { liveCfg = c; },
      refresh: async () => true,
      getDlcService: () => ({ discoverDlcPacks: () => ({ installed: [] }) }),
      ctx: {
        writeConfig: (c) => { liveCfg = c; fs.writeFileSync(cfgFile, JSON.stringify(c), 'utf8'); },
        composerDraftsFile: file,
        composerDraftsStore: store,
      },
    };
    const r = await runAction(env);
    assert.equal(r.ok, true, `${label} must succeed`);
    assert.equal(fs.existsSync(file), false, `${label} turning composerDrafts off must purge drafts file`);
  }

  // P2-B: 遇超限 (> 1 MiB) 旧文件时 store 可安全恢复重置而非永久拒写
  const oversizeDir = makeTmpDir('prism-drafts-oversize-');
  t.after(() => fs.rmSync(oversizeDir, { recursive: true, force: true }));
  const oversizeFile = path.join(oversizeDir, DRAFTS_STORE_FILENAME);
  fs.writeFileSync(oversizeFile, 'x'.repeat(DRAFTS_MAX_FILE_BYTES + 2048), 'utf8');
  const recoverStore = new ComposerDraftsStore({ filePath: oversizeFile });
  const rec = recoverStore.upsert('c:recovered', 'fresh draft', 500);
  assert.equal(rec.ok, true);
  assert.equal(recoverStore.load('c:recovered').text, 'fresh draft');
  assert.ok(fs.statSync(oversizeFile).size <= DRAFTS_MAX_FILE_BYTES);

  assert.ok(PURGE_DATA_FILES.includes('obsidian-prism-drafts.json'));
  for (const purgeList of [cdp.PURGE_DATA_FILES]) {
    assert.ok(purgeList.includes('obsidian-prism-drafts.json'));
  }
});

test('10. Codex P1/P2 regression: stale in-flight load aborted after route change & outer history wrapper preserved', async () => {
  const env = createFakeEnv({ pathname: '/c/session-a' });
  let outerWrapperCalled = 0;
  const origPush = env.win.history.pushState;
  const rt = client.createRuntime({ window: env.win, document: env.doc, call: env.call, config: { composerDrafts: 'on' } });
  const ch25Push = env.win.history.pushState;
  env.win.history.pushState = function outerHistoryWrapper() {
    outerWrapperCalled += 1;
    return ch25Push.apply(this, arguments);
  };

  const loadA = env.takeLoad('c:session-a');
  assert.ok(loadA);
  // Switch route while session A load is still in-flight (reusing the same empty editor node)
  env.win.location.pathname = '/c/session-b';
  env.win.history.pushState({}, '', '/c/session-b');
  loadA.resolve({ ok: true, text: 'STALE SESSION A DRAFT' });
  await flushMicrotasks();

  assert.equal(env.editor.value, '', 'stale session A draft must NOT fill session B editor');
  const loadB = env.takeLoad('c:session-b');
  assert.ok(loadB, 'rebound session B must trigger its own drafts-load');
  loadB.resolve({ ok: true, text: 'session B draft' });
  await flushMicrotasks();
  assert.equal(env.editor.value, 'session B draft');

  // Stopping Ch25 must not clobber outer history wrapper installed after Ch25
  rt.destroy();
  env.win.history.pushState({}, '', '/c/session-c');
  assert.equal(outerWrapperCalled, 2, 'Ch25 destroy() must preserve outer history wrapper');
  assert.notEqual(env.win.history.pushState, origPush);
});

test('11. Pre-beta5 P2 regression: ordinary DOM childList mutations do not abort in-flight drafts-load', async () => {
  const env = createFakeEnv({ pathname: '/c/stream-chat' });
  let domSubCb = null;
  env.win.__agPrismDomBus = {
    subscribe(_name, cb) {
      domSubCb = cb;
      return () => { domSubCb = null; };
    },
  };
  const rt = client.createRuntime({ window: env.win, document: env.doc, call: env.call, config: { composerDrafts: 'on' } });
  assert.equal(typeof domSubCb, 'function', 'domBus subscription must be active');
  const firstLoad = env.takeLoad('c:stream-chat');
  assert.ok(firstLoad, 'initial drafts-load must be issued');

  // Simulate ordinary childList mutation while URL & scopeKey stay unchanged
  domSubCb();
  await wait(45);
  firstLoad.resolve({ ok: true, text: 'survives dom childList', found: true });
  await flushMicrotasks();

  assert.equal(env.editor.value, 'survives dom childList', 'ordinary childList must not bump routeEpoch or drop in-flight draft load');
  rt.destroy();
});

// ---------- fake DOM / bridge ----------

function wait(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function flushMicrotasks() {
  await new Promise((r) => setImmediate(r));
  await new Promise((r) => setImmediate(r));
}

function fakeEvent(type, props = {}) {
  return {
    type,
    bubbles: true,
    composedPath: () => [props.target],
    preventDefault() {},
    stopPropagation() {},
    ...props,
  };
}

function createFakeEnv({ pathname = '/c/abc', search = '', hash = '', excludedEditor = false } = {}) {
  const actions = [];
  const loads = [];
  const winHandlers = new Map();
  const docHandlers = new Map();
  const editorHandlers = new Map();
  const rootHandlers = new Map();

  const excludedNode = { isExcluded: true };
  const editor = {
    tagName: 'TEXTAREA',
    value: '',
    hidden: false,
    isConnected: true,
    style: {},
    selectionStart: 0,
    selectionEnd: 0,
    closest: (sel) => (excludedEditor && String(sel).includes('side-question-panel') ? excludedNode : null),
    getAttribute: () => null,
    setAttribute: () => {},
    contains: (n) => n === editor,
    addEventListener(type, fn) { (editorHandlers.get(type) || editorHandlers.set(type, []).get(type)).push(fn); },
    removeEventListener(type, fn) {
      const arr = editorHandlers.get(type) || [];
      const i = arr.indexOf(fn);
      if (i >= 0) arr.splice(i, 1);
    },
    dispatchEvent(ev) {
      for (const fn of [...(editorHandlers.get(ev.type) || [])]) fn(ev);
      return true;
    },
  };

  const root = {
    tagName: 'DIV',
    hidden: false,
    isConnected: true,
    style: {},
    closest: () => null,
    getAttribute: () => null,
    contains: (n) => n === editor,
    querySelectorAll: (sel) => (String(sel).includes('textarea') || String(sel).includes('contenteditable') ? (excludedEditor ? [] : [editor]) : []),
    addEventListener(type, fn) { (rootHandlers.get(type) || rootHandlers.set(type, []).get(type)).push(fn); },
    removeEventListener(type, fn) {
      const arr = rootHandlers.get(type) || [];
      const i = arr.indexOf(fn);
      if (i >= 0) arr.splice(i, 1);
    },
    dispatchEvent: () => true,
  };

  const doc = {
    hidden: false,
    visibilityState: 'visible',
    documentElement: { isConnected: true },
    addEventListener(type, fn) { (docHandlers.get(type) || docHandlers.set(type, []).get(type)).push(fn); },
    removeEventListener(type, fn) {
      const arr = docHandlers.get(type) || [];
      const i = arr.indexOf(fn);
      if (i >= 0) arr.splice(i, 1);
    },
    querySelectorAll: (sel) => (String(sel).includes('agent-input-box') || String(sel).includes('agentSidePanelInputBox') ? [root] : []),
    querySelector: () => null,
  };

  const location = { pathname, search, hash };
  const win = {
    location,
    document: doc,
    Event: function FakeEvent(type, init) { return fakeEvent(type, init || {}); },
    InputEvent: function FakeInputEvent(type, init) { return fakeEvent(type, init || {}); },
    MutationObserver: null,
    history: { pushState() {}, replaceState() {} },
    addEventListener(type, fn) { (winHandlers.get(type) || winHandlers.set(type, []).get(type)).push(fn); },
    removeEventListener(type, fn) {
      const arr = winHandlers.get(type) || [];
      const i = arr.indexOf(fn);
      if (i >= 0) arr.splice(i, 1);
    },
    dispatchEvent(typeOrEv) {
      const type = typeof typeOrEv === 'string' ? typeOrEv : typeOrEv.type;
      for (const fn of [...(winHandlers.get(type) || [])]) fn(typeof typeOrEv === 'string' ? fakeEvent(type) : typeOrEv);
      return true;
    },
  };
  Object.defineProperty(win, 'document', { value: doc, enumerable: true });

  const call = (action, payload) => {
    actions.push({ action, payload });
    if (action === 'drafts-load') {
      return new Promise((resolve) => { loads.push({ scopeKey: payload.scopeKey, resolve }); });
    }
    return Promise.resolve({ ok: true });
  };

  return {
    win,
    doc,
    root,
    editor,
    actions,
    call,
    takeLoad(scopeKey) {
      const idx = loads.findIndex((l) => l.scopeKey === scopeKey && !l.taken);
      if (idx < 0) return null;
      loads[idx].taken = true;
      return loads[idx];
    },
    typeInto(text) {
      editor.value = text;
      editor.dispatchEvent(fakeEvent('input', { target: editor }));
    },
  };
}
