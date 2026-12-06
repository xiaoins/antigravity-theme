import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { createRequire } from 'node:module';
import { createSettingsMiniDom } from './helpers/mini-dom.mjs';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(import.meta.dirname, '..');

const liveSceneMod = require(path.join(ROOT, 'vendor', 'wallpaper', 'live-scene-stage.js'));
const wpClientMod = require(path.join(ROOT, 'vendor', 'wallpaper', 'wallpaper-client.js'));
const { computeAspectMatchedSceneSize } = await import('../src/daemon/wallpaper-wgc-runner.mjs');
const { installLocalEngineDlc } = await import('../src/daemon/dlc-manager-service.mjs');
const { createWallpaperService } = await import('../vendor/wallpaper/wallpaper-service.mjs');

const { mapClientPointToSceneNormalized, parseObjectPosition } = liveSceneMod;

function makeCanvasMock({ rect, width = 1920, height = 1080, objectFit = 'cover', objectPosition = '50% 50%' }) {
  return {
    width,
    height,
    getBoundingClientRect: () => ({ ...rect }),
    ownerDocument: {
      defaultView: {
        getComputedStyle: () => ({ objectFit, objectPosition }),
      },
    },
  };
}

function forwardPoint({ rect, srcW, srcH, objectFit = 'cover', objectPosition = '50% 50%', u, v }) {
  const pos = parseObjectPosition(objectPosition);
  const boxW = rect.width, boxH = rect.height;
  let renW = boxW, renH = boxH;
  if (objectFit === 'contain') { const s = Math.min(boxW / srcW, boxH / srcH); renW = srcW * s; renH = srcH * s; }
  else if (objectFit === 'none') { renW = srcW; renH = srcH; }
  else if (objectFit === 'scale-down') { const s = Math.min(1, boxW / srcW, boxH / srcH); renW = srcW * s; renH = srcH * s; }
  else if (objectFit !== 'fill') { const s = Math.max(boxW / srcW, boxH / srcH); renW = srcW * s; renH = srcH * s; }
  const dx = (boxW - renW) * pos.px + pos.lx;
  const dy = (boxH - renH) * pos.py + pos.ly;
  return {
    clientX: rect.left + dx + u * renW,
    clientY: rect.top + dy + v * renH,
  };
}

function assertRoundtripWithin1Px({ name, rect, srcW, srcH, objectFit, objectPosition, samples }) {
  const cv = makeCanvasMock({ rect, width: srcW, height: srcH, objectFit, objectPosition });
  for (const [u, v] of samples) {
    const { clientX, clientY } = forwardPoint({ rect, srcW, srcH, objectFit, objectPosition, u, v });
    const { nx, ny } = mapClientPointToSceneNormalized(clientX, clientY, cv, srcW, srcH);
    const errX = Math.abs(nx - u) * srcW;
    const errY = Math.abs(ny - v) * srcH;
    assert.ok(errX <= 1.0, `${name} (${u},${v}) X error ${errX.toFixed(3)}px > 1px`);
    assert.ok(errY <= 1.0, `${name} (${u},${v}) Y error ${errY.toFixed(3)}px > 1px`);
  }
}

