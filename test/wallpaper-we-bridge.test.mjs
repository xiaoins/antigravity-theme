import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';

import {
  DEFAULT_WE_WINDOW_TITLE,
  FORBIDDEN_GLOBAL_WE_COMMANDS,
  WORKSHOP_ID_RE,
  assertSafeWeArgs,
  buildApplyPropertiesArgs,
  buildCloseWallpaperArgs,
  buildOpenWallpaperArgs,
  computePropertiesHash,
  createWeBridgeService,
  detectWeEnvironment,
  execWeCommand,
  loadSceneProperties,
  parseFfmpegProgressSeconds,
  parseSteamLibraryFoldersForApp,
  saveSceneProperties,
} from '../src/daemon/wallpaper-we-bridge.mjs';

function makeTempDir(prefix = 'prism-we-bridge-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function createFakeChildProcess() {
  const proc = new EventEmitter();
  proc.stdout = new EventEmitter();
  proc.stderr = new EventEmitter();
  proc.killed = false;
  proc.kill = () => {
    proc.killed = true;
    queueMicrotask(() => proc.emit('close', null, 'SIGTERM'));
    return true;
  };
  return proc;
}

test('CLI 参数构造：openWallpaper / applyProperties RAW~(...)~END / closeWallpaper -location', () => {
  assert.equal(DEFAULT_WE_WINDOW_TITLE, 'ObsidianPrismScene');

  const openArgs = buildOpenWallpaperArgs({
    projectJsonPath: 'D:\\SteamLibrary\\steamapps\\workshop\\content\\431960\\2841234567\\project.json',
  });
  assert.deepEqual(openArgs, [
    '-control', 'openWallpaper',
    '-file', 'D:\\SteamLibrary\\steamapps\\workshop\\content\\431960\\2841234567\\project.json',
    '-playInWindow', 'ObsidianPrismScene',
    '-width', '1920',
    '-height', '1080',
    '-borderless', 'true',
    '-x', '-32000',
    '-y', '-32000',
  ]);
  assert.equal(openArgs.includes('-activate'), false, '默认绝不附加 -activate');
  assert.equal(openArgs.includes('false'), false, '不得回传遗留的 activate false 值');

  const activateArgs = buildOpenWallpaperArgs({
    projectJsonPath: 'D:\\Workshop\\1\\project.json',
    activate: true,
  });
  const activateIdx = activateArgs.indexOf('-activate');
  assert.ok(activateIdx > 0, '显式 activate:true 才附加 -activate');
  assert.equal(['true', 'false'].includes(activateArgs[activateIdx + 1]), false, '-activate 必须为无值开关');

  // 默认离屏压底：edgePosition:false 仍强制注入 -32000/-32000
  const noEdgeArgs = buildOpenWallpaperArgs({
    projectJsonPath: 'D:\\Workshop\\1\\project.json',
    edgePosition: false,
  });
  assert.equal(noEdgeArgs[noEdgeArgs.indexOf('-x') + 1], '-32000');
  assert.equal(noEdgeArgs[noEdgeArgs.indexOf('-y') + 1], '-32000');

  const customDimEdgeArgs = buildOpenWallpaperArgs({
    projectJsonPath: 'D:\\Workshop\\1\\project.json',
    width: 2560,
    height: 1440,
    edgePosition: true,
  });
  assert.equal(customDimEdgeArgs[customDimEdgeArgs.indexOf('-x') + 1], '2559');
  assert.equal(customDimEdgeArgs[customDimEdgeArgs.indexOf('-y') + 1], '1439');

  const explicitXYArgs = buildOpenWallpaperArgs({
    projectJsonPath: 'D:\\Workshop\\1\\project.json',
    x: 3839,
    y: -100,
    edgePosition: false,
  });
  assert.equal(explicitXYArgs[explicitXYArgs.indexOf('-x') + 1], '3839');
  assert.equal(explicitXYArgs[explicitXYArgs.indexOf('-y') + 1], '-100');

  const props = {
    schemecolor: '0.1 0.5 0.9',
    custom_text: 'Hello "Prism" & World',
    bloom: true,
    speed: 1.5,
  };
  const applyArgs = buildApplyPropertiesArgs({ properties: props });
  assert.deepEqual(applyArgs.slice(0, 5), [
    '-control', 'applyProperties',
    '-location', 'ObsidianPrismScene',
    '-properties',
  ]);
  const rawPayload = applyArgs[5];
  assert.ok(rawPayload.startsWith('RAW~(') && rawPayload.endsWith(')~END'));
  // 确保 JSON 未被 shell 转义破坏，可无损还原
  const parsed = JSON.parse(rawPayload.slice(5, -5));
  assert.deepEqual(parsed, props);

  const closeArgs = buildCloseWallpaperArgs();
  assert.deepEqual(closeArgs, ['-control', 'closeWallpaper', '-location', 'ObsidianPrismScene']);
});

