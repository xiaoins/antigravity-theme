import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

import { RpcDispatcher } from '../src/daemon/rpc-dispatcher.mjs';
import { installLocalEngineDlc } from '../src/daemon/dlc-manager-service.mjs';
import { createWallpaperService } from '../vendor/wallpaper/wallpaper-service.mjs';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(import.meta.dirname, '..');
const cdp = require(path.join(ROOT, 'cdp.js'));

function makeTmp(prefix = 'prism-wp-slot-iso-') {
  return fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
}

function makeJpg(filePath) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46]));
}

function makeMp4(filePath) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const buf = Buffer.alloc(64, 0);
  buf.writeUInt32BE(24, 0);
  buf.write('ftypmp42', 4, 'ascii');
  fs.writeFileSync(filePath, buf);
}

test('single-slot Wallpaper Mode persists preWallpaperTheme, resets optics cleanly, and normalizes legacy slotKey inputs to dark', async (t) => {
  const tmp = makeTmp();
  const darkPath = path.join(tmp, 'dark.jpg');
  makeJpg(darkPath);
  const svc = createWallpaperService({ baseDir: tmp, configPath: path.join(tmp, 'wallpaper.json') });
  t.after(async () => {
    await svc.dispose();
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  const seeded = await svc.handleRpc('save-config', {
    enabled: true, preWallpaperTheme: 'light', slotKey: 'light', patch: { source: { kind: 'local', path: darkPath } },
  });
  assert.equal(seeded.ok, true, seeded.error);
  assert.equal(seeded.activeSlotKey, 'dark');
  assert.equal(seeded.effectiveSlotKey, 'dark');
  assert.equal(seeded.preWallpaperTheme, 'light');
  assert.equal(seeded.config.preWallpaperTheme, 'light');
  assert.equal(seeded.config.slots.dark.source.kind, 'local');

  const tuned = await svc.handleRpc('save-config', { slotKey: 'dark', patch: { exposure: 0.72, blurPx: 9 }, convOverlay: 0.31, dimOverlay: 0.22 });
  assert.equal(tuned.ok, true, tuned.error);
  assert.equal(tuned.config.slots.dark.exposure, 0.72);
  assert.equal(tuned.config.convOverlay, 0.31);
  assert.equal(tuned.config.dimOverlay, 0.22);

  const resetConv = await svc.handleRpc('reset-optics-field', { field: 'convOverlay' });
  assert.equal(resetConv.config.convOverlay, 0.52);
  assert.equal(resetConv.config.switchEpoch, tuned.config.switchEpoch + 1);
  const resetDim = await svc.handleRpc('reset-optics-field', { field: 'dimOverlay' });
  assert.equal(resetDim.config.dimOverlay, 0.45);
  assert.equal(resetDim.config.switchEpoch, resetConv.config.switchEpoch + 1);

  const reset = await svc.handleRpc('reset-media-preset', { slotKey: 'light' });
  assert.equal(reset.ok, true, reset.error);
  assert.equal(reset.slot, 'dark');
  assert.equal(reset.config.slots.dark.exposure, 0.36);
  assert.equal(reset.config.preWallpaperTheme, 'light');
});

test('single-slot snapshot serves canonical dark media regardless of hostTheme/slotKey and clears media on builtin switch', async (t) => {
  const tmp = makeTmp();
  const file = path.join(tmp, 'dark.jpg');
  makeJpg(file);
  const svc = createWallpaperService({ baseDir: tmp, configPath: path.join(tmp, 'wallpaper.json') });
  t.after(async () => {
    await svc.dispose();
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  const seeded = await svc.handleRpc('save-config', { enabled: true, mediaPath: file, preWallpaperTheme: 'auto' });
  assert.equal(seeded.ok, true, seeded.error);
  const snapFromLight = (await svc.handleRpc('get-state', { slotKey: 'light', hostTheme: 'light' })).config;
  assert.equal(snapFromLight.activeSlotKey, 'dark');
  assert.equal(snapFromLight.effectiveSlotKey, 'dark');
  assert.equal(snapFromLight.preWallpaperTheme, 'auto');
  assert.ok(snapFromLight.mediaUrl);
  assert.ok(snapFromLight.slotMediaUrls.dark);
  assert.equal(snapFromLight.slotMediaUrls.light, '');
  assert.equal(snapFromLight.mediaType, 'image');
  assert.equal(snapFromLight.slotMediaMeta.dark?.mediaType, 'image');
  assert.equal(snapFromLight.slotMediaMeta.light, null);

  const backToBuiltin = await svc.handleRpc('save-config', {
    slotKey: 'dark', patch: { source: { kind: 'builtin', builtinId: 'obsidian-caustics' } },
  });
  assert.equal(backToBuiltin.ok, true, backToBuiltin.error);
  assert.equal(backToBuiltin.config.mediaUrl, '');
  assert.equal(backToBuiltin.config.slotMediaMeta.dark, null);
  assert.equal(backToBuiltin.config.slotMediaUrls.light, '');
});

function createFakeEnv(tmp) {
  const steamRoot = path.join(tmp, 'steam', '431960');
  const dlcDir = path.join(tmp, 'dlc');
  const configPath = path.join(tmp, 'wallpaper.json');
  const sidecarDataDir = path.join(tmp, 'sidecar');
  const weExe = path.join(tmp, 'WE', 'wallpaper64.exe');
  fs.mkdirSync(path.dirname(weExe), { recursive: true });
  fs.writeFileSync(weExe, 'stub');

  const sceneADir = path.join(steamRoot, '3462279189');
  makeJpg(path.join(sceneADir, 'preview.jpg'));
  fs.writeFileSync(path.join(sceneADir, 'project.json'), JSON.stringify({
    title: 'Scene A',
    type: 'scene',
    preview: 'preview.jpg',
    general: { properties: { speed: { type: 'slider', value: 1 } } },
  }));

  const sceneBDir = path.join(steamRoot, '3632513108');
  makeJpg(path.join(sceneBDir, 'preview.jpg'));
  fs.writeFileSync(path.join(sceneBDir, 'project.json'), JSON.stringify({
    title: 'Scene B',
    type: 'scene',
    preview: 'preview.jpg',
    general: { properties: { speed: { type: 'slider', value: 2 } } },
  }));

  const videoDir = path.join(steamRoot, '998877');
  makeMp4(path.join(videoDir, 'light-loop.mp4'));
  makeJpg(path.join(videoDir, 'preview.jpg'));
  fs.writeFileSync(path.join(videoDir, 'project.json'), JSON.stringify({
    title: 'Light Silent Video',
    type: 'video',
    file: 'light-loop.mp4',
    preview: 'preview.jpg',
  }));

  const localVideo = path.join(tmp, 'local-calm.mp4');
  makeMp4(localVideo);

  assert.equal(installLocalEngineDlc('wallpaper-scene-engine', { baseDir: tmp, dlcDir, platform: 'win32', arch: 'x64' }).ok, true);

  let active = null;
  let seq = 0;
  const startCalls = [];
  const stopCalls = [];
  const standbyCalls = [];
  const wgcRunner = {
    startCalls,
    stopCalls,
    standbyCalls,
    isWgcBridgeReady: () => true,
    getActiveBridge: () => active,
    getState: () => ({ state: active ? 'ACTIVE_STREAMING' : 'IDLE', starting: false, baking: false, activeBridge: active }),
    startLiveBridge: async (params) => {
      seq += 1;
      const reusedBridge = Boolean(active);
      startCalls.push({ workshopId: params.workshopId, switchSeq: seq, reusedBridge });
      active = {
        workshopId: params.workshopId,
        port: 58000 + seq,
        token: `${seq}`.padStart(48, 'a'),
        width: 1920,
        height: 1080,
        fps: 30,
        switchSeq: seq,
        state: 'ACTIVE_STREAMING',
      };
      return { ok: true, ...active, reusedBridge };
    },
    enterWarmStandby: async (opts) => {
      standbyCalls.push(opts);
      active = null;
      return { ok: true, standby: true };
    },
    stopLiveBridge: async (opts = {}) => {
      stopCalls.push(opts);
      active = null;
      return { ok: true, stopped: true, closedWeWindow: Boolean(opts.closeWeWindow) };
    },
    dispose: async () => { active = null; },
  };

  return { tmp, steamRoot, dlcDir, configPath, sidecarDataDir, weExe, localVideo, wgcRunner };
}

function createDispatcherHarness(svc, initialCfg) {
  let hostCfg = { ...initialCfg };
  const events = [];
  const evals = [];
  const entry = {
    id: 'host-win-1',
    sidebarHostVerified: true,
    session: {
      closed: false,
      send: async (method, params) => {
        if (method === 'Runtime.evaluate') evals.push(String(params?.expression || ''));
        return { result: { value: { ok: true } } };
      },
    },
  };
  const rpc = new RpcDispatcher({
    getCdp: () => ({
      SETTING_BINDING: cdp.SETTING_BINDING,
      LEGACY_SETTING_BINDING: cdp.LEGACY_SETTING_BINDING,
      readConfig: () => ({ ...hostCfg }),
      writeConfig: (next) => { hostCfg = { ...next }; },
      invalidateConfigCache: () => {},
    }),
    sessionRegistry: { sessions: new Map([['host-win-1', entry]]) },
    channelOrchestrator: {
      services: { _lazyWallpaperService: svc, _wallpaperStopped: false },
      updateConfigSetting: (k, v) => { hostCfg = { ...hostCfg, [k]: v }; return true; },
      updateConfigBatch: (entries) => { hostCfg = { ...hostCfg, ...entries }; return true; },
      ensureWallpaperService: async () => svc,
    },
    invokeBroadcastConfigRefresh: async () => { events.push(`refresh:${hostCfg.themeOverride}:${hostCfg.skin}`); },
  });
  return {
    rpc,
    entry,
    events,
    evals,
    getHostCfg: () => hostCfg,
    sendSetting: (obj) => rpc.handleBindingCall(entry, { name: cdp.SETTING_BINDING, payload: JSON.stringify(obj) }),
  };
}

test('Wave O Track 1 #1: 单槽 live-scene 在宿主主题切换时保持零重连，点太阳暂关 (enabled:false) 立即真关窗零 standby 且恢复即重连', async () => {
  const env = createFakeEnv(makeTmp());
  let hostCfgRef = { themeOverride: 'dark', skin: 'prism-obsidian' };
  const svc = createWallpaperService({
    baseDir: env.tmp,
    configPath: env.configPath,
    sidecarDataDir: env.sidecarDataDir,
    dlcDir: env.dlcDir,
    platform: 'win32',
    arch: 'x64',
    wgcRunner: env.wgcRunner,
    getActiveTheme: () => (hostCfgRef.themeOverride === 'light' ? 'light' : 'dark'),
    detectEnvironmentImpl: async () => ({
      ok: true, supported: true, weExe: env.weExe, ffmpegExe: 'C:\\ffmpeg\\ffmpeg.exe',
      preferredEncoder: 'libx264', wgcAvailable: true, engineMode: 'live-wgc',
    }),
    execFileImpl: (_f, _a, _o, cb) => cb(null, '', ''),
  });
  const harness = createDispatcherHarness(svc, hostCfgRef);
  hostCfgRef = harness.getHostCfg();

  const origUpdate = harness.rpc.channelOrchestrator.updateConfigSetting;
  harness.rpc.channelOrchestrator.updateConfigSetting = (k, v) => {
    const ok = origUpdate(k, v);
    hostCfgRef = harness.getHostCfg();
    return ok;
  };
  const origBatch = harness.rpc.channelOrchestrator.updateConfigBatch;
  harness.rpc.channelOrchestrator.updateConfigBatch = (entries) => {
    const ok = origBatch(entries);
    hostCfgRef = harness.getHostCfg();
    return ok;
  };

  try {
    await svc.handleRpc('authorize-steam', { path: env.steamRoot });
    await svc.handleRpc('scan-steam');

    // 1) 单槽选择 live-scene A（即使带 slot: 'light' 参数也统一落主槽 dark）
    const sel = await svc.handleRpc('select-steam', { workshopId: '3462279189', slot: 'light' });
    assert.equal(sel.ok, true);
    assert.equal(sel.slot, 'dark');
    assert.equal(sel.liveScene.workshopId, '3462279189');
    assert.equal(env.wgcRunner.startCalls.length, 1);

    // 2) OS / 配置主题在浅色与深色间切换时（壁纸保持 enabled=true）绝不触发冗余场景重连或关窗
    await harness.sendSetting({ key: 'themeOverride', value: 'light' });
    assert.equal(env.wgcRunner.startCalls.length, 1, '壁纸开启时切换主题绝不可重连场景');
    assert.equal(env.wgcRunner.stopCalls.length, 0);
    assert.equal(env.wgcRunner.standbyCalls.length, 0);
    assert.equal(env.wgcRunner.getActiveBridge()?.workshopId, '3462279189');

    // 3) 模拟点太阳暂关壁纸 (enabled: false) -> 立即 stopLiveBridge({ closeWeWindow: true }), 0 standby, 完整保留场景配置
    harness.evals.length = 0;
    const paused = await svc.handleRpc('save-config', { enabled: false });
    assert.equal(paused.ok, true);
    assert.equal(env.wgcRunner.standbyCalls.length, 0, '关壁纸绝不可进入 45s WARM_STANDBY');
    assert.equal(env.wgcRunner.stopCalls.length, 1);
    assert.equal(env.wgcRunner.stopCalls[0].closeWeWindow, true);
    assert.equal(env.wgcRunner.getActiveBridge(), null);
    assert.equal(svc.getConfigSync('dark').liveScene, undefined);
    assert.equal(svc.getConfigSync('dark').slots.dark.source.steamId, '3462279189');

    // 4) 模拟点 Toast [恢复壁纸] (enabled: true) -> 立即恢复原 live-scene A
    const resumed = await svc.handleRpc('save-config', { enabled: true });
    assert.equal(resumed.ok, true);
    assert.equal(env.wgcRunner.startCalls.length, 2);
    assert.equal(env.wgcRunner.getActiveBridge()?.workshopId, '3462279189');
    assert.equal(svc.getConfigSync('dark').liveScene.workshopId, '3462279189');
  } finally {
    await svc.dispose();
    fs.rmSync(env.tmp, { recursive: true, force: true });
  }
});

test('Wave O Track 1 #2: 单槽无损继承旧 slots.light（slots.dark 为空时）且不覆盖已有 dark 壁纸 + live-scene A <-> B 复用常驻桥', async () => {
  const env = createFakeEnv(makeTmp());
  const { readConfigFileSync, writeConfigFileAtomicSync } = await import('../vendor/wallpaper/recipe-store.mjs');

  try {
    // A) 旧配置文件：slots.dark 为空/默认 obsidian-caustics，slots.light 有用户本地壁纸 -> 无损继承进 slots.dark，且之后切回 builtin 不回弹
    writeConfigFileAtomicSync(env.configPath, {
      schemaVersion: 2,
      enabled: true,
      slots: {
        dark: { source: { kind: 'builtin', builtinId: 'obsidian-caustics' } },
        light: { source: { kind: 'local', path: env.localVideo }, stage: 'island', blurPx: 8 },
      },
    });
    const migrated = readConfigFileSync(env.configPath);
    assert.equal(migrated.slots.dark.source.kind, 'local');
    assert.equal(path.normalize(migrated.slots.dark.source.path), path.normalize(env.localVideo));
    assert.equal(migrated.slots.dark.stage, 'island');
    assert.equal(migrated.slots.dark.blurPx, 8);
    assert.equal(migrated.slots.light.source.builtinId, 'daylight-blinds', '迁移后重置旧 light 槽防后续切回 obsidian-caustics 回弹');

    // B) 旧配置文件：slots.dark 已有用户壁纸时绝不被 slots.light 覆盖
    const darkImg = path.join(env.tmp, 'dark-keep.jpg');
    makeJpg(darkImg);
    writeConfigFileAtomicSync(env.configPath, {
      schemaVersion: 2,
      enabled: true,
      slots: {
        dark: { source: { kind: 'local', path: darkImg } },
        light: { source: { kind: 'local', path: env.localVideo } },
      },
    });
    const preserved = readConfigFileSync(env.configPath);
    assert.equal(path.normalize(preserved.slots.dark.source.path), path.normalize(darkImg));

    // B2) Codex P1 回归：双槽均有旧自定义壁纸后，从画廊切回默认 obsidian-caustics 不得二次迁移回弹，且内存与落盘完全一致
    const svcSingle = createWallpaperService({ baseDir: env.tmp, configPath: env.configPath, sidecarDataDir: env.sidecarDataDir });
    try {
      const sw = await svcSingle.handleRpc('save-config', { enabled: true, slot: 'dark', source: { kind: 'builtin', builtinId: 'obsidian-caustics' } });
      assert.equal(sw.ok, true);
      assert.equal(sw.config.slots.dark.source.kind, 'builtin');
      assert.equal(sw.config.slots.dark.source.builtinId, 'obsidian-caustics');
      const diskAfter = readConfigFileSync(env.configPath);
      assert.equal(diskAfter.slots.dark.source.kind, 'builtin', '切回默认 builtin 后磁盘不得被旧 light 槽二次迁移覆盖');
      assert.equal(diskAfter.slots.dark.source.builtinId, 'obsidian-caustics');
    } finally {
      await svcSingle.dispose();
    }

    // C) live-scene A <-> B 互切复用常驻桥零关窗
    const svc = createWallpaperService({
      baseDir: env.tmp,
      configPath: env.configPath,
      sidecarDataDir: env.sidecarDataDir,
      dlcDir: env.dlcDir,
      platform: 'win32',
      arch: 'x64',
      wgcRunner: env.wgcRunner,
      detectEnvironmentImpl: async () => ({
        ok: true, supported: true, weExe: env.weExe, ffmpegExe: 'C:\\ffmpeg\\ffmpeg.exe',
        preferredEncoder: 'libx264', wgcAvailable: true, engineMode: 'live-wgc',
      }),
      execFileImpl: (_f, _a, _o, cb) => cb(null, '', ''),
    });
    try {
      await svc.handleRpc('authorize-steam', { path: env.steamRoot });
      await svc.handleRpc('scan-steam');
      const rA = await svc.handleRpc('select-steam', { workshopId: '3462279189', slot: 'dark' });
      assert.equal(rA.ok, true);
      assert.equal(rA.liveScene.workshopId, '3462279189');

      const rB = await svc.handleRpc('select-steam', { workshopId: '3632513108', slot: 'dark' });
      assert.equal(rB.ok, true);
      assert.equal(env.wgcRunner.stopCalls.length, 0);
      assert.equal(env.wgcRunner.standbyCalls.length, 0);
      assert.equal(env.wgcRunner.startCalls.length, 2);
      assert.equal(env.wgcRunner.startCalls[1].reusedBridge, true);
      assert.equal(env.wgcRunner.getActiveBridge()?.workshopId, '3632513108');
    } finally {
      await svc.dispose();
    }
  } finally {
    fs.rmSync(env.tmp, { recursive: true, force: true });
  }
});

test('Wave O Track 1 #3: 关闭总开关、切回本地视频/builtin、clear-media、we-scene-switch-mode(baked-loop) 一律真关窗零 standby', async () => {
  const env = createFakeEnv(makeTmp());
  const bakedCacheFile = path.join(env.dlcDir, 'wallpaper-scene-engine', 'rendered-cache', '3462279189_0123456789ab.mp4');
  makeMp4(bakedCacheFile);

  const svc = createWallpaperService({
    baseDir: env.tmp,
    configPath: env.configPath,
    sidecarDataDir: env.sidecarDataDir,
    dlcDir: env.dlcDir,
    platform: 'win32',
    arch: 'x64',
    wgcRunner: env.wgcRunner,
    getActiveTheme: () => 'dark',
    detectEnvironmentImpl: async () => ({
      ok: true, supported: true, weExe: env.weExe, ffmpegExe: 'C:\\ffmpeg\\ffmpeg.exe',
      preferredEncoder: 'libx264', wgcAvailable: true, engineMode: 'live-wgc',
    }),
    execFileImpl: (_f, _a, _o, cb) => cb(null, '', ''),
  });

  try {
    await svc.handleRpc('authorize-steam', { path: env.steamRoot });
    await svc.handleRpc('scan-steam');

    // 1) 开启 live-scene 后关闭总开关 enabled: false -> 立即 stopLiveBridge({ closeWeWindow: true })
    await svc.handleRpc('select-steam', { workshopId: '3462279189', slot: 'dark' });
    assert.equal(env.wgcRunner.getActiveBridge()?.workshopId, '3462279189');
    await svc.handleRpc('save-config', { enabled: false });
    assert.equal(env.wgcRunner.standbyCalls.length, 0);
    assert.equal(env.wgcRunner.stopCalls.length, 1);
    assert.equal(env.wgcRunner.stopCalls[0].closeWeWindow, true);
    assert.equal(env.wgcRunner.getActiveBridge(), null);

    // 2) 复开 enabled: true 自动拉起 -> 改为本地视频 -> 立即真关窗
    await svc.handleRpc('save-config', { enabled: true });
    assert.equal(env.wgcRunner.getActiveBridge()?.workshopId, '3462279189');
    await svc.handleRpc('save-config', { slot: 'dark', mediaPath: env.localVideo });
    assert.equal(env.wgcRunner.standbyCalls.length, 0);
    assert.equal(env.wgcRunner.stopCalls.length, 2);
    assert.equal(env.wgcRunner.getActiveBridge(), null);

    // 3) 切回场景后走 clear-media -> 真关窗
    await svc.handleRpc('select-steam', { workshopId: '3462279189', slot: 'dark' });
    assert.equal(env.wgcRunner.getActiveBridge()?.workshopId, '3462279189');
    await svc.handleRpc('clear-media', { slot: 'dark' });
    assert.equal(env.wgcRunner.standbyCalls.length, 0);
    assert.equal(env.wgcRunner.stopCalls.length, 3);
    assert.equal(env.wgcRunner.getActiveBridge(), null);

    // 4) 切回场景后走 we-scene-apply-baked 无效路径不先杀桥 -> we-scene-switch-mode -> baked-loop -> 真关窗
    await svc.handleRpc('select-steam', { workshopId: '3462279189', slot: 'dark' });
    assert.equal(env.wgcRunner.getActiveBridge()?.workshopId, '3462279189');
    const propsInfo = await svc.handleRpc('we-scene-props-get', { workshopId: '3462279189' });
    const bakedPath = path.join(env.dlcDir, 'wallpaper-scene-engine', 'rendered-cache', `3462279189_${propsInfo.propsHash}.mp4`);
    makeMp4(bakedPath);

    const stopsBeforeBad = env.wgcRunner.stopCalls.length;
    const badApply = await svc.handleRpc('we-scene-apply-baked', { workshopId: '3462279189', bakedPath: path.join(env.tmp, 'missing.mp4'), slot: 'dark' });
    assert.equal(badApply.ok, false);
    assert.equal(env.wgcRunner.stopCalls.length, stopsBeforeBad, '校验失败前绝不可先杀桥');

    const baked = await svc.handleRpc('we-scene-switch-mode', { mode: 'baked-loop', workshopId: '3462279189', slot: 'dark' });
    assert.equal(baked.ok, true);
    assert.equal(baked.cached, true);
    assert.equal(env.wgcRunner.standbyCalls.length, 0);
    assert.equal(env.wgcRunner.stopCalls.length, stopsBeforeBad + 1);
    assert.equal(env.wgcRunner.getActiveBridge(), null);
  } finally {
    await svc.dispose();
    fs.rmSync(env.tmp, { recursive: true, force: true });
  }
});

test('we-scene-props-set dirtyKeys merges only dirty keys and exiting wallpaper mode falls back empty preWallpaperTheme to auto', async (t) => {
  const tmp = makeTmp('prism-we-dirty-');
  const steamRoot = path.join(tmp, 'steam', '431960');
  const sceneDir = path.join(steamRoot, '998877');
  makeJpg(path.join(sceneDir, 'preview.jpg'));
  fs.writeFileSync(path.join(sceneDir, 'project.json'), JSON.stringify({
    title: 'Dirty Merge Scene',
    type: 'scene',
    preview: 'preview.jpg',
    general: {
      properties: {
        speed: { type: 'slider', value: 1, min: 0, max: 5 },
        bloom: { type: 'slider', value: 2, min: 0, max: 5 },
      },
    },
  }));
  const svc = createWallpaperService({ baseDir: tmp, configPath: path.join(tmp, 'wallpaper.json') });
  t.after(async () => {
    await svc.dispose();
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  await svc.handleRpc('authorize-steam', { path: steamRoot });
  await svc.handleRpc('scan-steam');

  // First writer updates bloom=4
  const first = await svc.handleRpc('we-scene-props-set', { workshopId: '998877', properties: { speed: 1, bloom: 4 }, dirtyKeys: ['bloom'] });
  assert.equal(first.ok, true, first.error);
  assert.equal(first.values.bloom, 4);

  // Second writer sends stale bloom=2 in properties, but dirtyKeys=['speed'] must only merge speed=3 and preserve bloom=4
  const second = await svc.handleRpc('we-scene-props-set', { workshopId: '998877', properties: { speed: 3, bloom: 2, __proto__: { polluted: true } }, dirtyKeys: ['speed', '__proto__'] });
  assert.equal(second.ok, true, second.error);
  assert.equal(second.values.speed, 3);
  assert.equal(second.values.bloom, 4);
  assert.equal(({}).polluted, undefined);

  // Exiting wallpaper mode with empty preWallpaperTheme falls back to 'auto'
  const exited = await svc.handleRpc('save-config', { enabled: false, preWallpaperTheme: '' });
  assert.equal(exited.ok, true);
  assert.equal(exited.config.enabled, false);
  assert.equal(exited.config.preWallpaperTheme, 'auto');
});