test('mapClientPointToSceneNormalized: 16:9 标准窗与 1804x1196 非 16:9 cover 裁切 + focalY=0.42 + Dock yieldShiftX 误差 <= 1px', () => {
  // 1) 16:9 标准窗 1920x1080
  assertRoundtripWithin1Px({
    name: '1920x1080 standard',
    rect: { left: 0, top: 0, width: 1920, height: 1080 },
    srcW: 1920, srcH: 1080, objectFit: 'cover', objectPosition: '50% 42%',
    samples: [[0, 0], [0.5, 0.5], [1, 1], [0.15, 0.85], [0.92, 0.12]],
  });

  // 2) 1804x1196 非 16:9 cover + 默认 focalY=0.42 + Dock yieldShiftX=-7.74% (43.03% 42%)
  const rect1804 = { left: 0, top: 0, width: 1804, height: 1196 };
  const cvDock = makeCanvasMock({
    rect: rect1804, width: 1920, height: 1080,
    objectFit: 'cover', objectPosition: 'calc(50.77% + -7.74%) 42%',
  });
  // 可见最左缘 (clientX=0) 与最右缘 (clientX=1804) 精确对应源纹理裁切边界
  const leftEdge = mapClientPointToSceneNormalized(0, 0, cvDock, 1920, 1080);
  const rightEdge = mapClientPointToSceneNormalized(1804, 1196, cvDock, 1920, 1080);
  const renW = 1920 * (1196 / 1080);
  const dx = (1804 - renW) * 0.4303;
  assert.ok(Math.abs(leftEdge.nx * 1920 - ((-dx / renW) * 1920)) <= 1.0);
  assert.ok(Math.abs(rightEdge.nx * 1920 - (((1804 - dx) / renW) * 1920)) <= 1.0);
  assert.equal(leftEdge.ny, 0);
  assert.equal(rightEdge.ny, 1);

  assertRoundtripWithin1Px({
    name: '1804x1196 cover Dock open',
    rect: rect1804, srcW: 1920, srcH: 1080, objectFit: 'cover', objectPosition: '43.03% 42%',
    samples: [[0.1, 0.05], [0.5, 0.5], [0.88, 0.95], [0.25, 0.42]],
  });

  // 3) 2560x1080 超宽 21:9 cover 触发纵轴 focalY=0.42 裁切偏移
  assertRoundtripWithin1Px({
    name: '2560x1080 cover focalY=0.42',
    rect: { left: 0, top: 0, width: 2560, height: 1080 },
    srcW: 1920, srcH: 1080, objectFit: 'cover', objectPosition: '43.03% 42%',
    samples: [[0.02, 0.15], [0.5, 0.5], [0.98, 0.80]],
  });
});

test('mapClientPointToSceneNormalized: contain 留黑边钳位、fill/none/scale-down 与 stageEl 视差 scale(1.022)+translate3d+blurPad 吸收', () => {
  // 1) contain 模式 1804x1196 (上下留黑边：上 76.125px，下 105.125px)
  const cvContain = makeCanvasMock({
    rect: { left: 0, top: 0, width: 1804, height: 1196 },
    width: 1920, height: 1080, objectFit: 'contain', objectPosition: '43.03% 42%',
  });
  const topBar = mapClientPointToSceneNormalized(902, 20, cvContain, 1920, 1080);
  const botBar = mapClientPointToSceneNormalized(902, 1180, cvContain, 1920, 1080);
  assert.equal(topBar.ny, 0);
  assert.equal(botBar.ny, 1);
  assertRoundtripWithin1Px({
    name: '1804x1196 contain',
    rect: { left: 0, top: 0, width: 1804, height: 1196 },
    srcW: 1920, srcH: 1080, objectFit: 'contain', objectPosition: '43.03% 42%',
    samples: [[0, 0], [0.5, 0.5], [1, 1]],
  });

  // 2) stageEl 开启 blurPad=48px + 视差 scale(1.022) + translate3d(6px, -4px, 0)
  // 原始 stage 盒为 (-48, -48, 2016, 1176)，围绕中心 (960, 540) 缩放 1.022 并平移 (+6, -4)
  const blurPad = 48, pScale = 1.022, tx = 6, ty = -4;
  const baseW = 1920 + 2 * blurPad, baseH = 1080 + 2 * blurPad;
  const scaledW = baseW * pScale, scaledH = baseH * pScale;
  const cxCenter = 960 + tx, cyCenter = 540 + ty;
  const parallaxRect = {
    left: cxCenter - scaledW / 2,
    top: cyCenter - scaledH / 2,
    width: scaledW,
    height: scaledH,
  };
  assertRoundtripWithin1Px({
    name: 'parallax scale(1.022)+translate3d(6,-4)+blurPad=48',
    rect: parallaxRect, srcW: 1920, srcH: 1080, objectFit: 'cover', objectPosition: '43.03% 42%',
    samples: [[0.08, 0.12], [0.5, 0.5], [0.92, 0.88]],
  });

  // 3) fill / none / 像素偏移 / 关键字
  assertRoundtripWithin1Px({
    name: 'fill',
    rect: { left: 10, top: 20, width: 1000, height: 800 },
    srcW: 1920, srcH: 1080, objectFit: 'fill', objectPosition: '50% 50%',
    samples: [[0, 0], [0.3, 0.7], [1, 1]],
  });
  assertRoundtripWithin1Px({
    name: 'none + calc px',
    rect: { left: 0, top: 0, width: 1200, height: 900 },
    srcW: 800, srcH: 600, objectFit: 'none', objectPosition: 'calc(50% + 20px) top',
    samples: [[0, 0], [0.5, 0.5], [1, 1]],
  });
});