test('FORBIDDEN_GLOBAL_WE_COMMANDS 严格拦截，绝不调用全局 pause/play/stop/mute/unmute', async () => {
  assert.deepEqual(
    [...FORBIDDEN_GLOBAL_WE_COMMANDS].sort(),
    ['mute', 'pause', 'play', 'stop', 'unmute']
  );

  let invoked = 0;
  const mockExecFile = () => {
    invoked += 1;
  };

  for (const cmd of ['pause', 'play', 'stop', 'mute', 'unmute', 'PAUSE', 'Stop', 'MUTE']) {
    assert.throws(() => assertSafeWeArgs(['-control', cmd]), /Forbidden global Wallpaper Engine command/i);
    await assert.rejects(
      () => execWeCommand('C:\\WE\\wallpaper64.exe', ['-control', cmd], { execFileImpl: mockExecFile }),
      /Forbidden global Wallpaper Engine command/i
    );
  }
  // 缺少定向隔离参数同样拒绝
  assert.throws(() => assertSafeWeArgs(['-control', 'openWallpaper', '-file', 'a.json']), /-playInWindow/i);
  assert.throws(() => assertSafeWeArgs(['-control', 'closeWallpaper']), /-location/i);
  assert.throws(() => assertSafeWeArgs(['-control', 'applyProperties', '-properties', 'RAW~({})~END']), /-location/i);
  assert.equal(invoked, 0, '任何被拦截的命令绝不能触达 execFile');
});

test('detectWeEnvironment 非 win32 优雅降级返回 unsupported', async () => {
  const macRes = await detectWeEnvironment({ platform: 'darwin' });
  assert.equal(macRes.ok, true);
  assert.equal(macRes.supported, false);
  assert.equal(macRes.platform, 'darwin');
  assert.equal(macRes.engineMode, 'unsupported');
  assert.equal(macRes.reason, 'windows_only');
});

test('detectWeEnvironment 优先级：HKCU 优先于缺失 exe 的过期 HKLM + version.json + NVENC/libx264 + baked-loop', async () => {
  const hkcuExe = 'E:\\Games\\wallpaper_engine\\wallpaper64.exe';
  const versionPath = 'E:\\Games\\wallpaper_engine\\version.json';
  const ffmpegExe = 'C:\\Users\\Demo\\AppData\\Local\\Microsoft\\WinGet\\Links\\ffmpeg.exe';
  const existingFiles = new Set([hkcuExe, versionPath, ffmpegExe].map((p) => p.toLowerCase()));

  const execFileImpl = (file, args, _opts, cb) => {
    if (file === 'reg.exe' && args[1] === 'HKCU\\Software\\WallpaperEngine') {
      cb(null, `\r\nHKEY_CURRENT_USER\\Software\\WallpaperEngine\r\n    installPath    REG_SZ    ${hkcuExe}\r\n`, '');
      return;
    }
    if (file === 'reg.exe' && args[1].includes('Uninstall\\Steam App 431960')) {
      cb(null, '\r\n    InstallLocation    REG_SZ    C:\\OldDeletedDrive\\wallpaper_engine\r\n', '');
      return;
    }
    if (file === 'where.exe') {
      cb(new Error('not in PATH'), '', '');
      return;
    }
    if (file === ffmpegExe && args.includes('-encoders')) {
      cb(null, ' V....D libx264              libx264 H.264\n V....D h264_nvenc           NVIDIA NVENC H.264\n', '');
      return;
    }
    if (file === ffmpegExe && args.includes('-devices')) {
      cb(null, ' D  gdigrab         GDI API Windows frame grabber\n', '');
      return;
    }
    if (file === ffmpegExe && args.includes('-filters')) {
      cb(null, ' .. ddagrab           ->V       Grab Windows Desktop via Desktop Duplication API\n', '');
      return;
    }
    cb(new Error(`unexpected command: ${file}`), '', '');
  };

  const res = await detectWeEnvironment({
    platform: 'win32',
    execFileImpl,
    existsSync: (p) => existingFiles.has(String(p).toLowerCase()),
    readFileSync: (p) => {
      if (String(p).toLowerCase() === versionPath.toLowerCase()) {
        return JSON.stringify({ version: '2.5.28' });
      }
      throw new Error('ENOENT');
    },
    env: { LOCALAPPDATA: 'C:\\Users\\Demo\\AppData\\Local', PATH: '' },
    dlcDir: 'C:\\PrismData\\dlc',
  });

  assert.equal(res.ok, true);
  assert.equal(res.supported, true);
  assert.equal(res.weExe, hkcuExe);
  assert.equal(res.weSource, 'hkcu_registry');
  assert.equal(res.weVersion, '2.5.28');
  assert.equal(res.ffmpegExe, ffmpegExe);
  assert.equal(res.encoders.h264_nvenc, true);
  assert.equal(res.encoders.libx264, true);
  assert.equal(res.preferredEncoder, 'h264_nvenc');
  assert.equal(res.captureModes.gdigrab, true);
  assert.equal(res.captureModes.ddagrab, true);
  assert.equal(res.wgcAvailable, false);
  assert.equal(res.engineMode, 'baked-loop');
  assert.match(res.capabilityNote, /Wave K2|循环/);
  assert.equal(res.readyToRender, true);
});

