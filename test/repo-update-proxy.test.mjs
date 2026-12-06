import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { inspectGitRepoState, executeGitPullHotReload } from '../src/daemon/repo-update-coordinator.mjs';

test('inspectGitRepoState and executeGitPullHotReload inject active proxy env and honor proxyMode="direct"', async (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'prism-repo-proxy-'));
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));
  fs.mkdirSync(path.join(tmpDir, '.git'), { recursive: true });
  const thoughtFile = path.join(tmpDir, 'obsidian-prism-thought.json');

  const execCalls = [];
  const makeUpd = (env) => ({
    rootDir: tmpDir,
    gitRepoDir: tmpDir,
    _thoughtConfigFile: thoughtFile,
    _env: env,
    _suppressAutoDriftRestart: false,
    getCdp: () => ({ PLUGIN_VERSION: '1.0.9-beta.2', CHANNEL_REGISTRY: [], SYNC_ROOT_FILES: [], SYNC_SUBDIRS: [] }),
    resolveGitRepoDir: () => tmpDir,
    getSessions: () => new Map(),
    invokeRebuildBundle: () => {},
    _execGitFn: async (args, _cwd, _timeout, extraConfigs, envOverride) => {
      execCalls.push({ args, extraConfigs, envOverride });
      return '';
    },
  });

  // 1) custom proxy -> sets HTTP_PROXY/HTTPS_PROXY/ALL_PROXY on env without leaking into CLI args
  fs.writeFileSync(thoughtFile, JSON.stringify({ proxyMode: 'custom', customProxyUrl: 'http://127.0.0.1:7890' }), 'utf8');
  const gitStateCustom = {
    isGitRepo: true,
    repoDir: tmpDir,
    repoPath: path.basename(tmpDir),
    branch: 'main',
    commit: 'abc1234',
    dirty: false,
    remoteName: 'origin',
    remoteUrl: 'https://github.com/RMvdesi/obsidian-prism.git',
    hasRemote: true,
    netGitCfg: ['-c', 'protocol.file.allow=never'],
  };
  await executeGitPullHotReload(makeUpd({}), gitStateCustom, 'pull');
  const pullCallCustom = execCalls.find((c) => c.args[0] === 'pull');
  assert.ok(pullCallCustom);
  assert.equal(pullCallCustom.envOverride?.HTTPS_PROXY, 'http://127.0.0.1:7890/');
  assert.equal(pullCallCustom.envOverride?.HTTP_PROXY, 'http://127.0.0.1:7890/');
  assert.equal(pullCallCustom.extraConfigs.some((f) => f.includes('7890')), false, 'proxy URL must not be exposed in CLI args');

  // 2) proxyMode === 'direct' -> strips inherited env proxies and sets -c http.proxy=
  execCalls.length = 0;
  fs.writeFileSync(thoughtFile, JSON.stringify({ proxyMode: 'direct', customProxyUrl: 'http://127.0.0.1:7890' }), 'utf8');
  const updDirect = makeUpd({ HTTP_PROXY: 'http://127.0.0.1:8888', https_proxy: 'http://127.0.0.1:8888' });
  await executeGitPullHotReload(updDirect, gitStateCustom, 'pull');
  const pullCallDirect = execCalls.find((c) => c.args[0] === 'pull');
  assert.ok(pullCallDirect);
  assert.equal(pullCallDirect.envOverride?.HTTP_PROXY, undefined);
  assert.equal(pullCallDirect.envOverride?.https_proxy, undefined);
  assert.ok(pullCallDirect.extraConfigs.includes('http.proxy='));

  // 3) inspectGitRepoState({ fetchRemote: true }) runs without error when mocked
  const st = await inspectGitRepoState({ ...updDirect, resolveGitRepoDir: () => null }, { fetchRemote: true });
  assert.equal(st.isGitRepo, false);
});

