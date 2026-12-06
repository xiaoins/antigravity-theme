import test from 'node:test';
import assert from 'node:assert/strict';

import {
  isStorageGuardDisabled,
  checkStorageGuardAndNotify,
  dismissStorageGuardBanners,
} from '../src/daemon/storage-guard-coordinator.mjs';

function createFakeUpd({
  config = {},
  readConfig = null,
  running = true,
  withLocalSession = true,
} = {}) {
  const stats = {
    readConfigCalls: 0,
    stateFileAccesses: 0,
    getSessionsCalls: 0,
    runtimeEvaluateCalls: 0,
    sessionSendCalls: 0,
  };

  const sessionMap = new Map();
  if (withLocalSession) {
    sessionMap.set('local-target-1', {
      targetId: 'local-target-1',
      url: 'vscode-file://vscode-app/local/workbench.html',
      title: 'Antigravity',
      session: {
        closed: false,
        async send(method) {
          stats.sessionSendCalls += 1;
          if (method === 'Runtime.evaluate') stats.runtimeEvaluateCalls += 1;
          return { result: { value: { mounted: true } } };
        },
        async evaluate() {
          stats.runtimeEvaluateCalls += 1;
          return { mounted: true };
        },
      },
    });
  }

  const upd = {
    rootDir: process.cwd(),
    _storageGuardBannerShownAt: 0,
    isRunning() {
      return running;
    },
    getCdp() {
      return {
        readConfig() {
          stats.readConfigCalls += 1;
          if (typeof readConfig === 'function') return readConfig();
          return config;
        },
      };
    },
    getSessions() {
      stats.getSessionsCalls += 1;
      return sessionMap;
    },
    get _storageGuardStateFile() {
      stats.stateFileAccesses += 1;
      return '';
    },
  };

  return { upd, stats };
}

test('isStorageGuardDisabled and checkStorageGuardAndNotify skip all work in all 4 disabled modes', async () => {
  const cases = [
    {
      name: 'readConfig returns { storageGuard: "off" }',
      updOpts: { config: { storageGuard: 'off' } },
      overrides: null,
    },
    {
      name: 'readConfig returns { storageGuard: false }',
      updOpts: { config: { storageGuard: false } },
      overrides: null,
    },
    {
      name: '_testOverrides = { storageGuard: "off" }',
      updOpts: { config: { storageGuard: 'on' } },
      overrides: { storageGuard: 'off' },
    },
    {
      name: '_testOverrides = { config: { storageGuard: "off" } }',
      updOpts: { config: { storageGuard: 'on' } },
      overrides: { config: { storageGuard: 'off' } },
    },
    {
      name: '_testOverrides = { storageGuard: false }',
      updOpts: { config: { storageGuard: 'on' } },
      overrides: { storageGuard: false },
    },
    {
      name: '_testOverrides = { config: { storageGuard: false } }',
      updOpts: { config: { storageGuard: 'on' } },
      overrides: { config: { storageGuard: false } },
    },
  ];

  for (const tc of cases) {
    const { upd, stats } = createFakeUpd(tc.updOpts);
    assert.equal(isStorageGuardDisabled(upd, tc.overrides), true, `${tc.name}: isStorageGuardDisabled`);

    const res = await checkStorageGuardAndNotify(upd, tc.overrides);
    assert.deepEqual(res, { shown: false, reason: 'disabled' }, `${tc.name}: return value`);
    assert.equal(stats.stateFileAccesses, 0, `${tc.name}: must not read storage guard state`);
    assert.equal(stats.getSessionsCalls, 0, `${tc.name}: must not call getSessions`);
    assert.equal(stats.runtimeEvaluateCalls, 0, `${tc.name}: must not call Runtime.evaluate`);
    assert.equal(stats.sessionSendCalls, 0, `${tc.name}: must not send CDP commands`);
  }
});

test('isStorageGuardDisabled returns false and checkStorageGuardAndNotify proceeds on default, enabled, auto, unknown, or readConfig error', async () => {
  const cases = [
    {
      name: 'empty config {}',
      updOpts: { config: {}, withLocalSession: false },
    },
    {
      name: 'storageGuard: "on"',
      updOpts: { config: { storageGuard: 'on' }, withLocalSession: false },
    },
    {
      name: 'storageGuard: "auto"',
      updOpts: { config: { storageGuard: 'auto' }, withLocalSession: false },
    },
    {
      name: 'unknown string value',
      updOpts: { config: { storageGuard: 'warn-only' }, withLocalSession: false },
    },
    {
      name: 'readConfig throws error',
      updOpts: {
        readConfig() {
          throw new Error('EACCES: cannot read config');
        },
        withLocalSession: false,
      },
    },
  ];

  for (const tc of cases) {
    const { upd, stats } = createFakeUpd(tc.updOpts);
    assert.equal(isStorageGuardDisabled(upd), false, `${tc.name}: isStorageGuardDisabled`);

    const res = await checkStorageGuardAndNotify(upd);
    assert.notEqual(res.reason, 'disabled', `${tc.name}: must not return disabled`);
    assert.deepEqual(res, { shown: false, reason: 'no-local-window' }, `${tc.name}: enters subsequent flow`);
    assert.ok(stats.stateFileAccesses >= 1, `${tc.name}: should read storage guard state`);
    assert.equal(stats.getSessionsCalls, 1, `${tc.name}: should call getSessions`);
  }
});

test('isStorageGuardDisabled respects override precedence and not-running check order', async () => {
  const { upd: updOff } = createFakeUpd({ config: { storageGuard: 'off' }, withLocalSession: false });
  assert.equal(isStorageGuardDisabled(updOff, { storageGuard: 'on' }), false);
  assert.equal(isStorageGuardDisabled(updOff, { config: { storageGuard: 'on' } }), false);

  const resOverrideOn = await checkStorageGuardAndNotify(updOff, { storageGuard: 'on' });
  assert.deepEqual(resOverrideOn, { shown: false, reason: 'no-local-window' });

  const { upd: updStopped, stats } = createFakeUpd({ config: { storageGuard: 'off' }, running: false });
  const resStopped = await checkStorageGuardAndNotify(updStopped);
  assert.deepEqual(resStopped, { shown: false, reason: 'not-running' });
  assert.equal(stats.readConfigCalls, 0);
  assert.equal(stats.getSessionsCalls, 0);
});

test('dismissStorageGuardBanners evaluates dismiss script on active windows and resets _storageGuardBannerShownAt', async () => {
  const evals = [];
  const sessions = new Map([
    ['open-1', { session: { closed: false, async evaluate(expr) { evals.push(expr); return { dismissed: true }; } } }],
    ['closed-1', { session: { closed: true, async evaluate(expr) { evals.push(expr); return { dismissed: true }; } } }],
  ]);
  const upd = { _storageGuardBannerShownAt: 123456, getSessions: () => sessions };
  const count = await dismissStorageGuardBanners(upd);
  assert.equal(count, 1);
  assert.equal(upd._storageGuardBannerShownAt, 0);
  assert.equal(evals.length, 1);
  assert.ok(evals[0].includes('ag-prism-storage-guard'));
});