test('detectWeEnvironment：Steam libraryfolders.vdf 精准定位 AppID 431960 + 过期 HKLM 不误判 + WGC live-wgc 检测', async () => {
  const vdfText = `
"libraryfolders"
{
  "0"
  {
    "path"    "C:\\\\Program Files (x86)\\\\Steam"
    "apps"
    {
      "228980"    "1000"
    }
  }
  "1"
  {
    "path"    "D:\\\\SteamLibrary"
    "apps"
    {
      "431960"    "987654321"
    }
  }
}
`;
  const parsedVdf = parseSteamLibraryFoldersForApp(vdfText, '431960');
  assert.deepEqual(parsedVdf.matchedRoots, ['D:\\SteamLibrary']);
  assert.deepEqual(parsedVdf.allRoots, ['C:\\Program Files (x86)\\Steam', 'D:\\SteamLibrary']);

  const vdfFile = 'C:\\Program Files (x86)\\Steam\\steamapps\\libraryfolders.vdf';
  const steamWeExe = 'D:\\SteamLibrary\\steamapps\\common\\wallpaper_engine\\wallpaper64.exe';
  const ffmpegExe = 'C:\\ffmpeg\\bin\\ffmpeg.exe';
  const dlcDir = path.join(os.tmpdir(), 'prism-we-bridge-dlc');
  const wgcExe = path.join(dlcDir, 'wallpaper-scene-engine', 'wgc-bridge.exe');
  const existing = new Set([vdfFile, steamWeExe, ffmpegExe, wgcExe].map((p) => p.toLowerCase()));

  const execFileImpl = (file, args, _opts, cb) => {
    if (file === 'reg.exe' && args[1] === 'HKCU\\Software\\Valve\\Steam') {
      cb(null, '\r\n    SteamPath    REG_SZ    C:/Program Files (x86)/Steam\r\n', '');
      return;
    }
    if (file === 'reg.exe') {
      cb(new Error('not found'), '', '');
      return;
    }
    if (file === 'powershell.exe') {
      cb(null, '', '');
      return;
    }
    if (file === 'where.exe') {
      cb(null, `${ffmpegExe}\r\n`, '');
      return;
    }
    if (file === ffmpegExe && args.includes('-encoders')) {
      cb(null, ' V....D libx264              libx264 H.264\n', '');
      return;
    }
    if (file === ffmpegExe && args.includes('-devices')) {
      cb(null, ' D  gdigrab         GDI API\n', '');
      return;
    }
    if (file === ffmpegExe && args.includes('-filters')) {
      cb(null, '', '');
      return;
    }
    cb(new Error('unexpected'), '', '');
  };

  const res = await detectWeEnvironment({
    platform: 'win32',
    execFileImpl,
    existsSync: (p) => existing.has(String(p).toLowerCase()),
    readFileSync: (p) => (String(p).toLowerCase() === vdfFile.toLowerCase() ? vdfText : ''),
    env: { PATH: '' },
    dlcDir,
  });

  assert.equal(res.weExe, steamWeExe);
  assert.equal(res.weSource, 'steam_libraryfolders');
  assert.equal(res.encoders.h264_nvenc, false);
  assert.equal(res.encoders.libx264, true);
  assert.equal(res.preferredEncoder, 'libx264');
  assert.equal(res.wgcAvailable, true);
  assert.equal(res.engineMode, 'live-wgc');

  // 过期 HKLM（指向磁盘不存在的 exe）不得误判为已安装
  const staleRes = await detectWeEnvironment({
    platform: 'win32',
    execFileImpl: (file, args, _opts, cb) => {
      if (file === 'reg.exe' && args[1].includes('Uninstall\\Steam App 431960')) {
        cb(null, '\r\n    InstallLocation    REG_SZ    Z:\\StaleRemoved\\wallpaper_engine\r\n', '');
        return;
      }
      cb(new Error('not found'), '', '');
    },
    existsSync: () => false,
    readFileSync: () => { throw new Error('ENOENT'); },
    env: { PATH: '' },
    dlcDir,
  });
  assert.equal(staleRes.weExe, null);
  assert.equal(staleRes.weFound, false);
  assert.equal(staleRes.engineMode, 'baked-loop');
});