test('live-scene-stage forwardPointer 与 wallpaper-runtime 指针热路径 0 每帧回流（短周期缓存 + resize 刷新）', () => {
  const { doc } = createSettingsMiniDom();
  const winListeners = new Map();
  const docListeners = new Map();
  let now = 1000;
  let rectReadCount = 0;
  let styleReadCount = 0;
  let boxRect = { left: 0, top: 0, width: 1804, height: 1196 };

  const origCreate = doc.createElement.bind(doc);
  doc.createElement = (tag) => {
    const el = origCreate(tag);
    el.style = { setProperty() {}, getPropertyValue: () => '', removeProperty() {} };
    if (String(tag).toLowerCase() === 'canvas') {
      el.width = 0;
      el.height = 0;
      el.getBoundingClientRect = () => { rectReadCount += 1; return { ...boxRect }; };
      el.getContext = () => ({ drawImage() {} });
    }
    return el;
  };
  doc.addEventListener = (t, fn) => { if (!docListeners.has(t)) docListeners.set(t, new Set()); docListeners.get(t).add(fn); };
  doc.removeEventListener = (t, fn) => { docListeners.get(t)?.delete(fn); };

  const wsList = [];
  class FakeWS {
    constructor(url) { this.url = url; this.readyState = 0; this.sent = []; wsList.push(this); }
    send(m) { this.sent.push(JSON.parse(m)); }
    close() { this.readyState = 3; }
    emitOpen() { this.readyState = 1; this.onopen?.({}); }
  }
  class FakeVD {
    constructor({ output }) { this.output = output; this.state = 'configured'; }
    configure() {}
    decode() { this.output({ displayWidth: 1920, displayHeight: 1080, close() {} }); }
    close() { this.state = 'closed'; }
  }
  class FakeChunk { constructor(i) { Object.assign(this, i); } }

  const rpcCalls = [];
  const fakeWin = {
    document: doc,
    innerWidth: 1804,
    innerHeight: 1196,
    Date: { now: () => now },
    setTimeout: () => 1,
    clearTimeout: () => {},
    WebSocket: FakeWS,
    VideoDecoder: FakeVD,
    EncodedVideoChunk: FakeChunk,
    getComputedStyle: () => { styleReadCount += 1; return { objectFit: 'cover', objectPosition: '43.03% 42%' }; },
    addEventListener: (t, fn) => { if (!winListeners.has(t)) winListeners.set(t, new Set()); winListeners.get(t).add(fn); },
    removeEventListener: (t, fn) => { winListeners.get(t)?.delete(fn); },
    __agPrismWallpaperCall: (raw) => {
      const req = JSON.parse(raw);
      rpcCalls.push(req);
      return Promise.resolve({ ok: true });
    },
  };

  const client = wpClientMod.createWallpaperClient({ window: fakeWin, document: doc });
  try {
    client.attachRuntimeModules();
    client.applyConfig({
      schemaVersion: 2,
      enabled: true,
      mediaType: 'live-scene',
      liveScene: { port: 55123, token: 'tok-coords', switchSeq: 1, width: 1920, height: 1080, workshopId: '777' },
      slotMediaMeta: { dark: { mediaType: 'live-scene', liveScene: { port: 55123, token: 'tok-coords', switchSeq: 1, width: 1920, height: 1080, workshopId: '777' } } },
      slots: { dark: { mediaType: 'live-scene', vibe: 'ambient', source: { kind: 'steam', steamId: '777' } } },
    });

    assert.ok(rpcCalls.some((r) => r.action === 'we-scene-viewport' && r.payload.viewportWidth === 1804 && r.payload.viewportHeight === 1196),
      '首次连接 live-scene 必须上报宿主视口尺寸');

    wsList[0].emitOpen();
    const firePointer = (x, y) => { for (const fn of docListeners.get('pointermove') || []) fn({ clientX: x, clientY: y }); };

    // 100ms 窗口内连续 6 次 pointermove（跨 8ms 节流间隔）仅触发 1 次 getBoundingClientRect / getComputedStyle
    firePointer(0, 0);
    for (let i = 1; i <= 5; i++) {
      now += 10;
      firePointer(i * 100, i * 50);
    }
    assert.equal(rectReadCount, 1, '100ms 缓存窗口内多次 pointermove 仅读 1 次 getBoundingClientRect');
    assert.equal(styleReadCount, 1, '100ms 缓存窗口内多次 pointermove 仅读 1 次 getComputedStyle');

    const mouseMsgs = wsList[0].sent.filter((m) => m.type === 'mouse');
    assert.equal(mouseMsgs.length, 6);
    // 验证第 1 个坐标 (0,0) 逆映射命中裁切左缘 (~0.0652)，而非裸除 0
    assert.ok(Math.abs(mouseMsgs[0].nx - 0.0652) <= 0.001, `expected ~0.0652, got ${mouseMsgs[0].nx}`);

    // resize 触发缓存失效并在窗口尺寸变化时再次上报视口尺寸
    boxRect = { left: 0, top: 0, width: 2560, height: 1080 };
    fakeWin.innerWidth = 2560;
    fakeWin.innerHeight = 1080;
    for (const fn of winListeners.get('resize') || []) fn();
    now += 10;
    firePointer(1280, 0);
    assert.equal(rectReadCount, 2, 'resize 后必须刷新缓存的 getBoundingClientRect');
    const lastMouse = wsList[0].sent.filter((m) => m.type === 'mouse').pop();
    assert.ok(Math.abs(lastMouse.ny - 0.105) <= 0.002, `2560x1080 top edge expected ~0.105, got ${lastMouse.ny}`);
    assert.ok(rpcCalls.some((r) => r.action === 'we-scene-viewport' && r.payload.viewportWidth === 2560 && r.payload.viewportHeight === 1080));
  } finally {
    client.destroy();
  }
});

