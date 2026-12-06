import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const inlineMod = require('../vendor/pulse-dashboard/inline-fallback.js');
const bridgeMod = require('../pulse-vial-bridge.js');

import fs from 'node:fs';
import path from 'node:path';
import { createScopedRendererClient, extractScopeKeyFromUri, inferRemoteScopeFromSummariesOrItems, invokeRendererLsRpc } from '../src/daemon/telemetry-scope.mjs';
import { ensureMetricsCollector } from '../src/daemon/telemetry-cache.mjs';
import { quotaContextKey, QuotaForceRefreshGuard } from '../src/daemon/quota-guard.mjs';
import { AntigravityClient } from '../vendor/pulse-dashboard/sidecars/panel/client.mjs';
import { MetricsStore } from '../vendor/pulse-dashboard/sidecars/panel/store.mjs';
import { buildRendererRpcExpression } from '../vendor/pulse-dashboard/sidecars/panel/renderer-rpc-adapter.mjs';

function makeNode(tag = 'div', doc = null) {
  const attrs = new Map();
  const children = [];
  const style = {
    _m: new Map(),
    setProperty(k, v) { this._m.set(k, String(v)); },
    getPropertyValue(k) { return this._m.get(k) || ''; },
    removeProperty(k) { this._m.delete(k); },
  };
  const node = {
    tagName: tag.toUpperCase(),
    nodeType: 1,
    ownerDocument: doc,
    parentNode: null,
    get parentElement() { return this.parentNode; },
    children,
    childNodes: children,
    get firstChild() { return children[0] || null; },
    get firstElementChild() { return children[0] || null; },
    get nextSibling() {
      if (!this.parentNode) return null;
      const idx = this.parentNode.children.indexOf(this);
      return idx >= 0 ? this.parentNode.children[idx + 1] || null : null;
    },
    style,
    hidden: false,
    textContent: '',
    shadowRoot: null,
    isConnected: true,
    setAttribute(k, v) {
      attrs.set(k, String(v));
      if (k === 'id') node.id = String(v);
      if (k === 'class') node.className = String(v);
    },
    getAttribute(k) { return attrs.has(k) ? attrs.get(k) : null; },
    hasAttribute(k) { return attrs.has(k); },
    removeAttribute(k) { attrs.delete(k); },
    appendChild(c) {
      if (c.parentNode) {
        const i = c.parentNode.children.indexOf(c);
        if (i >= 0) c.parentNode.children.splice(i, 1);
      }
      c.parentNode = node;
      children.push(c);
      return c;
    },
    insertBefore(c, ref) {
      if (!ref) return node.appendChild(c);
      const idx = children.indexOf(ref);
      if (idx < 0) return node.appendChild(c);
      c.parentNode = node;
      children.splice(idx, 0, c);
      return c;
    },
    remove() {
      if (node.parentNode) {
        const i = node.parentNode.children.indexOf(node);
        if (i >= 0) node.parentNode.children.splice(i, 1);
        node.parentNode = null;
      }
      node.isConnected = false;
    },
    attachShadow() {
      const sr = makeNode('#shadow', doc);
      sr.host = node;
      node.shadowRoot = sr;
      return sr;
    },
    getElementById(id) {
      for (const c of children) {
        if (c.id === id) return c;
        const hit = c.getElementById(id);
        if (hit) return hit;
      }
      return null;
    },
    matches(sel) {
      return String(sel || '').split(',').map((s) => s.trim()).filter(Boolean).some((s) => {
        if (s.startsWith('#')) return node.id === s.slice(1);
        if (s.startsWith('.')) return String(node.className || '').split(/\s+/).includes(s.slice(1));
        const m = s.match(/^\[([a-z0-9_-]+)(?:="([^"]*)")?\]$/i);
        if (m) {
          const val = node.getAttribute(m[1]);
          return m[2] !== undefined ? val === m[2] : val !== null;
        }
        return false;
      });
    },
    closest(sel) {
      let cur = node;
      while (cur) {
        if (cur.matches?.(sel)) return cur;
        cur = cur.parentNode;
      }
      return null;
    },
    querySelector(sel) { return node.querySelectorAll(sel)[0] || null; },
    querySelectorAll(sel) {
      const out = [];
      for (const c of children) {
        if (c.matches(sel)) out.push(c);
        out.push(...c.querySelectorAll(sel));
      }
      return out;
    },
    addEventListener() {},
    removeEventListener() {},
  };
  return node;
}

function makeTelemetryDom({ scopeAttr = '', pathname = '/c/11111111-2222-4333-8444-555555555555', title = 'Antigravity', remoteAuthority = '' } = {}) {
  const doc = {
    hidden: false,
    title,
    documentElement: null,
    body: null,
    createElement(tag) { return makeNode(tag, doc); },
    getElementById(id) { return doc.documentElement.getElementById(id); },
    querySelector(sel) { return doc.documentElement.querySelector(sel); },
    querySelectorAll(sel) { return doc.documentElement.querySelectorAll(sel); },
    addEventListener() {},
    removeEventListener() {},
  };
  doc.documentElement = makeNode('html', doc);
  doc.body = makeNode('body', doc);
  doc.documentElement.appendChild(doc.body);
  if (scopeAttr) doc.documentElement.setAttribute('data-ag-prism-scope', scopeAttr);

  const conv = doc.createElement('section');
  conv.setAttribute('data-testid', 'conversation-view');
  conv.setAttribute('data-cascade-id', '11111111-2222-4333-8444-555555555555');
  const footer = doc.createElement('div');
  footer.className = 'agy-composer-footer flex items-center';
  footer.appendChild(doc.createElement('div'));
  footer.appendChild(doc.createElement('button'));
  conv.appendChild(footer);
  doc.body.appendChild(conv);

  const win = {
    document: doc,
    innerWidth: 1280,
    __agPrismRemoteAuthority: remoteAuthority || undefined,
    location: { pathname, href: `vscode-file://vscode-app${pathname}`, search: '' },
    localStorage: { getItem: () => null, setItem() {} },
    matchMedia: () => ({ matches: false }),
    getComputedStyle: () => ({ colorScheme: 'dark', getPropertyValue: () => 'dark' }),
    requestAnimationFrame: () => 0,
    cancelAnimationFrame() {},
    addEventListener() {},
    removeEventListener() {},
  };
  return { win, doc };
}

test('Remote SSH throttles inline-fallback & pulse-vial-bridge polling while preserving local sensitivity', async (t) => {
  const remoteEnv = makeTelemetryDom({ scopeAttr: 'ssh:prod-node', title: 'chat - [SSH: prod-node]' });
  let remoteMetricsCalls = 0;
  remoteEnv.win.__agPrismMetricsCall = (msg) => {
    remoteMetricsCalls += 1;
    const req = JSON.parse(msg);
    remoteEnv.win.__agPrismMetricsResolve(req.id, {
      connection: 'live',
      transport: 'renderer-proxy',
      scopeKey: 'ssh:prod-node',
      quotaContext: 'acct-ssh',
      sig: 'sig-ssh-1',
      speed: {
        conversationId: req.input.conversationId,
        tps: 30,
        latestTps: 30,
        context: { usedTokens: 2048, maxTokens: 512000, usedFraction: 0.04, sampledAt: Date.now() },
      },
      groups: [],
    });
  };
  const remoteCtrl = inlineMod.createTelemetryController({ window: remoteEnv.win, document: remoteEnv.doc });
  t.after(() => remoteCtrl.destroy());
  const rState = remoteCtrl.sync({ telemetryModule: 'on' });
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(rState.pollIntervalMs, 20000, 'Remote SSH idle poll must be throttled to 20000ms');

  const callsBeforePoll = remoteMetricsCalls;
  await remoteCtrl.refresh({ poll: true });
  await remoteCtrl.refresh({ poll: true });
  assert.equal(remoteMetricsCalls, callsBeforePoll, 'Remote SSH consecutive polls within 18s cache must not trigger RPC');

  const remoteBridge = bridgeMod.mountPulseVialBridge({ win: remoteEnv.win, doc: remoteEnv.doc, autoPoll: true, allowMultiple: true });
  t.after(() => remoteBridge.destroy());
  await remoteBridge.sync();
  assert.equal(remoteBridge.getDebugState().pollIntervalMs, 20000, 'Vial bridge closed remote card must poll at 20000ms');

  // Local window keeps responsive 5000ms/6000ms polling
  const localEnv = makeTelemetryDom({ scopeAttr: 'local', title: 'Antigravity' });
  localEnv.win.__agPrismMetricsCall = (msg) => {
    const req = JSON.parse(msg);
    localEnv.win.__agPrismMetricsResolve(req.id, {
      connection: 'live',
      quotaContext: 'acct-local',
      speed: { conversationId: req.input.conversationId, context: { usedTokens: 1024, maxTokens: 512000, usedFraction: 0.02, sampledAt: Date.now() } },
      groups: [],
    });
  };
  const localCtrl = inlineMod.createTelemetryController({ window: localEnv.win, document: localEnv.doc });
  t.after(() => localCtrl.destroy());
  const lState = localCtrl.sync({ telemetryModule: 'on' });
  assert.equal(lState.pollIntervalMs, 5000, 'Local window must keep responsive 5000ms poll interval');
});

test('telemetry-scope & telemetry-cache: remote dedupe, excludeSubtrajectories, single-traj caching & #199 scope isolation', async () => {
  const evalLog = [];
  const createEntry = (pageId, scopeKey) => {
    const evalExpr = async (expr) => {
      evalLog.push({ pageId, expr: expr || '' });
      if (expr.includes('"GetAllCascadeTrajectories"')) {
        return { ok: true, data: { scopeHint: scopeKey, trajectorySummaries: {} } };
      }
      if (expr.includes('"GetCascadeTrajectory"')) {
        return { ok: true, data: { status: 'CASCADE_RUN_STATUS_RUNNING', trajectory: { steps: [] } } };
      }
      if (expr.includes('"RetrieveUserQuotaSummary"')) {
        return { ok: true, data: { response: { groups: [{ groupId: scopeKey, displayName: scopeKey, models: [{ remainingFraction: scopeKey === 'local' ? 0.9 : 0.3 }] }] } } };
      }
      return { ok: true, data: {} };
    };
    return {
      pageId,
      sidebarDocument: 1,
      _usageScopeVerified: true,
      detectedScopeKey: scopeKey,
      session: {
        closed: false,
        evaluate: (expr) => evalExpr(expr),
        send: async (_cmd, params) => ({ result: { value: await evalExpr(params?.expression || '') } }),
      },
    };
  };

  const localEntry = createEntry('page-local', 'local');
  const sshEntry = createEntry('page-ssh', 'ssh:prod-box');

  const tel = {
    _quotaForceRefreshGuard: new QuotaForceRefreshGuard(),
    resolveEntryScopeKey: (e) => e.detectedScopeKey || 'local',
    getRendererRpcCandidates: (opts) => (opts?.preferredEntry ? [opts.preferredEntry] : [localEntry]),
    createScopedRendererClient: (entry, scopeKey, extraOpts) => createScopedRendererClient(tel, entry, scopeKey, extraOpts),
    invokeRendererLsRpc: (method, body, opts) => invokeRendererLsRpc(tel, method, body, opts),
    _entryStores: new Map(),
  };

  // Concurrent identical GetAllCascadeTrajectories on remote dedupes & injects excludeSubtrajectories: true
  const sshClient = createScopedRendererClient(tel, sshEntry, 'ssh:prod-box', { strictEntry: true, metricsStore: true });
  const [s1, s2] = await Promise.all([
    sshClient.call('GetAllCascadeTrajectories', { excludeSubtrajectories: false }),
    sshClient.call('GetAllCascadeTrajectories', { excludeSubtrajectories: false }),
  ]);
  assert.ok(s1 && s2);
  const sshListCalls = evalLog.filter((x) => x.pageId === 'page-ssh' && x.expr.includes('"method":"GetAllCascadeTrajectories"'));
  assert.equal(sshListCalls.length, 1, 'Concurrent remote summary RPCs must dedupe to 1 CDP eval');
  assert.match(sshListCalls[0].expr, /"excludeSubtrajectories":true/, 'Remote summary RPC must force excludeSubtrajectories: true');

  // Cached remote trajectory even when metricsStore: true
  const cid = '11111111-2222-4333-8444-555555555555';
  await Promise.all([sshClient.trajectory(cid), sshClient.trajectory(cid)]);
  await sshClient.trajectory(cid);
  const sshTrajCalls = evalLog.filter((x) => x.pageId === 'page-ssh' && x.expr.includes('"method":"GetCascadeTrajectory"'));
  assert.equal(sshTrajCalls.length, 1, 'Remote scoped trajectory must dedupe and cache across immediate calls');

  // #199 isolation: local vs ssh:prod-box must produce distinct quotaContextKey and never mix quota/stores
  const localCtx = quotaContextKey('local', 'acct-1');
  const sshCtx = quotaContextKey('ssh:prod-box', 'acct-1');
  assert.notEqual(localCtx, sshCtx, 'Local and SSH quotaContextKey must stay strictly isolated (#199)');

  const sshCollector = await ensureMetricsCollector(tel, sshEntry);
  const snap = await sshCollector({ conversationId: cid });
  assert.equal(snap.scopeKey, 'ssh:prod-box');
  assert.equal(snap.quotaContext, quotaContextKey('ssh:prod-box', null));
});

test('renderer-rpc-adapter: remote Fiber BFS capped at 800 nodes, excludeSubtrajectories=true, and LS ref TTL/miss cache active', async () => {
  const remoteExpr = buildRendererRpcExpression('GetAllCascadeTrajectories', { excludeSubtrajectories: true, remote: true });
  assert.match(remoteExpr, /"excludeSubtrajectories":true/);
  assert.match(remoteExpr, /"remote":true/);

  function buildDeepFiberDom({ lsAtDepth, remoteTitle = '' }) {
    let head = { memoizedProps: {}, child: null, sibling: null };
    let cur = head;
    const calls = [];
    for (let i = 1; i <= 1500; i++) {
      const next = { memoizedProps: {}, child: null, sibling: null };
      if (i === lsAtDepth) {
        next.memoizedProps = {
          value: {
            getUserStatus: async () => ({}),
            getCascadeTrajectory: async () => ({}),
            getAllCascadeTrajectories: async (arg) => {
              calls.push(arg);
              return { trajectorySummaries: {} };
            },
          },
        };
      }
      cur.child = next;
      cur = next;
    }
    const rootEl = { __reactContainer$test: head };
    const doc = {
      title: remoteTitle,
      documentElement: { getAttribute: () => (remoteTitle ? 'ssh:dev-box' : 'local') },
      body: rootEl,
      getElementById: (id) => (id === 'root' ? rootEl : null),
      querySelectorAll: () => [],
      querySelector: () => null,
    };
    return { doc, calls };
  }

  // On remote, a node deeper than 800 is NOT visited (bounded BFS prevents main-thread freeze)
  const deepRemote = buildDeepFiberDom({ lsAtDepth: 1100, remoteTitle: 'app - [SSH: dev-box]' });
  const missRes = await vm.runInNewContext(buildRendererRpcExpression('GetAllCascadeTrajectories', { remote: true }), {
    globalThis: {},
    document: deepRemote.doc,
    location: { href: 'vscode-file://vscode-app/?remoteAuthority=ssh-remote%2Bdev-box' },
    Set,
    WeakRef,
    Date,
    Object,
  });
  assert.equal(missRes.ok, false, 'Remote Fiber BFS must stop at <=800 nodes instead of scanning deep trees');

  // Shallow remote LS IS found and called with excludeSubtrajectories: true
  const shallowRemote = buildDeepFiberDom({ lsAtDepth: 120, remoteTitle: 'app - [SSH: dev-box]' });
  const gRemote = {};
  const okRemote = await vm.runInNewContext(buildRendererRpcExpression('GetAllCascadeTrajectories', {}), {
    globalThis: gRemote,
    document: shallowRemote.doc,
    location: { href: 'vscode-file://vscode-app/?remoteAuthority=ssh-remote%2Bdev-box' },
    Set,
    WeakRef,
    Date,
    Object,
  });
  assert.equal(okRemote.ok, true);
  assert.equal(shallowRemote.calls[0]?.excludeSubtrajectories, true);
  assert.ok(gRemote.__agPrismLsRef?.t > 0, 'Cached LS ref must record timestamp for TTL invalidation');

  // Local deep tree (1100 <= 4000) still succeeds and keeps excludeSubtrajectories: false by default
  const deepLocal = buildDeepFiberDom({ lsAtDepth: 1100, remoteTitle: '' });
  const okLocal = await vm.runInNewContext(buildRendererRpcExpression('GetAllCascadeTrajectories', {}), {
    globalThis: {},
    document: deepLocal.doc,
    location: { href: 'file:///C:/workspace/app' },
    Set,
    WeakRef,
    Date,
    Object,
  });
  assert.equal(okLocal.ok, true);
  assert.equal(deepLocal.calls[0]?.excludeSubtrajectories, false);
});

test('MetricsStore & AntigravityClient: single-trajectory preference, remote 60s summary cache & 15s/30s proxy TTLs', async () => {
  const rpcCalls = [];
  let fakeNow = 100000;
  const sshClient = new AntigravityClient({
    now: () => fakeNow,
    scopeResolver: () => 'ssh:gpu-node',
    rendererRpc: async (method, body) => {
      rpcCalls.push({ method, body });
      if (method === 'GetUserStatus') return { userStatus: { email: 'ssh@example.com' } };
      if (method === 'RetrieveUserQuotaSummary') return { models: [] };
      if (method === 'GetAllCascadeTrajectories') return { trajectorySummaries: {} };
      if (method === 'GetCascadeTrajectory') {
        return {
          status: 'CASCADE_RUN_STATUS_RUNNING',
          numTotalSteps: 2,
          trajectory: { steps: [{ type: 'CORTEX_STEP_TYPE_USER_INPUT' }] },
        };
      }
      return {};
    },
  });
  sshClient._discoverySlot('ssh:gpu-node').server = { port: 0, csrf: '', pid: 1, mode: 'renderer-proxy', scopeKey: 'ssh:gpu-node' };
  sshClient.discover = async () => ({ port: 0, csrf: '', pid: 1, mode: 'renderer-proxy', scopeKey: 'ssh:gpu-node' });

  const store = new MetricsStore(sshClient, {
    quotaScopeKey: 'ssh:gpu-node',
    background: null,
    transcripts: null,
    history: { load: async () => null, save: async () => {} },
  });

  // 1) When conversationId is provided, snapshot skips GetAllCascadeTrajectories
  const cid = '22222222-3333-4444-8555-666666666666';
  await store.snapshot({ conversationId: cid });
  assert.equal(rpcCalls.some((c) => c.method === 'GetAllCascadeTrajectories'), false, 'Single conversationId snapshot must skip list RPC');
  assert.equal(rpcCalls.filter((c) => c.method === 'GetCascadeTrajectory').length, 1);

  // 2) Within 15s remote TTL, _getProxyTrajectory reuses cached active trajectory without peeking or refetching
  fakeNow += 10000;
  await sshClient.call('GetCascadeTrajectory', { cascadeId: cid });
  assert.equal(rpcCalls.filter((c) => c.method === 'GetCascadeTrajectory').length, 1, 'Remote active trajectory TTL must stay >=15000ms');

  // 3) listConversations dedupes concurrent calls, forces excludeSubtrajectories: true, and caches for 60s
  await Promise.all([store.listConversations(false), store.listConversations(false)]);
  const listCalls = rpcCalls.filter((c) => c.method === 'GetAllCascadeTrajectories');
  assert.equal(listCalls.length, 1);
  assert.equal(listCalls[0].body.excludeSubtrajectories, true);
});

test('Scope URI parser does not misclassify local paths containing "+" as remote while preserving real remote authorities', () => {
  const localCases = [
    'file:///f:/foo+bar',
    'file:///f:/c++',
    'file:///home/user/react+vite',
    'F:\\foo+bar',
    '/tmp/a+b',
    'foo+bar',
    'react+vite',
    'c++',
  ];
  for (const uri of localCases) {
    assert.equal(extractScopeKeyFromUri(uri), '', `telemetry-scope must treat local "${uri}" as non-remote`);
  }

  assert.equal(extractScopeKeyFromUri('vscode-remote://ssh-remote+gpu-box/home/dev'), 'ssh:gpu-box');
  assert.equal(extractScopeKeyFromUri('vscode-remote://wsl+ubuntu/home/dev'), 'remote:wsl-ubuntu');
  assert.equal(extractScopeKeyFromUri('vscode-remote://dev-container+abc123/work'), 'remote:dev-container-abc123');
  assert.equal(extractScopeKeyFromUri('https://host/?remoteAuthority=ssh-remote%2Bprod-01'), 'ssh:prod-01');
  assert.equal(extractScopeKeyFromUri('https://host/?remoteAuthority=wsl%2Bubuntu-24'), 'remote:wsl-ubuntu-24');
  assert.equal(extractScopeKeyFromUri('ssh-remote+my-server'), 'ssh:my-server');
  assert.equal(extractScopeKeyFromUri('wsl+ubuntu'), 'remote:wsl-ubuntu');

  const inferredLocal = inferRemoteScopeFromSummariesOrItems([
    { workspace: 'foo+bar', workspaceUri: 'file:///f:/foo+bar' },
    { workspace: 'c++', workspaceUri: 'file:///f:/c++' },
  ]);
  assert.equal(inferredLocal, '', 'Local workspace basenames containing "+" must not infer a remote scope');

  const inferredSsh = inferRemoteScopeFromSummariesOrItems([
    { workspace: 'proj', workspaceUri: 'vscode-remote://ssh-remote+gpu-box/home/dev/proj' },
  ]);
  assert.equal(inferredSsh, 'ssh:gpu-box');

  // Verify home-studio-panel.js extractScopeFromUri parity
  const homeSrc = fs.readFileSync(path.resolve(import.meta.dirname, '..', 'home-studio-panel.js'), 'utf8');
  const startIdx = homeSrc.indexOf('const decUri =');
  const endIdx = homeSrc.indexOf('const normalizeScopeKey =');
  assert.ok(startIdx > 0 && endIdx > startIdx, 'home-studio-panel.js scope helper block must exist');
  const extractHomeScope = vm.runInNewContext(`(() => {\n${homeSrc.slice(startIdx, endIdx)}\nreturn extractScopeFromUri;\n})()`);
  for (const uri of localCases) {
    assert.equal(extractHomeScope(uri), '', `home-studio-panel must treat local "${uri}" as non-remote`);
  }
  assert.equal(extractHomeScope('vscode-remote://ssh-remote+gpu-box/home/dev'), 'ssh:gpu-box');
  assert.equal(extractHomeScope('https://host/?remoteAuthority=wsl%2Bubuntu'), 'remote:wsl-ubuntu');
  assert.equal(extractHomeScope('dev-container+box1'), 'remote:dev-container-box1');
});