test('属性持久化、WORKSHOP_ID_RE 校验、project.json 默认合并与稳定哈希', () => {
  const tmpRoot = makeTempDir();
  try {
    assert.equal(WORKSHOP_ID_RE.test('2841234567'), true);
    assert.equal(WORKSHOP_ID_RE.test('../evil'), false);
    assert.throws(() => saveSceneProperties('../evil', { a: 1 }, { baseDir: tmpRoot }), /Invalid Steam Workshop ID/);

    // 键顺序不同但语义相同的属性产生一致 12 位十六进制哈希
    const h1 = computePropertiesHash({ b: 2, a: 'hello', nested: { y: true, x: 1 } });
    const h2 = computePropertiesHash({ nested: { x: 1, y: true }, a: 'hello', b: 2 });
    assert.equal(h1, h2);
    assert.match(h1, /^[0-9a-f]{12}$/);

    const savedRes = saveSceneProperties('2841234567', { speed: 2.5, bloom: false }, { baseDir: tmpRoot });
    assert.equal(savedRes.ok, true);
    assert.equal(savedRes.path, path.join(tmpRoot, 'we-scene-props', '2841234567.json'));
    assert.deepEqual(loadSceneProperties('2841234567', { baseDir: tmpRoot }), { speed: 2.5, bloom: false });

    const projectJsonPath = path.join(tmpRoot, 'project.json');
    fs.writeFileSync(projectJsonPath, JSON.stringify({
      title: 'Test Scene',
      general: {
        properties: {
          schemecolor: { type: 'color', value: '0.2 0.3 0.4' },
          speed: { type: 'slider', value: 1.0 },
        },
      },
    }));

    const svc = createWeBridgeService({ baseDir: tmpRoot });
    const merged = svc.getSceneProperties('2841234567', projectJsonPath);
    assert.equal(merged.ok, true);
    assert.deepEqual(merged.properties, { schemecolor: '0.2 0.3 0.4', speed: 2.5, bloom: false });
    assert.equal(merged.hash, computePropertiesHash(merged.properties));
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('100ms 防抖合并：窗口内多次 applyPropertiesDebounced 合并为单次定向调用', async () => {
  const tmpRoot = makeTempDir();
  const calls = [];
  try {
    const svc = createWeBridgeService({
      baseDir: tmpRoot,
      detectEnvironmentImpl: async () => ({
        ok: true,
        supported: true,
        weExe: 'C:\\WE\\wallpaper64.exe',
        ffmpegExe: 'C:\\ffmpeg\\ffmpeg.exe',
        encoders: { h264_nvenc: true, libx264: true },
        captureModes: { gdigrab: true, ddagrab: false },
      }),
      execFileImpl: (file, args, opts, cb) => {
        calls.push({ file, args, opts });
        cb(null, '', '');
      },
    });

    const p1 = svc.applyPropertiesDebounced('10001', { speed: 1, bloom: true }, { delayMs: 80, persist: true });
    const p2 = svc.applyPropertiesDebounced('10001', { speed: 2 }, { delayMs: 80 });
    const p3 = svc.applyPropertiesDebounced('10001', { speed: 3, tint: '0.8 0.2 0.1' }, { delayMs: 80 });

    const [r1, r2, r3] = await Promise.all([p1, p2, p3]);
    assert.equal(calls.length, 1, '防抖窗口内多次调用只应拉起一次 applyProperties');
    assert.equal(r1.ok, true);
    assert.equal(r1.mergedCount, 3);
    assert.deepEqual(r2.properties, { speed: 3, bloom: true, tint: '0.8 0.2 0.1' });
    assert.deepEqual(r3.properties, r1.properties);
    if (process.platform === 'win32') {
      assert.equal(calls[0].opts.windowsVerbatimArguments, true, 'Windows applyProperties 必须透传 RAW~(...)~END 不转义内部双引号');
    }

    const payload = calls[0].args[5];
    assert.deepEqual(JSON.parse(payload.slice(5, -5)), { speed: 3, bloom: true, tint: '0.8 0.2 0.1' });
    assert.deepEqual(loadSceneProperties('10001', { baseDir: tmpRoot }), { speed: 3, bloom: true, tint: '0.8 0.2 0.1' });
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('缓存命中直接复用 + 完整 mock 录制流水线（进度解析、NVENC 回退 libx264、异常必调 closeWallpaper 与 cleanupForUninstall）', async () => {
  const tmpRoot = makeTempDir();
  const dlcDir = path.join(tmpRoot, 'dlc');
  const cacheDir = path.join(dlcDir, 'wallpaper-scene-engine', 'rendered-cache');
  fs.mkdirSync(cacheDir, { recursive: true });

  try {
    // 1) 缓存命中复用：0 次拉起 WE / ffmpeg
    const cachedProps = { glow: 0.7 };
    const cachedHash = computePropertiesHash(cachedProps);
    const cachedMp4 = path.join(cacheDir, `555001_${cachedHash}.mp4`);
    fs.writeFileSync(cachedMp4, Buffer.from('00000018ftypmp42cached-content'));

    let execCount = 0;
    let spawnCount = 0;
    const hitSvc = createWeBridgeService({
      baseDir: tmpRoot,
      dlcDir,
      warmupMs: 5,
      detectEnvironmentImpl: async () => ({
        ok: true,
        supported: true,
        weExe: 'C:\\WE\\wallpaper64.exe',
        ffmpegExe: 'C:\\ffmpeg\\ffmpeg.exe',
        encoders: { h264_nvenc: true, libx264: true },
        captureModes: { gdigrab: true, ddagrab: false },
      }),
      execFileImpl: (_f, _a, _o, cb) => { execCount += 1; cb(null, '', ''); },
      spawnImpl: () => { spawnCount += 1; return createFakeChildProcess(); },
    });

    const hitRes = await hitSvc.startSceneRender({
      workshopId: '555001',
      projectJsonPath: 'D:\\Workshop\\555001\\project.json',
      properties: cachedProps,
    });
    assert.equal(hitRes.ok, true);
    assert.equal(hitRes.cached, true);
    assert.equal(hitRes.status, 'completed');
    assert.equal(hitRes.progress, 100);
    assert.equal(hitRes.outputPath, cachedMp4);
    assert.equal(execCount, 0);
    assert.equal(spawnCount, 0);

    // 2) 完整录制流水线：NVENC 首次失败自动回退 libx264 + stderr 进度解析 + 原子 rename + finally closeWallpaper
    const weCalls = [];
    const ffCalls = [];
    const observedProgress = [];
    const pipeSvc = createWeBridgeService({
      baseDir: tmpRoot,
      dlcDir,
      warmupMs: 5,
      detectEnvironmentImpl: async () => ({
        ok: true,
        supported: true,
        weExe: 'C:\\WE\\wallpaper64.exe',
        ffmpegExe: 'C:\\ffmpeg\\ffmpeg.exe',
        encoders: { h264_nvenc: true, libx264: true },
        captureModes: { gdigrab: true, ddagrab: false },
      }),
      execFileImpl: (file, args, _opts, cb) => {
        weCalls.push({ file, args });
        cb(null, '', '');
      },
      spawnImpl: (file, args) => {
        ffCalls.push({ file, args });
        const proc = createFakeChildProcess();
        const outTmp = args[args.length - 1];
        const isNvenc = args.includes('h264_nvenc');
        queueMicrotask(() => {
          if (isNvenc) {
            proc.stderr.emit('data', 'No NVENC capable devices found\n');
            proc.emit('close', 1, null);
          } else {
            proc.stderr.emit('data', 'frame=  300 fps=60 q=20.0 time=00:00:05.00 bitrate=4000kbits/s\n');
            observedProgress.push(pipeSvc.getRenderStatus('latest').progress);
            proc.stderr.emit('data', 'frame=  600 fps=60 q=20.0 time=00:00:08.50 bitrate=4000kbits/s\n');
            observedProgress.push(pipeSvc.getRenderStatus('latest').progress);
            fs.writeFileSync(outTmp, Buffer.from('00000018ftypmp42rendered-by-libx264'));
            proc.emit('close', 0, null);
          }
        });
        return proc;
      },
    });

    const startRes = await pipeSvc.startSceneRender({
      workshopId: '555002',
      projectJsonPath: 'D:\\Workshop\\555002\\project.json',
      properties: { intensity: 0.9 },
      durationSec: 10,
      fps: 60,
    });
    assert.equal(startRes.ok, true);
    assert.equal(startRes.cached, false);

    const finalStatus = await pipeSvc.waitForRender(startRes.jobId);
    assert.equal(finalStatus.status, 'completed');
    assert.equal(finalStatus.progress, 100);
    assert.equal(finalStatus.encoder, 'libx264');
    assert.ok(fs.existsSync(finalStatus.outputPath));
    assert.deepEqual(observedProgress, [50, 85]);
    assert.equal(parseFfmpegProgressSeconds('frame=10 time=00:01:02.50 speed=1x'), 62.5);

    // 验证严格命令序列：openWallpaper -> applyProperties -> closeWallpaper
    assert.equal(weCalls.length, 3);
    assert.equal(weCalls[0].args[1], 'openWallpaper');
    assert.equal(weCalls[0].args.includes('-activate'), false, 'gdigrab 录制 openWallpaper 不得带 -activate');
    assert.equal(weCalls[0].args[weCalls[0].args.indexOf('-x') + 1], '-32000');
    assert.equal(weCalls[0].args[weCalls[0].args.indexOf('-y') + 1], '-32000');
    assert.equal(weCalls[1].args[1], 'applyProperties');
    assert.deepEqual(weCalls[2].args, ['-control', 'closeWallpaper', '-location', DEFAULT_WE_WINDOW_TITLE]);
    assert.equal(ffCalls.length, 2, 'NVENC 失败后应自动回退 libx264');
    assert.ok(ffCalls[0].args.includes('h264_nvenc'));
    assert.ok(ffCalls[1].args.includes('libx264'));

    // 3) 录制异常时仍必须调用 closeWallpaper -location，且不遗留 .part.mp4
    const errWeCalls = [];
    const failSvc = createWeBridgeService({
      baseDir: tmpRoot,
      dlcDir,
      warmupMs: 5,
      detectEnvironmentImpl: async () => ({
        ok: true,
        supported: true,
        weExe: 'C:\\WE\\wallpaper64.exe',
        ffmpegExe: 'C:\\ffmpeg\\ffmpeg.exe',
        encoders: { h264_nvenc: false, libx264: true },
        captureModes: { gdigrab: true, ddagrab: false },
      }),
      execFileImpl: (_file, args, _opts, cb) => {
        errWeCalls.push(args);
        cb(null, '', '');
      },
      spawnImpl: (_file, args) => {
        const proc = createFakeChildProcess();
        fs.writeFileSync(args[args.length - 1], Buffer.from('partial'));
        queueMicrotask(() => {
          proc.stderr.emit('data', 'fatal capture error\n');
          proc.emit('close', 1, null);
        });
        return proc;
      },
    });

    const failStart = await failSvc.startSceneRender({
      workshopId: '555003',
      projectJsonPath: 'D:\\Workshop\\555003\\project.json',
      properties: { mode: 'fail' },
    });
    const failFinal = await failSvc.waitForRender(failStart.jobId);
    assert.equal(failFinal.status, 'failed');
    assert.deepEqual(
      errWeCalls[errWeCalls.length - 1],
      ['-control', 'closeWallpaper', '-location', DEFAULT_WE_WINDOW_TITLE],
      '异常退出时 finally 必须关闭独立窗口'
    );
    const leftoverParts = fs.readdirSync(cacheDir).filter((f) => f.endsWith('.part.mp4'));
    assert.deepEqual(leftoverParts, [], '失败后不得残留 .part.mp4 临时文件');

    // 4) cancelRender 与 cleanupForUninstall（终止录制、closeWallpaper、清空 rendered-cache 及可选 clearProps）
    saveSceneProperties('555004', { keep: true }, { baseDir: tmpRoot });
    const uninstallWeCalls = [];
    let runningChild = null;
    const uninstallSvc = createWeBridgeService({
      baseDir: tmpRoot,
      dlcDir,
      warmupMs: 0,
      detectEnvironmentImpl: async () => ({
        ok: true,
        supported: true,
        weExe: 'C:\\WE\\wallpaper64.exe',
        ffmpegExe: 'C:\\ffmpeg\\ffmpeg.exe',
        encoders: { h264_nvenc: false, libx264: true },
        captureModes: { gdigrab: true, ddagrab: false },
      }),
      execFileImpl: (_file, args, _opts, cb) => {
        uninstallWeCalls.push(args);
        cb(null, '', '');
      },
      spawnImpl: () => {
        runningChild = createFakeChildProcess();
        return runningChild;
      },
    });

    const cancelStart = await uninstallSvc.startSceneRender({
      workshopId: '555004',
      projectJsonPath: 'D:\\Workshop\\555004\\project.json',
      properties: { mode: 'hang' },
    });
    // 等待流水线推进到 spawnImpl
    await new Promise((r) => setTimeout(r, 25));
    assert.ok(runningChild, '录制子进程应已启动');

    const cleanupRes = await uninstallSvc.cleanupForUninstall({ clearProps: true });
    assert.equal(cleanupRes.ok, true);
    assert.equal(cleanupRes.cancelledRender, true);
    assert.equal(cleanupRes.closedWindow, true);
    assert.equal(cleanupRes.removedCacheDir, true);
    assert.equal(cleanupRes.removedPropsDir, true);
    assert.equal(runningChild.killed, true);
    assert.equal(uninstallSvc.getRenderStatus(cancelStart.jobId).status, 'cancelled');
    assert.equal(fs.existsSync(cacheDir), false);
    assert.equal(fs.existsSync(path.join(tmpRoot, 'we-scene-props')), false);
    assert.ok(
      uninstallWeCalls.some((a) => a[1] === 'closeWallpaper' && a[3] === DEFAULT_WE_WINDOW_TITLE),
      'cleanupForUninstall 必须调用 closeWallpaper -location'
    );
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('并发锁原子占位(P1-2)、强制窗口级 gdigrab 禁整屏 ddagrab(P1-3) 与 jobs Map FIFO 上限 32(P2-6)', async () => {
  const tmpRoot = makeTempDir();
  const dlcDir = path.join(tmpRoot, 'dlc');
  const cacheDir = path.join(dlcDir, 'wallpaper-scene-engine', 'rendered-cache');
  fs.mkdirSync(cacheDir, { recursive: true });
  const ffArgsSeen = [];

  try {
    let releaseEnv;
    const envGate = new Promise((resolve) => { releaseEnv = resolve; });
    const svc = createWeBridgeService({
      baseDir: tmpRoot,
      dlcDir,
      warmupMs: 0,
      detectEnvironmentImpl: async () => {
        await envGate;
        return {
          ok: true, supported: true, weExe: 'C:\\WE\\wallpaper64.exe', ffmpegExe: 'C:\\ffmpeg\\ffmpeg.exe',
          encoders: { h264_nvenc: false, libx264: true }, captureModes: { gdigrab: true, ddagrab: true },
        };
      },
      execFileImpl: (_f, _a, _o, cb) => cb(null, '', ''),
      spawnImpl: (_file, args) => {
        ffArgsSeen.push(args);
        const proc = createFakeChildProcess();
        const outTmp = args[args.length - 1];
        queueMicrotask(() => {
          fs.writeFileSync(outTmp, Buffer.from('00000018ftypmp42ok'));
          proc.emit('close', 0, null);
        });
        return proc;
      },
    });

    // P1-2: 首个 await 前原子锁拦截并发 startSceneRender（即使传入 captureMode: 'ddagrab'）
    const p1 = svc.startSceneRender({ workshopId: '555010', projectJsonPath: 'D:\\Workshop\\555010\\project.json', captureMode: 'ddagrab' });
    const p2 = svc.startSceneRender({ workshopId: '555011', projectJsonPath: 'D:\\Workshop\\555011\\project.json', captureMode: 'ddagrab' });
    releaseEnv();
    const [r1, r2] = await Promise.all([p1, p2]);
    assert.equal(r1.ok, true);
    assert.equal(r2.ok, false);
    assert.equal(r2.error, 'render_already_running');
    await svc.waitForRender(r1.jobId);

    // P1-3: 严禁 ddagrab，强制走窗口级 gdigrab -i title=ObsidianPrismScene
    assert.equal(ffArgsSeen.length, 1);
    assert.equal(ffArgsSeen[0].includes('ddagrab'), false);
    assert.ok(ffArgsSeen[0].includes('gdigrab') && ffArgsSeen[0].includes(`title=${DEFAULT_WE_WINDOW_TITLE}`));

    // P2-6: 超过 32 条缓存命中记录自动 FIFO 淘汰最早条目
    const props = { fifo: 1 };
    const mp4Path = path.join(cacheDir, `555012_${computePropertiesHash(props)}.mp4`);
    fs.writeFileSync(mp4Path, Buffer.from('00000018ftypmp42fifo'));
    const jobIds = [];
    for (let i = 0; i < 36; i++) {
      const hit = await svc.startSceneRender({ workshopId: '555012', projectJsonPath: 'D:\\Workshop\\555012\\project.json', properties: props });
      jobIds.push(hit.jobId);
    }
    assert.equal(svc.getRenderStatus(jobIds[0]).ok, false, '最早淘汰条目应返回 job_not_found');
    assert.equal(svc.getRenderStatus(jobIds[jobIds.length - 1]).ok, true, '最新条目应保留');

    // readyToRender 收紧：仅存在 ddagrab 而无 gdigrab 时不可渲染
    const ddaOnly = await detectWeEnvironment({
      platform: 'win32',
      existsSync: (p) => ['c:\\we\\wallpaper64.exe', 'c:\\ffmpeg\\ffmpeg.exe'].includes(String(p).toLowerCase()),
      readFileSync: () => { throw new Error('ENOENT'); },
      env: { PATH: 'C:\\ffmpeg' },
      execFileImpl: (file, args, _opts, cb) => {
        if (file === 'reg.exe' && args[1] === 'HKCU\\Software\\WallpaperEngine') return cb(null, '    installPath    REG_SZ    C:\\WE\\wallpaper64.exe\r\n', '');
        if (file === 'where.exe') return cb(null, 'C:\\ffmpeg\\ffmpeg.exe\r\n', '');
        if (String(file).toLowerCase().includes('ffmpeg') && args.includes('-encoders')) return cb(null, ' V....D libx264\n', '');
        if (String(file).toLowerCase().includes('ffmpeg') && args.includes('-devices')) return cb(null, '', '');
        if (String(file).toLowerCase().includes('ffmpeg') && args.includes('-filters')) return cb(null, ' .. ddagrab ->V\n', '');
        cb(new Error('not found'), '', '');
      },
    });
    assert.equal(ddaOnly.captureModes.ddagrab, true);
    assert.equal(ddaOnly.captureModes.gdigrab, false);
    assert.equal(ddaOnly.readyToRender, false);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('applyProperties 超 1000 字符自动分批下发、带 120ms 间隔并过滤超长/HTML装饰/危险键', async () => {
  const bigProps = {};
  for (let i = 0; i < 60; i += 1) bigProps[`prop_${String(i).padStart(2, '0')}`] = `value_${i}_padding_text`;
  bigProps.oversizedSingle = 'x'.repeat(1100);
  bigProps['x'.repeat(65)] = true;
  bigProps['<img src="banner.png">'] = true;
  bigProps['imgsrchttps://example.com/bg'] = 1;
  bigProps['bad"key'] = 1;
  bigProps['injectRAW~('] = 2;

  const args = buildApplyPropertiesArgs({ windowTitle: 'ObsidianPrismScene', properties: bigProps });
  const seen = [];
  await execWeCommand('C:\\WE\\wallpaper64.exe', args, {
    batchDelayMs: 5,
    execFileImpl: (_file, batchArgs, _opts, cb) => {
      const pIdx = batchArgs.indexOf('-properties');
      seen.push(String(batchArgs[pIdx + 1] || ''));
      cb(null, '', '');
    },
  });

  assert.ok(seen.length >= 3, `应拆成 >=3 个子批次，实际 ${seen.length}`);
  const merged = {};
  for (const raw of seen) {
    assert.ok(raw.length <= 1000, `单批长度 ${raw.length} 不得超过 1000`);
    assert.ok(raw.startsWith('RAW~(') && raw.endsWith(')~END'));
    Object.assign(merged, JSON.parse(raw.slice(5, -5)));
  }
  assert.equal(merged.prop_00, 'value_0_padding_text');
  assert.equal(merged.prop_59, 'value_59_padding_text');
  assert.equal('oversizedSingle' in merged, false);
  assert.equal('x'.repeat(65) in merged, false);
  assert.equal('<img src="banner.png">' in merged, false);
  assert.equal('imgsrchttps://example.com/bg' in merged, false);
  assert.equal('bad"key' in merged, false);
  assert.equal('injectRAW~(' in merged, false);
});

test('cleanupForUninstall 递增 propEpoch 并等待在途 applyPropertiesDebounced 排干后再删目录', async () => {
  const tmpRoot = makeTempDir('prism-we-drain-');
  const dlcDir = path.join(tmpRoot, 'dlc');
  fs.mkdirSync(path.join(dlcDir, 'wallpaper-scene-engine', 'rendered-cache'), { recursive: true });
  saveSceneProperties('660001', { speed: 1 }, { baseDir: tmpRoot });

  let execCalls = 0;
  let releaseDetect;
  let detectStarted;
  const detectEntered = new Promise((r) => { detectStarted = r; });
  const detectGate = new Promise((r) => { releaseDetect = r; });
  const events = [];

  try {
    const svc = createWeBridgeService({
      baseDir: tmpRoot,
      dlcDir,
      warmupMs: 0,
      detectEnvironmentImpl: async () => {
        events.push('detect_start');
        detectStarted();
        await detectGate;
        events.push('detect_end');
        return {
          ok: true,
          supported: true,
          weExe: 'C:\\WE\\wallpaper64.exe',
          ffmpegExe: 'C:\\ffmpeg\\ffmpeg.exe',
          encoders: { h264_nvenc: false, libx264: true },
          captureModes: { gdigrab: true, ddagrab: false },
        };
      },
      execFileImpl: (_file, args, _opts, cb) => {
        if (Array.isArray(args) && args.includes('applyProperties')) execCalls += 1;
        cb(null, '', '');
      },
    });

    // 1) 待触发防抖桶 + 已进入 detectEnvironment 的在途任务
    const pendingBucketP = svc.applyPropertiesDebounced('660002', { bloom: true }, { delayMs: 500, persist: true });
    const inflightP = svc.applyPropertiesDebounced('660001', { speed: 9 }, { delayMs: 5, persist: true });
    await detectEntered;

    let cleanupResolved = false;
    const cleanupP = svc.cleanupForUninstall({ clearProps: true }).then((res) => {
      cleanupResolved = true;
      events.push('cleanup_done');
      return res;
    });

    // pendingBucketP 立即取消；在途任务未结束前 cleanupForUninstall 必须阻塞等待排干
    const pendingRes = await pendingBucketP;
    assert.equal(pendingRes.ok, false);
    assert.equal(pendingRes.cancelled, true);
    await new Promise((r) => setTimeout(r, 25));
    assert.equal(cleanupResolved, false, '在途 applyPropertiesDebounced 未排干前不得继续删目录');

    releaseDetect();
    const [inflightRes, cleanupRes] = await Promise.all([inflightP, cleanupP]);
    assert.equal(inflightRes.ok, false);
    assert.equal(inflightRes.cancelled, true);
    assert.equal(execCalls, 0, 'propEpoch 过期后不得再下发 applyProperties');
    assert.equal(cleanupRes.ok, true);
    assert.equal(cleanupRes.removedCacheDir, true);
    assert.equal(cleanupRes.removedPropsDir, true);
    assert.equal(fs.existsSync(path.join(tmpRoot, 'we-scene-props')), false);
    assert.ok(events.indexOf('detect_end') < events.indexOf('cleanup_done'));
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});