test('proxy SSOT file overrides legacy thought config and repoDir-scoped git proxy keys are neutralized', async (t) => {
  const baseDir = fs.mkdtempSync(path.join(os.tmpdir(), 'prism-repo-proxy-ssot-'));
  t.after(() => fs.rmSync(baseDir, { recursive: true, force: true }));
  const rootDir = path.join(baseDir, 'root');
  const repoDir = path.join(baseDir, 'repo');
  const configDir = path.join(baseDir, 'config');
  for (const dir of [rootDir, repoDir, configDir]) fs.mkdirSync(dir, { recursive: true });

  // Handcrafted git repo whose local config carries a scoped proxy entry; no git write commands needed.
  fs.mkdirSync(path.join(repoDir, '.git', 'objects'), { recursive: true });
  fs.mkdirSync(path.join(repoDir, '.git', 'refs', 'heads'), { recursive: true });
  fs.writeFileSync(path.join(repoDir, '.git', 'HEAD'), 'ref: refs/heads/main\n', 'utf8');
  fs.writeFileSync(
    path.join(repoDir, '.git', 'config'),
    '[core]\n\trepositoryformatversion = 0\n\tbare = false\n[http "https://github.com/"]\n\tproxy = http://127.0.0.1:9999\n',
    'utf8',
  );

  const proxyFile = path.join(configDir, 'obsidian-prism-proxy.json');
  const thoughtFile = path.join(configDir, 'obsidian-prism-thought.json');
  fs.writeFileSync(proxyFile, JSON.stringify({ version: 1, proxyMode: 'direct', customProxyUrl: '' }), 'utf8');
  const legacyRaw = JSON.stringify({ proxyMode: 'custom', customProxyUrl: 'http://127.0.0.1:7890' });
  fs.writeFileSync(thoughtFile, legacyRaw, 'utf8');

  const execCalls = [];
  const upd = {
    rootDir,
    gitRepoDir: repoDir,
    proxyConfigFile: proxyFile,
    configDir,
    _thoughtConfigFile: thoughtFile,
    _env: { HTTPS_PROXY: 'http://127.0.0.1:8888', http_proxy: 'http://127.0.0.1:8888' },
    _suppressAutoDriftRestart: false,
    getCdp: () => ({ PLUGIN_VERSION: '1.0.9-beta.2', CHANNEL_REGISTRY: [], SYNC_ROOT_FILES: [], SYNC_SUBDIRS: [] }),
    getSessions: () => new Map(),
    invokeRebuildBundle: () => {},
    _execGitFn: async (args, cwd, _timeout, extraConfigs, envOverride) => {
      execCalls.push({ args, cwd, extraConfigs, envOverride });
      return '';
    },
  };
  const gitState = {
    isGitRepo: true,
    repoDir,
    repoPath: path.basename(repoDir),
    branch: 'main',
    commit: 'abc1234',
    dirty: false,
    remoteName: 'origin',
    remoteUrl: 'https://github.com/RMvdesi/obsidian-prism.git',
    hasRemote: true,
    netGitCfg: ['-c', 'protocol.file.allow=never'],
  };

  const result = await executeGitPullHotReload(upd, gitState, 'pull');
  assert.equal(result.ok, true);

  const pullCall = execCalls.find((call) => call.args[0] === 'pull');
  assert.ok(pullCall, 'expected a pull exec invocation');
  assert.equal(pullCall.cwd, repoDir);

  // 1) obsidian-prism-proxy.json (direct) must override legacy thought.json (custom) and inherited env proxies.
  assert.equal(pullCall.envOverride?.HTTPS_PROXY, undefined);
  assert.equal(pullCall.envOverride?.http_proxy, undefined);
  assert.ok(pullCall.extraConfigs.includes('http.proxy='));
  assert.ok(pullCall.extraConfigs.includes('https.proxy='));
  assert.equal(pullCall.extraConfigs.some((flag) => typeof flag === 'string' && flag.includes('7890')), false);

  // 2) git config discovery must run against repoDir, so the repo-local scoped proxy key is neutralized too.
  const scopedKey = 'http.https://github.com/.proxy=';
  const keyIndex = pullCall.extraConfigs.indexOf(scopedKey);
  assert.notEqual(keyIndex, -1, `expected neutralized repo-local proxy key in extraConfigs, got: ${JSON.stringify(pullCall.extraConfigs)}`);
  assert.equal(pullCall.extraConfigs[keyIndex - 1], '-c');
});