test('live-scene-stage 指针热路径跨 500ms+ 与多帧同分辨率解码 0 回流，仅 ResizeObserver / resize / 分辨率变化刷新且 destroy 释放', () => {
  const { doc } = createSettingsMiniDom();
  const stageEl = doc.createElement('div');
  doc.body.appendChild(stageEl);
  let now = 2000;
  let rectReadCount = 0;
  let styleReadCount = 0;
  let boxRect = { left: 0, top: 0, width: 1920, height: 1080 };

  const origCreate = doc.createElement.bind(doc);
  doc.createElement = (tag) => {
    const el = origCreate(tag);
    el.style = { setProperty() {}, getPropertyValue: () => '', removeProperty() {} };
    if (String(tag).toLowerCase() === 'canvas') {
      el.width = 0;
      el.height = 0;
      el.getBoundingClientRect = () => { rectReadCount += 1; return { ...boxRect }; };
      el.getContext = () => ({ drawImage() {} });
    }
    return el;
  };

  const roInstances = [];
  class FakeResizeObserver {
    constructor(cb) {
      this.cb = cb;
      this.observed = [];
      this.disconnected = false;
      roInstances.push(this);
    }
    observe(target) { this.observed.push(target); }
    disconnect() { this.disconnected = true; }
    trigger() { if (!this.disconnected) this.cb([]); }
  }

  const wsList = [];
  class FakeWS {
    constructor() { this.readyState = 0; this.sent = []; wsList.push(this); }
    send(m) { this.sent.push(JSON.parse(m)); }
    close() { this.readyState = 3; }
    emitOpen() { this.readyState = 1; this.onopen?.({}); }
    emitFrame(buf) { this.onmessage?.({ data: buf }); }
  }
  let frameW = 1920;
  let frameH = 1080;
  class FakeVD {
    constructor({ output }) { this.output = output; this.state = 'configured'; }
    configure() {}
    decode() { this.output({ displayWidth: frameW, displayHeight: frameH, close() {} }); }
    close() { this.state = 'closed'; }
  }
  class FakeChunk { constructor(i) { Object.assign(this, i); } }

  const makePacket = (isKey, w, h, tsMs) => {
    const buf = new ArrayBuffer(15);
    const dv = new DataView(buf);
    dv.setUint8(0, 0x01);
    dv.setUint8(1, isKey ? 1 : 0);
    dv.setUint16(2, w, true);
    dv.setUint16(4, h, true);
    dv.setUint32(6, tsMs, true);
    new Uint8Array(buf, 10).set([0, 0, 0, 1, isKey ? 0x65 : 0x41]);
    return buf;
  };

  const fakeWin = {
    document: doc,
    innerWidth: 1920,
    innerHeight: 1080,
    Date: { now: () => now },
    setTimeout: () => 1,
    clearTimeout: () => {},
    ResizeObserver: FakeResizeObserver,
    getComputedStyle: () => { styleReadCount += 1; return { objectFit: 'cover', objectPosition: '50% 50%' }; },
    addEventListener() {},
    removeEventListener() {},
  };
  doc.defaultView = fakeWin;

  const ctl = liveSceneMod.createLiveSceneController({
    window: fakeWin,
    document: doc,
    stageEl,
    liveScene: { port: 55200, token: 'tok-hotpath', width: 1920, height: 1080, fps: 60 },
    useWorker: false,
    WebSocketImpl: FakeWS,
    VideoDecoderImpl: FakeVD,
    EncodedVideoChunkImpl: FakeChunk,
  });

  try {
    assert.equal(roInstances.length, 1, 'Must attach ResizeObserver on mount');
    assert.equal(roInstances[0].observed.includes(stageEl), true);
    assert.equal(roInstances[0].observed.includes(ctl.canvas), true);

    wsList[0].emitOpen();
    // First key frame reveals canvas (invalidates geometry once before first pointer read)
    wsList[0].emitFrame(makePacket(true, 1920, 1080, 16));
    assert.equal(ctl.hasFirstFrame(), true);

    // Initial pointer read warms geometry cache once
    ctl.forwardPointer(100, 100);
    assert.equal(rectReadCount, 1);
    assert.equal(styleReadCount, 1);

    // 500ms+ continuous pointermove interleaved with 15 same-resolution decoded frames -> ZERO extra reflows
    for (let i = 1; i <= 15; i++) {
      now += 40;
      wsList[0].emitFrame(makePacket(false, 1920, 1080, 16 + i * 33));
      ctl.forwardPointer(100 + i * 50, 100 + i * 20);
    }
    assert.equal(rectReadCount, 1, '500ms+ continuous pointermove + same-resolution frames must NOT re-read getBoundingClientRect');
    assert.equal(styleReadCount, 1, '500ms+ continuous pointermove + same-resolution frames must NOT re-read getComputedStyle');

    // ResizeObserver notification refreshes geometry cache to 2
    boxRect = { left: 0, top: 0, width: 1600, height: 900 };
    roInstances[0].trigger();
    now += 20;
    ctl.forwardPointer(800, 450);
    assert.equal(rectReadCount, 2, 'ResizeObserver callback must invalidate and refresh getBoundingClientRect');
    assert.equal(styleReadCount, 2, 'ResizeObserver callback must invalidate and refresh getComputedStyle');

    // Explicit invalidateGeometry() refreshes to 3
    ctl.invalidateGeometry();
    now += 20;
    ctl.forwardPointer(400, 225);
    assert.equal(rectReadCount, 3, 'invalidateGeometry() must refresh getBoundingClientRect');
    assert.equal(styleReadCount, 3, 'invalidateGeometry() must refresh getComputedStyle');

    // Resolution change on decoded frame refreshes to 4
    frameW = 2560;
    frameH = 1440;
    wsList[0].emitFrame(makePacket(true, 2560, 1440, 999));
    now += 20;
    ctl.forwardPointer(800, 450);
    assert.equal(rectReadCount, 4, 'Frame resolution change must invalidate and refresh geometry');
    assert.equal(styleReadCount, 4);
  } finally {
    ctl.destroy();
  }
  assert.equal(roInstances[0].disconnected, true, 'destroy() must disconnect ResizeObserver to prevent leaks');
});

test('computeAspectMatchedSceneSize: 偶数对齐、1280x720 封顶不放大与缺失参数回退 1280x720', () => {
  assert.deepEqual(computeAspectMatchedSceneSize(1804, 1196), { width: 1086, height: 720 });
  assert.deepEqual(computeAspectMatchedSceneSize(1920, 1080), { width: 1280, height: 720 });
  assert.deepEqual(computeAspectMatchedSceneSize(1280, 720), { width: 1280, height: 720 });
  assert.deepEqual(computeAspectMatchedSceneSize(960, 540), { width: 960, height: 540 });
  assert.deepEqual(computeAspectMatchedSceneSize(1920, 1080, 1920, 1080), { width: 1920, height: 1080 });
  assert.deepEqual(computeAspectMatchedSceneSize(1920, 1149), { width: 1202, height: 720 });
  assert.deepEqual(computeAspectMatchedSceneSize(2560, 1080), { width: 1280, height: 540 });
  assert.deepEqual(computeAspectMatchedSceneSize(800, 1200), { width: 480, height: 720 });
  assert.deepEqual(computeAspectMatchedSceneSize(300, 2000), { width: 160, height: 720 });
  assert.deepEqual(computeAspectMatchedSceneSize(4000, 300), { width: 1280, height: 96 });
  assert.deepEqual(computeAspectMatchedSceneSize(undefined, undefined), { width: 1280, height: 720 });
  assert.deepEqual(computeAspectMatchedSceneSize(0, -100), { width: 1280, height: 720 });
  assert.deepEqual(computeAspectMatchedSceneSize(NaN, 1080), { width: 1280, height: 720 });
});

test('wallpaper-service 与 we-scene-rpc 视口匹配分辨率联动（select-steam / we-scene-viewport / we-scene-switch-mode）', async () => {
  const tmpRoot = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'prism-wp-vp-')));
  const steamRoot = path.join(tmpRoot, 'steam');
  const sceneDir = path.join(steamRoot, '300001');
  const dlcDir = path.join(tmpRoot, 'dlc');
  fs.mkdirSync(sceneDir, { recursive: true });
  assert.equal(installLocalEngineDlc('wallpaper-scene-engine', { baseDir: tmpRoot, dlcDir, platform: 'win32', arch: 'x64' }).ok, true);
  const mockWgcExe = path.join(tmpRoot, 'mock-bin', 'obsidian-prism-wgc-bridge.exe');
  fs.mkdirSync(path.dirname(mockWgcExe), { recursive: true });
  fs.writeFileSync(mockWgcExe, 'stub');
  fs.writeFileSync(path.join(sceneDir, 'project.json'), JSON.stringify({ title: 'Scene VP', type: 'scene', file: 'scene.json', preview: 'preview.jpg' }));
  fs.writeFileSync(path.join(sceneDir, 'preview.jpg'), Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01]));

  const startCalls = [];
  let activeBr = null;
  const mockRunner = {
    isWgcBridgeReady: () => true,
    resolveExePath: () => mockWgcExe,
    getActiveBridge: () => activeBr,
    getState: () => ({ state: activeBr ? 'ACTIVE_STREAMING' : 'IDLE', starting: false, baking: false, activeBridge: activeBr }),
    async startLiveBridge(params) {
      startCalls.push({ ...params });
      activeBr = {
        workshopId: String(params.workshopId),
        port: 56001,
        token: 'tok-vp',
        width: params.width,
        height: params.height,
        fps: params.fps || 60,
        switchSeq: startCalls.length,
        state: 'ACTIVE_STREAMING',
      };
      return { ok: true, ...activeBr, reused: false, reusedBridge: false };
    },
    async stopLiveBridge() { activeBr = null; return { ok: true, stopped: true }; },
    async enterWarmStandby() { return { ok: true, standby: true }; },
    async dispose() { activeBr = null; },
  };

  const svc = createWallpaperService({
    baseDir: tmpRoot,
    dlcDir,
    platform: 'win32',
    arch: 'x64',
    configPath: path.join(tmpRoot, 'wallpaper.json'),
    wgcRunner: mockRunner,
    weBridge: {
      computePropertiesHash: () => '000000000000',
      detectEnvironment: async () => ({ ok: true, supported: true, wgcAvailable: true, weExe: 'C:\\WE\\wallpaper64.exe', ffmpegExe: 'C:\\ffmpeg\\ffmpeg.exe', preferredEncoder: 'libx264' }),
      closeSceneWindow: async () => ({ ok: true }),
    },
  });

  try {
    await svc.handleRpc('authorize-steam', { path: steamRoot });
    await svc.handleRpc('scan-steam');

    const vpRes = await svc.handleRpc('we-scene-viewport', { viewportWidth: 1804, viewportHeight: 1196 });
    assert.equal(vpRes.ok, true);
    assert.equal(vpRes.width, 1086);
    assert.equal(vpRes.height, 720);

    const selRes = await svc.handleRpc('select-steam', { workshopId: '300001', slot: 'dark', autoEnable: true });
    assert.equal(selRes.ok, true);
    assert.equal(startCalls[0].width, 1086);
    assert.equal(startCalls[0].height, 720);

    // 小幅度窗口微调（aspect delta < 0.12）热切不改分辨率，保护编码器不重启
    const swRes = await svc.handleRpc('we-scene-switch-mode', {
      mode: 'live-wgc', workshopId: '300001', slot: 'dark', viewportWidth: 1820, viewportHeight: 1196,
    });
    assert.equal(swRes.ok, true);
    assert.equal(startCalls[1].width, 1086);
    assert.equal(startCalls[1].height, 720);

    // 校验 we-scene-viewport 全链路白名单与 prism-dock-rpc 穿透
    const { WALLPAPER_ALLOWED_ACTIONS, WALLPAPER_MUTATING_ACTIONS } = await import('../src/daemon/constants.mjs');
    const { executePrismDockAction } = await import('../src/daemon/prism-dock-rpc.mjs');
    const studioSrc = fs.readFileSync(path.join(ROOT, 'src', 'daemon', 'wallpaper-studio-server.mjs'), 'utf8');
    assert.equal(WALLPAPER_ALLOWED_ACTIONS.has('we-scene-viewport'), true, 'WALLPAPER_ALLOWED_ACTIONS must include we-scene-viewport');
    assert.equal(WALLPAPER_MUTATING_ACTIONS.has('we-scene-viewport'), false, 'we-scene-viewport must remain non-mutating');
    assert.ok(studioSrc.includes("'we-scene-viewport'"), 'wallpaper-studio-server WE_SCENE_ALLOWED_ACTIONS must include we-scene-viewport');

    const dockVpRes = await executePrismDockAction('we-scene-viewport', { viewportWidth: 1920, viewportHeight: 1080 }, {
      baseDir: tmpRoot,
      rpc: { channelOrchestrator: { ensureWallpaperService: async () => svc } },
    });
    assert.equal(dockVpRes.ok, true);
    assert.equal(dockVpRes.width, 1280);
    assert.equal(dockVpRes.height, 720);
  } finally {
    await svc.dispose();
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});
