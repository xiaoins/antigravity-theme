import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import { createSettingsMiniDom } from './helpers/mini-dom.mjs';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(import.meta.dirname, '..');
const {
  parseLiveSceneFrameHeader,
  createLiveSceneController,
  BACKOFF_MS,
  LIVE_SCENE_WORKER_SRC,
} = require(path.join(ROOT, 'vendor', 'wallpaper', 'live-scene-stage.js'));
const { createLivingStageController } = require(path.join(ROOT, 'vendor', 'wallpaper', 'living-stage.js'));
const { WALLPAPER_L1_RUNTIME_FILES } = require(path.join(ROOT, 'src', 'channels', 'builders-wallpaper.cjs'));
const { buildWePropsBundleExpression } = require(path.join(ROOT, 'src', 'channels', 'builders-prism-dock.cjs'));

function buildFramePacket({ type = 0x01, flags = 1, width = 1920, height = 1080, tsMs = 1234, payload = [0, 0, 0, 1, 0x65] } = {}) {
  const pay = Uint8Array.from(payload);
  const buf = new ArrayBuffer(10 + pay.byteLength);
  const dv = new DataView(buf);
  dv.setUint8(0, type);
  dv.setUint8(1, flags);
  dv.setUint16(2, width, true);
  dv.setUint16(4, height, true);
  dv.setUint32(6, tsMs, true);
  new Uint8Array(buf, 10).set(pay);
  return buf;
}

function createFakeClock() {
  let now = 1000;
  let nextId = 1;
  const timers = new Map();
  const setTimer = (fn, ms = 0) => {
    const id = nextId++;
    timers.set(id, { fn, at: now + Math.max(0, Number(ms) || 0), delay: Number(ms) || 0 });
    return id;
  };
  const clearTimer = (id) => { timers.delete(id); };
  const advance = (deltaMs) => {
    const target = now + deltaMs;
    while (true) {
      let bestId = null;
      let bestAt = Infinity;
      for (const [id, ent] of timers.entries()) {
        if (ent.at <= target && ent.at < bestAt) { bestAt = ent.at; bestId = id; }
      }
      if (bestId === null) break;
      const ent = timers.get(bestId);
      timers.delete(bestId);
      now = ent.at;
      ent.fn();
    }
    now = target;
  };
  return { getNow: () => now, setTimer, clearTimer, advance, timers };
}

function createStyleStore() {
  const map = new Map();
  return {
    setProperty(k, v) { const key = String(k); map.set(key, String(v)); this[key] = String(v); },
    getPropertyValue(k) { return map.get(String(k)) || ''; },
    removeProperty(k) { const key = String(k); map.delete(key); delete this[key]; },
  };
}

function createCanvasMockDom() {
  const { doc } = createSettingsMiniDom();
  const origCreate = doc.createElement.bind(doc);
  const drawCalls = [];
  const enhance = (el) => {
    if (!el || el.__enhancedStyle) return el;
    el.__enhancedStyle = true;
    el.style = createStyleStore();
    return el;
  };
  enhance(doc.documentElement);
  enhance(doc.head);
  enhance(doc.body);
  doc.createElement = (tag) => {
    const el = enhance(origCreate(tag));
    if (String(tag).toLowerCase() === 'canvas') {
      el.width = 0;
      el.height = 0;
      el._drawCalls = drawCalls;
      el.getContext = (kind) => {
        if (kind !== '2d') return null;
        const grad = () => ({ addColorStop() {} });
        return {
          imageSmoothingEnabled: true,
          clearRect() {},
          fillRect() {},
          save() {},
          restore() {},
          beginPath() {},
          closePath() {},
          moveTo() {},
          lineTo() {},
          arc() {},
          ellipse() {},
          fill() {},
          stroke() {},
          scale() {},
          translate() {},
          rotate() {},
          setTransform() {},
          createLinearGradient: grad,
          createRadialGradient: grad,
          drawImage(src, x, y, w, h) {
            drawCalls.push({ el, src, x, y, w, h });
          },
          getImageData(_x, _y, w, h) {
            const cw = w || el.width || 30;
            const ch = h || el.height || 17;
            const data = new Uint8ClampedArray(cw * ch * 4);
            for (let i = 0; i < data.length; i += 4) {
              data[i] = 64; data[i + 1] = 148; data[i + 2] = 228; data[i + 3] = 255;
            }
            return { width: cw, height: ch, data };
          },
        };
      };
    }
    return el;
  };
  return { doc, drawCalls };
}

test('parseLiveSceneFrameHeader: 10 字节小端头解析与非法包防御', () => {
  assert.equal(WALLPAPER_L1_RUNTIME_FILES.includes('vendor/wallpaper/live-scene-worker-src.js'), true);
  assert.equal(WALLPAPER_L1_RUNTIME_FILES.includes('vendor/wallpaper/live-scene-stage.js'), true);
  assert.ok(
    WALLPAPER_L1_RUNTIME_FILES.indexOf('vendor/wallpaper/live-scene-worker-src.js') <
    WALLPAPER_L1_RUNTIME_FILES.indexOf('vendor/wallpaper/live-scene-stage.js')
  );
  assert.ok(
    WALLPAPER_L1_RUNTIME_FILES.indexOf('vendor/wallpaper/live-scene-stage.js') <
    WALLPAPER_L1_RUNTIME_FILES.indexOf('vendor/wallpaper/wallpaper-runtime.js')
  );

  const keyPkt = buildFramePacket({ flags: 0x01, width: 1920, height: 1080, tsMs: 0x01020304, payload: [0, 0, 0, 1, 0x67, 0x42] });
  const parsedKey = parseLiveSceneFrameHeader(keyPkt);
  assert.ok(parsedKey);
  assert.equal(parsedKey.type, 0x01);
  assert.equal(parsedKey.flags, 1);
  assert.equal(parsedKey.isKey, true);
  assert.equal(parsedKey.width, 1920);
  assert.equal(parsedKey.height, 1080);
  assert.equal(parsedKey.tsMs, 0x01020304);
  assert.deepEqual(Array.from(parsedKey.payload), [0, 0, 0, 1, 0x67, 0x42]);

  const deltaPkt = buildFramePacket({ flags: 0x00, width: 2560, height: 1440, tsMs: 66, payload: [0, 0, 1, 0x41] });
  // 带非零 byteOffset 的 Uint8Array 切片也能正确解析
  const padded = new Uint8Array(4 + deltaPkt.byteLength);
  padded.set(new Uint8Array(deltaPkt), 4);
  const parsedDelta = parseLiveSceneFrameHeader(padded.subarray(4));
  assert.ok(parsedDelta);
  assert.equal(parsedDelta.isKey, false);
  assert.equal(parsedDelta.width, 2560);
  assert.equal(parsedDelta.height, 1440);
  assert.equal(parsedDelta.tsMs, 66);
  assert.deepEqual(Array.from(parsedDelta.payload), [0, 0, 1, 0x41]);

  assert.equal(parseLiveSceneFrameHeader(null), null);
  assert.equal(parseLiveSceneFrameHeader(new ArrayBuffer(9)), null);
  assert.equal(parseLiveSceneFrameHeader(buildFramePacket({ type: 0x02 })), null);
});

test('createLiveSceneController: 等首关键帧、frame.close() 零泄漏、封面淡出、codec 回退、指数退避重连、33ms 鼠标节流与 destroy', () => {
  const clock = createFakeClock();
  const { doc, drawCalls } = createCanvasMockDom();
  const stageEl = doc.createElement('div');
  doc.body.appendChild(stageEl);

  const wsList = [];
  class MockWebSocket {
    constructor(url) {
      this.url = url;
      this.binaryType = '';
      this.readyState = 0;
      this.sent = [];
      this.closed = null;
      wsList.push(this);
    }
    send(msg) { this.sent.push(msg); }
    close(code, reason) { this.readyState = 3; this.closed = { code, reason }; }
    triggerOpen() { this.readyState = 1; this.onopen?.({}); }
    triggerMessage(data) { this.onmessage?.({ data }); }
    triggerClose() { this.readyState = 3; this.onclose?.({}); }
  }

  const decoders = [];
  let rejectPrimaryOnce = true;
  class MockVideoDecoder {
    constructor({ output, error }) {
      this.output = output;
      this.error = error;
      this.state = 'unconfigured';
      this.configs = [];
      this.decoded = [];
      this.closed = false;
      decoders.push(this);
    }
    configure(cfg) {
      if (rejectPrimaryOnce && cfg.codec === 'avc1.42E01F') {
        rejectPrimaryOnce = false;
        throw new Error('unsupported baseline');
      }
      this.configs.push(cfg);
      this.state = 'configured';
    }
    decode(chunk) {
      this.decoded.push(chunk);
      const frame = {
        displayWidth: 1920,
        displayHeight: 1080,
        closedCount: 0,
        close() { this.closedCount += 1; },
      };
      this.lastFrame = frame;
      this.output(frame);
    }
    close() { this.state = 'closed'; this.closed = true; }
  }
  class MockEncodedVideoChunk {
    constructor(init) { Object.assign(this, init); }
  }

  const fakeWin = {
    document: doc,
    setTimeout: clock.setTimer,
    clearTimeout: clock.clearTimer,
    Date: { now: clock.getNow },
  };
  let firstFrames = 0;
  let drawnFrames = 0;
  const controlCalls = [];

  const ctl = createLiveSceneController({
    window: fakeWin,
    document: doc,
    stageEl,
    previewUrl: 'http://127.0.0.1:18123/cover.jpg',
    liveScene: { port: 54321, token: 'tok+abc/123', width: 1920, height: 1080, fps: 30, workshopId: '777' },
    onFirstFrame: () => { firstFrames += 1; },
    onFrameDrawn: () => { drawnFrames += 1; },
    onControlPlayback: (action, payload) => { controlCalls.push({ action, payload }); },
    WebSocketImpl: MockWebSocket,
    VideoDecoderImpl: MockVideoDecoder,
    EncodedVideoChunkImpl: MockEncodedVideoChunk,
  });

  assert.ok(ctl);
  assert.equal(wsList.length, 1);
  assert.equal(wsList[0].url, 'ws://127.0.0.1:54321/stream?token=tok%2Babc%2F123');
  assert.equal(wsList[0].binaryType, 'arraybuffer');
  // 回退到了 avc1.640028
  const activeDec = decoders.find((d) => d.state === 'configured');
  assert.equal(activeDec.configs[0].codec, 'avc1.640028');
  assert.equal(ctl.canvas.style.opacity, '0');
  assert.ok(ctl.getCoverEl());

  wsList[0].triggerOpen();
  // 1) 首帧到达前的 delta 帧必须丢弃
  wsList[0].triggerMessage(buildFramePacket({ flags: 0, tsMs: 10 }));
  assert.equal(activeDec.decoded.length, 0);
  assert.equal(firstFrames, 0);

  // 2) 关键帧到达 -> 解码、drawImage、立即 frame.close()、canvas 显影、封面开始淡出
  wsList[0].triggerMessage(buildFramePacket({ flags: 1, width: 1920, height: 1080, tsMs: 33 }));
  assert.equal(activeDec.decoded.length, 1);
  assert.equal(activeDec.decoded[0].type, 'key');
  assert.equal(activeDec.decoded[0].timestamp, 33000);
  assert.equal(activeDec.lastFrame.closedCount, 1);
  assert.equal(drawCalls.length, 1);
  assert.equal(ctl.canvas.width, 1280);
  assert.equal(ctl.canvas.height, 720);
  assert.equal(ctl.canvas.style.opacity, '1');
  assert.equal(firstFrames, 1);
  assert.equal(drawnFrames, 1);
  assert.equal(ctl.getCoverEl().style.opacity, '0');
  clock.advance(270);
  assert.equal(ctl.getCoverEl(), null);
  assert.equal(stageEl.querySelector('.ag-prism-wp-live-cover'), null);

  // 3) 后续 delta 帧正常解码且每帧都调 frame.close()
  wsList[0].triggerMessage(buildFramePacket({ flags: 0, tsMs: 66 }));
  assert.equal(activeDec.decoded.length, 2);
  assert.equal(activeDec.decoded[1].type, 'delta');
  assert.equal(activeDec.lastFrame.closedCount, 1);
  assert.equal(firstFrames, 1);
  assert.equal(drawnFrames, 2);

  // 4) 8ms (120Hz) 鼠标坐标透传节流、尾包补发与 clamp [0,1]
  assert.equal(ctl.sendMouse(1.4, -0.2), true);
  assert.equal(ctl.sendMouse(0.5, 0.5), false);
  clock.advance(8);
  clock.advance(8);
  assert.equal(ctl.sendMouse(0.25, 0.75), true);
  assert.deepEqual(wsList[0].sent.map((s) => JSON.parse(s)), [
    { type: 'mouse', nx: 1, ny: 0 },
    { type: 'mouse', nx: 0.5, ny: 0.5 },
    { type: 'mouse', nx: 0.25, ny: 0.75 },
  ]);

  // 5) pause/resume 消息去重走受控 Daemon RPC，/stream WebSocket 仅发 mouse，且暂停时不发送 mouse
  assert.equal(ctl.setPaused(true), true);
  assert.equal(ctl.setPaused(true), false);
  clock.advance(50);
  assert.equal(ctl.sendMouse(0.6, 0.6), false);
  assert.equal(ctl.setPaused(false), true);
  assert.deepEqual(wsList[0].sent.slice(3).map((s) => JSON.parse(s)), []);
  const vid1 = ctl.getViewerId();
  assert.ok(typeof vid1 === 'string' && vid1.length > 0);
  assert.deepEqual(controlCalls, [
    { action: 'we-scene-pause', payload: { viewerId: vid1, paused: true, workshopId: '777' } },
    { action: 'we-scene-pause', payload: { viewerId: vid1, paused: false, workshopId: '777' } },
  ]);

  // 6) 断线指数退避重连：300 -> 600 -> 1200 -> 2400 -> 5000ms，且重置 waitingForKey=true
  for (const expectedDelay of BACKOFF_MS) {
    const before = wsList.length;
    wsList[before - 1].triggerClose();
    clock.advance(expectedDelay - 1);
    assert.equal(wsList.length, before, `should not reconnect before ${expectedDelay}ms`);
    clock.advance(1);
    assert.equal(wsList.length, before + 1, `should reconnect at ${expectedDelay}ms`);
  }
  const latestWs = wsList[wsList.length - 1];
  latestWs.triggerOpen();
  const prevDecoded = activeDec.decoded.length;
  latestWs.triggerMessage(buildFramePacket({ flags: 0, tsMs: 100 }));
  assert.equal(activeDec.decoded.length, prevDecoded, 'reconnected socket must wait for key frame again');

  // 7) destroy() 彻底关闭 WS(1000)、关闭 decoder、清零 canvas、移除 DOM 并取消全部定时器
  ctl.destroy();
  assert.deepEqual(latestWs.closed, { code: 1000, reason: 'destroy' });
  assert.equal(activeDec.closed, true);
  assert.equal(ctl.canvas.width, 0);
  assert.equal(ctl.canvas.height, 0);
  assert.equal(stageEl.querySelector('.ag-prism-wp-live-scene'), null);
  assert.equal(clock.timers.size, 0);
});

test('living-stage 5 区 Mica: 支持从 LIVE_SCENE <canvas> 采样并响应暂停冻结', () => {
  const { doc } = createCanvasMockDom();
  doc.hasFocus = () => true;
  doc.hidden = false;

  const topEl = doc.createElement('div'); topEl.setAttribute('data-testid', 'title-menu-bar');
  const sideWrap = doc.createElement('div'); sideWrap.setAttribute('data-testid', 'sidebar-split');
  const sideChild = doc.createElement('div'); sideWrap.appendChild(sideChild);
  const auxWrap = doc.createElement('div'); auxWrap.setAttribute('data-testid', 'aux-pane-split');
  const auxChild = doc.createElement('div'); auxWrap.appendChild(auxChild);
  const inputEl = doc.createElement('div'); inputEl.className = 'surface-composer-card';
  const readEl = doc.createElement('div'); readEl.setAttribute('data-ag-cs-conv-seat', '1');
  for (const n of [topEl, sideWrap, auxWrap, inputEl, readEl]) doc.body.appendChild(n);

  const liveCanvas = doc.createElement('canvas');
  liveCanvas.className = 'ag-prism-wp-media ag-prism-wp-live-scene';
  liveCanvas.width = 1920;
  liveCanvas.height = 1080;

  let livePaused = false;
  const ctl = createLivingStageController({
    win: { document: doc },
    doc,
    markNoTrOwned: (el) => el,
    isDestroyed: () => false,
    isEnabled: () => true,
    isBrowserHoleActive: () => false,
    shouldPauseDynamic: () => livePaused,
    getActiveSlot: () => ({ vibe: 'ambient', advanced: {} }),
    getThemeProfile: () => ({ isLight: false, accentRgb: [91, 137, 214] }),
    getLayoutMetrics: () => ({ scene: 'conv' }),
    getMediaEl: () => liveCanvas,
    getMediaTag: () => 'LIVE_SCENE',
    getRenderMode: () => 'live-wgc',
    getIsLivePaused: () => livePaused,
    getRootEl: () => null,
    getAmbientEl: () => null,
    isPeekOrSplitActive: () => false,
    readAgentSignals: () => ({ phase: 'idle' }),
    onReapplyVars: () => {},
    onCuratorSync: () => {},
  });

  try {
    assert.equal(ctl.canEnableMica(), true);
    ctl.syncMicaLoop();
    assert.equal(doc.documentElement.getAttribute('data-ag-wp-mica'), '1');
    assert.equal(ctl.getStatus().micaActive, true);
    assert.equal(ctl.getStatus().micaMode, 'timer');
    assert.ok(topEl.style.getPropertyValue('--ag-wp-mica-top').includes('linear-gradient'));
    assert.ok(sideChild.style.getPropertyValue('--ag-wp-mica-side').includes('linear-gradient'));
    assert.ok(auxChild.style.getPropertyValue('--ag-wp-mica-aux').includes('linear-gradient'));
    assert.ok(inputEl.style.getPropertyValue('--ag-wp-mica-input').includes('linear-gradient'));
    assert.ok(readEl.style.getPropertyValue('--ag-wp-mica-read').includes('radial-gradient'));

    livePaused = true;
    ctl.syncMicaLoop();
    assert.equal(ctl.getStatus().micaMode, 'frozen');
  } finally {
    ctl.teardownAll(true);
  }
});

test('L1 wallpaper-runtime 端到端接入: live-scene 挂载、鼠标归一化透传、pause 同步与切壁纸清理', () => {
  const { doc } = createCanvasMockDom();
  doc.hasFocus = () => true;
  doc.hidden = false;
  const wsInstances = [];
  const decoderInstances = [];
  class FakeWS {
    constructor(url) { this.url = url; this.readyState = 1; this.sent = []; wsInstances.push(this); }
    send(m) { this.sent.push(JSON.parse(m)); }
    close(code) { this.readyState = 3; this.closedCode = code; }
  }
  class FakeVD {
    constructor({ output }) { this.output = output; this.state = 'unconfigured'; decoderInstances.push(this); }
    configure() { this.state = 'configured'; }
    decode() {
      const f = { displayWidth: 1280, displayHeight: 720, closed: false, close() { this.closed = true; } };
      this.output(f);
    }
    close() { this.state = 'closed'; }
  }
  class FakeChunk { constructor(i) { Object.assign(this, i); } }

  const listeners = new Map();
  doc.addEventListener = (ev, fn) => { if (!listeners.has(ev)) listeners.set(ev, new Set()); listeners.get(ev).add(fn); };
  doc.removeEventListener = (ev, fn) => { listeners.get(ev)?.delete(fn); };
  const rpcCalls = [];
  const fakeWin = {
    document: doc, innerWidth: 1000, innerHeight: 500,
    setTimeout, clearTimeout, Date,
    WebSocket: FakeWS, VideoDecoder: FakeVD, EncodedVideoChunk: FakeChunk,
    addEventListener() {}, removeEventListener() {},
    __agPrismWallpaperCall: (raw) => {
      rpcCalls.push(JSON.parse(raw));
      return Promise.resolve(JSON.stringify({ ok: true }));
    },
  };

  const wpClientMod = require(path.join(ROOT, 'vendor', 'wallpaper', 'wallpaper-client.js'));
  const client = wpClientMod.createWallpaperClient({ window: fakeWin, document: doc });
  try {
    client.attachRuntimeModules();
    client.applyConfig({
      schemaVersion: 2,
      enabled: true,
      mediaType: 'live-scene',
      liveScene: { port: 51234, token: 'abc123', width: 1280, height: 720, fps: 30, workshopId: '999' },
      slotMediaMeta: {
        dark: {
          mediaType: 'live-scene',
          previewUrl: 'http://127.0.0.1:18000/preview.jpg',
          liveScene: { port: 51234, token: 'abc123', width: 1280, height: 720, fps: 30, workshopId: '999' },
        },
      },
      slots: { dark: { mediaType: 'live-scene', source: { kind: 'steam', steamId: '999' } } },
    });

    assert.equal(client.getDebugState().mediaTag, 'LIVE_SCENE');
    assert.equal(client.getDebugState().renderMode, 'live-wgc');
    assert.equal(wsInstances.length, 1);
    wsInstances[0].onopen?.({});

    // 触发 pointermove -> 1280x720 在 1000x500 cover 视口下的逆映射归一化坐标 (nx=0.25, ny=0.2778)
    for (const fn of listeners.get('pointermove') || []) fn({ clientX: 250, clientY: 125 });
    assert.deepEqual(wsInstances[0].sent[0], { type: 'mouse', nx: 0.25, ny: 0.2778 });

    // 隐藏窗口 -> 走受控 Daemon RPC we-scene-pause（禁止发到 /stream WS）
    doc.hidden = true;
    client.syncVideoPlayback();
    assert.equal(wsInstances[0].sent.some((m) => m.type === 'pause'), false);
    assert.equal(rpcCalls.some((r) => r.action === 'we-scene-pause' && r.payload?.paused === true && r.payload?.workshopId === '999'), true);

    // 切回 builtin 壁纸 -> 100% 释放 WebSocket 与 VideoDecoder
    doc.hidden = false;
    client.applyConfig({
      schemaVersion: 2,
      enabled: true,
      mediaType: '',
      liveScene: null,
      slotMediaMeta: { dark: null },
      slots: { dark: { mediaType: '', source: { kind: 'builtin', builtinId: 'obsidian-caustics' } } },
    });
    assert.equal(wsInstances[0].closedCode, 1000);
    assert.equal(decoderInstances[0].state, 'closed');
  } finally {
    client.destroy();
  }
});

test('dock-we-props & 9 语种词典: 9 语完整、非 CJK 0 汉字、100ms livePreview 防抖、双模一键切换与 WGC 缺失降级', async () => {
  // 1) 校验 9 语种词典完整性与非 CJK 0 汉字
  const i18nSb = { window: null, globalThis: null };
  i18nSb.window = i18nSb.globalThis = i18nSb;
  vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'vendor', 'prism-dock', 'dock-i18n-cjk.js'), 'utf8'), i18nSb);
  vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'vendor', 'prism-dock', 'dock-i18n-latin.js'), 'utf8'), i18nSb);
  const packs = i18nSb.__agPrismDockI18n.packs;
  const locales = ['zh-CN', 'zh-TW', 'ja', 'ko', 'en', 'es', 'fr', 'de', 'tr'];
  const nonCjk = ['en', 'es', 'fr', 'de', 'tr'];
  const newKeys = [
    'wpSceneLiveRunning', 'wpSceneLiveStarted', 'wpSceneModeNowLive',
    'wpSceneModeNowBaked', 'wpSceneSwitchToBaked', 'wpSceneSwitchToLive',
  ];
  for (const loc of locales) {
    assert.ok(packs[loc], `missing locale ${loc}`);
    for (const k of newKeys) {
      const val = packs[loc][k];
      assert.ok(typeof val === 'string' && val.trim().length > 0, `missing ${loc}.${k}`);
      if (nonCjk.includes(loc)) {
        assert.equal(/[\u3400-\u9fff]/.test(val), false, `CJK char found in ${loc}.${k}: ${val}`);
      }
    }
  }

  // 2) 运行 dock-we-props 沙箱测试 3 种模式：live-wgc / baked-loop(wgc就绪) / wgc缺失降级
  const dom = createSettingsMiniDom();
  const expr = buildWePropsBundleExpression({ rootDir: ROOT });
  const sandbox = { window: null, globalThis: null, document: dom.doc, setTimeout, clearTimeout };
  sandbox.window = sandbox.globalThis = sandbox;
  vm.runInNewContext(expr, sandbox);
  const weProps = sandbox.__agPrismDockWeProps;

  const toasts = [];
  const makeCtx = () => ({
    doc: dom.doc,
    lang: 'zh-CN',
    platform: 'win32',
    el: (tag, attrs) => {
      const node = dom.doc.createElement(tag);
      if (attrs) {
        for (const [k, v] of Object.entries(attrs)) {
          if (v == null) continue;
          if (k === 'text') node.textContent = String(v);
          else if (k === 'class') node.className = String(v);
          else if (k === 'hidden') node.hidden = Boolean(v);
          else if (k === 'disabled') node.disabled = Boolean(v);
          else if (k === 'value') node.value = String(v);
          else node.setAttribute(k, String(v));
        }
      }
      return node;
    },
    t: (k) => packs['zh-CN'][k] || k,
    toast: (m, tone) => toasts.push({ m, tone }),
    refresh: () => {},
  });

  // 场景 A: live-wgc 运行中 -> 100ms livePreview 防抖 + 一键固化省电循环视频 -> 再一键切回实时真场景
  const callsA = [];
  const secA = dom.doc.createElement('section');
  weProps.mountSceneSlot(makeCtx(), secA, {
    installed: true,
    selectedSceneId: '4040',
    items: [{ id: '4040', title: 'Live City', type: 'scene' }],
    slotKey: 'dark',
    activeSlotMediaType: 'live-scene',
    activeLiveScene: { workshopId: '4040', port: 54321, token: 't' },
    callWp: async (action, payload) => {
      callsA.push({ action, payload, at: Date.now() });
      if (action === 'we-scene-env') {
        return { ok: true, supported: true, wgcBridgeReady: true, liveActiveWorkshopId: '4040', engineMode: 'live-wgc' };
      }
      if (action === 'we-scene-props-get') {
        return {
          ok: true,
          defaults: { speed: 1 },
          values: { speed: 1 },
          schema: [{ key: 'speed', type: 'slider', label: '速度', value: 1, min: 0, max: 5, step: 0.5, fraction: true }],
        };
      }
      if (action === 'we-scene-switch-mode') {
        return payload.mode === 'baked-loop'
          ? { ok: true, mode: 'baked-loop', status: 'completed', cached: true, applied: true }
          : { ok: true, mode: 'live-wgc', engineMode: 'live-wgc', liveScene: { port: 54321, token: 't', workshopId: '4040' } };
      }
      return { ok: true };
    },
  });
  await new Promise((r) => setTimeout(r, 25));

  const panelA = secA.querySelector('[data-testid="prism-wp-we-props"]');
  assert.equal(panelA.getAttribute('data-scene-mode'), 'live-wgc');
  assert.ok(panelA.textContent.includes(packs['zh-CN'].wpSceneLiveRunning));
  assert.ok(panelA.textContent.includes(packs['zh-CN'].wpSceneModeNowLive));
  const swBaked = secA.querySelector('[data-testid="prism-wp-we-switch-baked"]');
  const swLive = secA.querySelector('[data-testid="prism-wp-we-switch-live"]');
  const rbA = secA.querySelector('[data-testid="prism-wp-we-render-btn"]');
  assert.equal(swBaked.hidden, false);
  assert.equal(swBaked.style.display, '');
  assert.equal(swLive.hidden, true);
  assert.equal(swLive.style.display, 'none');
  assert.equal(rbA.hidden, true);
  assert.equal(rbA.style.display, 'none');

  // 拖动滑块验证 100ms 防抖 + livePreview: true + 仅增量 liveProps
  const slider = secA.querySelector('[data-we-prop="speed"]');
  slider.value = '2.5';
  slider.dispatchEvent({ type: 'input' });
  await new Promise((r) => setTimeout(r, 140));
  const setCall = callsA.find((c) => c.action === 'we-scene-props-set');
  assert.ok(setCall, 'live-wgc mode must debounce we-scene-props-set at ~100ms');
  assert.equal(setCall.payload.livePreview, true);
  assert.equal(setCall.payload.values.speed, 2.5);
  assert.equal(setCall.payload.liveProps.speed, 2.5);

  // 点击固化为省电循环视频 -> 切入 baked-loop 并亮出“切回实时真场景”按钮
  swBaked.click();
  await new Promise((r) => setTimeout(r, 25));
  assert.equal(callsA.some((c) => c.action === 'we-scene-switch-mode' && c.payload.mode === 'baked-loop'), true);
  assert.equal(panelA.getAttribute('data-scene-mode'), 'baked-loop');
  assert.ok(panelA.textContent.includes(packs['zh-CN'].wpSceneModeNowBaked));
  assert.equal(swLive.hidden, false);
  assert.equal(swLive.style.display, '');
  assert.equal(swBaked.hidden, true);
  assert.equal(swBaked.style.display, 'none');

  // 点击一键切回实时真场景 -> 回到 live-wgc
  swLive.click();
  await new Promise((r) => setTimeout(r, 25));
  assert.equal(callsA.some((c) => c.action === 'we-scene-switch-mode' && c.payload.mode === 'live-wgc'), true);
  assert.equal(panelA.getAttribute('data-scene-mode'), 'live-wgc');
  assert.equal(swBaked.hidden, false);
  assert.equal(swLive.hidden, true);
  assert.equal(swLive.style.display, 'none');
  secA.querySelector('[data-testid="prism-wp-we-slot"]')?.__agWePropsDispose?.();

  // 场景 B: WGC 二进制缺失 -> 优雅降级显示提示并保留原录制按钮可用
  const secB = dom.doc.createElement('section');
  weProps.mountSceneSlot(makeCtx(), secB, {
    installed: true,
    selectedSceneId: '5050',
    items: [{ id: '5050', title: 'Fallback Scene', type: 'scene' }],
    slotKey: 'dark',
    callWp: async (action) => {
      if (action === 'we-scene-env') return { ok: true, supported: true, wgcBridgeReady: false, engineMode: 'baked-loop' };
      if (action === 'we-scene-props-get') return { ok: true, engineMode: 'baked-loop', cached: false, defaults: {}, values: {}, schema: [] };
      return { ok: true };
    },
  });
  await new Promise((r) => setTimeout(r, 25));
  const panelB = secB.querySelector('[data-testid="prism-wp-we-props"]');
  assert.equal(panelB.getAttribute('data-wgc-ready'), '0');
  assert.equal(secB.querySelector('[data-testid="prism-wp-we-switch-live"]').hidden, true);
  assert.equal(secB.querySelector('[data-testid="prism-wp-we-switch-baked"]').hidden, true);
  assert.equal(secB.querySelector('[data-testid="prism-wp-we-render-btn"]').hidden, false);
  assert.equal(secB.querySelector('[data-testid="prism-wp-we-render-btn"]').getAttribute('data-needs-bake'), '1');
  assert.equal(secB.querySelector('.we-wgc-hint').hidden, false);
  secB.querySelector('[data-testid="prism-wp-we-slot"]')?.__agWePropsDispose?.();
});

test('live-scene worker emits 64x36 dnaRgba on first_frame & unblocks immediately when streaming preceded hot_switch', () => {
  const { LIVE_SCENE_WORKER_SRC } = require(path.join(ROOT, 'vendor', 'wallpaper', 'live-scene-stage.js'));
  const clock = createFakeClock();
  const posted = [];
  let wsInst = null;
  let fillRgba = [212, 42, 64, 255];
  class MockWs {
    constructor() { this.readyState = 1; wsInst = this; }
    send() {}
    close() { this.readyState = 3; }
  }
  class MockDec {
    constructor({ output }) { this.output = output; this.state = 'configured'; }
    configure() { this.state = 'configured'; }
    reset() { this.state = 'configured'; }
    decode() {
      this.output({ displayWidth: 1280, displayHeight: 720, close() {} });
    }
    close() { this.state = 'closed'; }
  }
  class MockChunk { constructor(i) { Object.assign(this, i); } }
  class MockOffscreenCanvas {
    constructor(w, h) { this.width = w; this.height = h; }
    getContext() {
      const self = this;
      return {
        imageSmoothingEnabled: false,
        clearRect() {},
        drawImage() {},
        getImageData() {
          const d = new Uint8ClampedArray(self.width * self.height * 4);
          for (let i = 0; i < d.length; i += 4) {
            d[i] = fillRgba[0]; d[i + 1] = fillRgba[1]; d[i + 2] = fillRgba[2]; d[i + 3] = fillRgba[3];
          }
          return { data: d, width: self.width, height: self.height };
        },
      };
    }
  }
  const wSelf = { onmessage: null, postMessage: (msg) => posted.push(msg), close() {} };
  vm.runInNewContext(LIVE_SCENE_WORKER_SRC, {
    self: wSelf, ArrayBuffer, Uint8Array, Uint8ClampedArray, DataView,
    performance: { now: clock.getNow }, Date: { now: clock.getNow },
    setTimeout: clock.setTimer, clearTimeout: clock.clearTimer,
    WebSocket: MockWs, VideoDecoder: MockDec, EncodedVideoChunk: MockChunk,
    OffscreenCanvas: MockOffscreenCanvas,
  });
  const mainCanvas = { getContext: (k) => (k === '2d' ? { drawImage() {} } : null), width: 1280, height: 720 };
  wSelf.onmessage({ data: { type: 'init', canvas: mainCanvas, port: 59900, token: 'tok', width: 1280, height: 720, baseFps: 60, switchSeq: 1 } });
  wsInst.onopen({});
  wsInst.onmessage({ data: buildFramePacket({ type: 0x01, flags: 1, width: 1280, height: 720, tsMs: 16 }) });

  const ff1 = posted.find((m) => m.type === 'first_frame' && m.switchSeq === 1);
  assert.ok(ff1, 'Cold start must emit first_frame');
  assert.equal(ff1.dnaWidth, 64);
  assert.equal(ff1.dnaHeight, 36);
  const px1 = new Uint8ClampedArray(ff1.dnaRgba);
  assert.equal(px1[0], 212);
  assert.equal(px1[1], 42);
  assert.equal(px1[2], 64);

  // Scene state streaming for seq=2 arrives BEFORE hot_switch(seq=2) (real wgc-bridge ordering)
  posted.length = 0;
  fillRgba = [28, 136, 234, 255];
  wsInst.onmessage({ data: JSON.stringify({ type: 'scene_state', workshopId: '2002', switchSeq: 2, status: 'streaming' }) });
  wSelf.onmessage({ data: { type: 'hot_switch', switchSeq: 2 } });
  wsInst.onmessage({ data: buildFramePacket({ type: 0x01, flags: 1, width: 1280, height: 720, tsMs: 32 }) });

  const ff2 = posted.find((m) => m.type === 'first_frame' && m.switchSeq === 2);
  assert.ok(ff2, 'Hot switch must immediately emit first_frame when streaming already arrived before hot_switch');
  const px2 = new Uint8ClampedArray(ff2.dnaRgba);
  assert.equal(px2[0], 28);
  assert.equal(px2[1], 136);
  assert.equal(px2[2], 234);
  wSelf.onmessage({ data: { type: 'destroy' } });
});

test('live-scene main thread preserves hotSwitchPending across guard timeout until post-switch frame reveals', () => {
  const clock = createFakeClock();
  const dom = createSettingsMiniDom();
  const stageEl = dom.doc.createElement('div');
  dom.doc.body.appendChild(stageEl);
  const firstFrames = [];
  let wsInst = null;
  class MockWs { constructor() { this.readyState = 1; wsInst = this; } send() {} close() { this.readyState = 3; } }
  class MockDec {
    constructor({ output }) { this.output = output; this.state = 'configured'; }
    configure() { this.state = 'configured'; }
    reset() { this.state = 'configured'; }
    decode() { this.output({ displayWidth: 1280, displayHeight: 720, close() {} }); }
    close() { this.state = 'closed'; }
  }
  class MockChunk { constructor(i) { Object.assign(this, i); } }
  const origCE = dom.doc.createElement.bind(dom.doc);
  dom.doc.createElement = (tag) => {
    const el = origCE(tag);
    if (String(tag).toLowerCase() === 'canvas') el.getContext = (k) => (k === '2d' ? { drawImage() {} } : null);
    return el;
  };
  const fakeWin = {
    document: dom.doc, innerWidth: 1280, innerHeight: 720,
    setTimeout: clock.setTimer, clearTimeout: clock.clearTimer,
    Date: { now: clock.getNow }, performance: { now: clock.getNow },
    addEventListener() {}, removeEventListener() {},
  };
  const ctl = createLiveSceneController({
    window: fakeWin, document: dom.doc, stageEl,
    liveScene: { port: 59901, token: 'tok', fps: 60, switchSeq: 1, workshopId: '1001' },
    useWorker: false,
    WebSocketImpl: MockWs, VideoDecoderImpl: MockDec, EncodedVideoChunkImpl: MockChunk,
    onFirstFrame: (_cv, fSeq) => firstFrames.push(fSeq),
  });
  wsInst.onopen({});
  wsInst.onmessage({ data: buildFramePacket({ flags: 1, tsMs: 16 }) });
  assert.deepEqual(firstFrames, [1]);

  ctl.beginHotSwitch('', 2, '1002');
  clock.advance(2600);
  wsInst.onmessage({ data: buildFramePacket({ flags: 1, tsMs: 32 }) });
  assert.deepEqual(firstFrames, [1, 2], 'Post-switch frame arriving after guard timeout must still fire onFirstFrame');
  ctl.destroy();
});

test('Stage 2 frontend guards: paused early-exit, key>=3 decoder reset, DPR<=1 + 1280x720 cap, WS error warn, domBus 12fps & Ch7 L0<=64KB', async () => {
  const { LIVE_SCENE_WORKER_SRC } = require(path.join(ROOT, 'vendor', 'wallpaper', 'live-scene-worker-src.js'));
  const cdp = require(path.join(ROOT, 'cdp.js'));

  // 1) Ch7 L0 compiled payload <= 65536 B
  const budgetReport = cdp.getChannelBudgetReport({ ...cdp.DEFAULT_CONFIG }, { noDiskCache: true });
  const ch7 = budgetReport.channels.find((c) => c.id === 'wallpaper');
  assert.ok(ch7 && ch7.bytes <= 65536, `Ch7 L0 (${ch7?.bytes} B) must stay <= 65536 B`);

  // 2) Main-thread: paused early-exit (after cold-start), isKey && decodeQueueSize>=3 reset+reconfigure, DPR<=1 + 1280x720 cap, WS error logging
  const clock = createFakeClock();
  const dom = createSettingsMiniDom();
  const stageEl = dom.doc.createElement('div');
  dom.doc.body.appendChild(stageEl);
  let wsInst = null, queueDepth = 0, resetCalls = 0, cfgCalls = 0, decoded = [], warns = [], errors = [];
  const drawCalls = [];
  const origCE = dom.doc.createElement.bind(dom.doc);
  dom.doc.createElement = (tag) => {
    const el = origCE(tag);
    if (String(tag).toLowerCase() === 'canvas') {
      el.getContext = (k) => (k === '2d' ? { drawImage(src, x, y, w, h) { drawCalls.push({ w, h }); } } : null);
    }
    return el;
  };
  class MockWs { constructor() { this.readyState = 1; wsInst = this; } send() {} close() { this.readyState = 3; } }
  class MockDec {
    constructor({ output }) { this.output = output; this.state = 'configured'; }
    get decodeQueueSize() { return queueDepth; }
    configure() { cfgCalls += 1; this.state = 'configured'; }
    reset() { resetCalls += 1; queueDepth = 0; }
    decode(chunk) {
      decoded.push(chunk.type);
      this.output({ displayWidth: 1920, displayHeight: 1080, close() {} });
    }
    close() { this.state = 'closed'; }
  }
  class MockChunk { constructor(i) { Object.assign(this, i); } }

  const fakeWin = {
    document: dom.doc, innerWidth: 2560, innerHeight: 1440, devicePixelRatio: 2,
    setTimeout: clock.setTimer, clearTimeout: clock.clearTimer,
    Date: { now: clock.getNow }, performance: { now: clock.getNow },
    console: { warn: (...a) => warns.push(a.join(' ')) },
    addEventListener() {}, removeEventListener() {},
  };
  const ctl = createLiveSceneController({
    window: fakeWin, document: dom.doc, stageEl,
    liveScene: { port: 59902, token: 'tok', fps: 30, switchSeq: 1, workshopId: '2001' },
    useWorker: false,
    onError: (e) => errors.push(e),
    WebSocketImpl: MockWs, VideoDecoderImpl: MockDec, EncodedVideoChunkImpl: MockChunk,
  });
  wsInst.onopen({});

  // Initial keyframe with DPR=2, 2560x1440 viewport & 1920x1080 frame -> capped at 1280x720
  wsInst.onmessage({ data: buildFramePacket({ flags: 1, width: 1920, height: 1080, tsMs: 10 }) });
  assert.equal(ctl.canvas.width, 1280);
  assert.equal(ctl.canvas.height, 720);
  assert.deepEqual(drawCalls[0], { w: 1280, h: 720 });

  // While paused (after first frame), both key & delta frames drop before VideoDecoder
  ctl.setPaused(true);
  const beforePausedCount = decoded.length;
  wsInst.onmessage({ data: buildFramePacket({ flags: 1, tsMs: 20 }) });
  wsInst.onmessage({ data: buildFramePacket({ flags: 0, tsMs: 30 }) });
  assert.equal(decoded.length, beforePausedCount, 'Paused controller must drop frames before VideoDecoder after first frame');
  ctl.setPaused(false);

  // Keyframe backlog >= 3 triggers reset + configure before decoding latest keyframe
  queueDepth = 4;
  const cfgBefore = cfgCalls;
  wsInst.onmessage({ data: buildFramePacket({ flags: 1, tsMs: 40 }) });
  assert.equal(resetCalls, 1, 'Keyframe with decodeQueueSize >= 3 must trigger decoder.reset()');
  assert.equal(cfgCalls, cfgBefore + 1, 'Keyframe backlog reset must reconfigure decoder');
  assert.equal(decoded[decoded.length - 1], 'key');

  // WS error payload logs warning and notifies onError
  wsInst.onmessage({ data: JSON.stringify({ type: 'error', code: 'unauthorized_control_command', error: 'forbidden' }) });
  assert.equal(warns.some((w) => w.includes('unauthorized_control_command')), true);
  assert.equal(errors.some((e) => e.code === 'unauthorized_control_command'), true);
  ctl.destroy();

  // 3) Worker mode: paused early-exit, keyframe >=3 reset, resizeWidth/resizeHeight cap <= 960x540 & never upscale
  const workerPosted = [];
  const resizeCalls = [];
  let wWs = null, wQueue = 0, wReset = 0, wCfg = 0, wDecodes = 0;
  class WWs { constructor() { this.readyState = 1; wWs = this; } send() {} close() { this.readyState = 3; } }
  class WDec {
    constructor({ output }) { this.output = output; this.state = 'configured'; }
    get decodeQueueSize() { return wQueue; }
    configure() { wCfg += 1; this.state = 'configured'; }
    reset() { wReset += 1; wQueue = 0; }
    decode(chunk) {
      wDecodes += 1;
      this.output({ displayWidth: 1280, displayHeight: 720, close() {} });
    }
    close() { this.state = 'closed'; }
  }
  const wSelf = { onmessage: null, postMessage(m) { workerPosted.push(m); }, close() {} };
  const wCanvas = { getContext: (k) => (k === 'bitmaprenderer' ? { transferFromImageBitmap() {} } : null), width: 0, height: 0 };
  vm.runInNewContext(LIVE_SCENE_WORKER_SRC, {
    self: wSelf,
    performance: { now: clock.getNow },
    Date: { now: clock.getNow },
    setTimeout: clock.setTimer,
    clearTimeout: clock.clearTimer,
    WebSocket: WWs,
    VideoDecoder: WDec,
    EncodedVideoChunk: MockChunk,
    createImageBitmap: (fr, ro) => { resizeCalls.push(ro || null); return Promise.resolve({ close() {} }); },
    OffscreenCanvas: class { getContext() { return null; } },
  });
  wSelf.onmessage({
    data: {
      type: 'init', canvas: wCanvas, port: 59903, token: 'wtok', width: 1280, height: 720,
      viewportWidth: 960, viewportHeight: 540, dpr: 2, paused: true, throttled: false, baseFps: 30, switchSeq: 1, micaIntervalMs: 1800,
    },
  });
  wWs.onopen({});
  // Cold start while paused allows first keyframe -> resizes 1280x720 down to 960x540 (DPR capped <=1)
  wWs.onmessage({ data: new Uint8Array(buildFramePacket({ flags: 1, width: 1280, height: 720, tsMs: 10 })) });
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(wCanvas.width, 960);
  assert.equal(wCanvas.height, 540);
  assert.equal(resizeCalls[0]?.resizeWidth, 960);
  assert.equal(resizeCalls[0]?.resizeHeight, 540);
  // Subsequent paused frames dropped immediately
  const dBefore = wDecodes;
  wWs.onmessage({ data: new Uint8Array(buildFramePacket({ flags: 1, width: 1280, height: 720, tsMs: 20 })) });
  assert.equal(wDecodes, dBefore);
  wSelf.onmessage({ data: { type: 'resume' } });
  // Worker backlog keyframe >= 3 triggers reset + reconfigure
  wQueue = 3;
  const wCfgBefore = wCfg;
  wWs.onmessage({ data: new Uint8Array(buildFramePacket({ flags: 1, width: 1280, height: 720, tsMs: 30 })) });
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(wReset, 1);
  assert.equal(wCfg, wCfgBefore + 1);
  assert.equal(wDecodes, dBefore + 1);
  wSelf.onmessage({ data: { type: 'destroy' } });

  // 4) Runtime integration: domBus.isBusy() / data-ag-cs-win-blur trigger 12fps & pause RPCs
  const rtDom = createSettingsMiniDom();
  const rtRpc = [];
  let rtBusy = false;
  const rtWin = {
    document: rtDom.doc, innerWidth: 1280, innerHeight: 720,
    setTimeout, clearTimeout, Date,
    __agDomBus: { isBusy: () => rtBusy, isStreaming: () => false },
    WebSocket: class { constructor() { this.readyState = 1; } send() {} close() {} },
    VideoDecoder: MockDec, EncodedVideoChunk: MockChunk,
    addEventListener() {}, removeEventListener() {},
    __agPrismWallpaperCall: (raw) => { rtRpc.push(JSON.parse(raw)); return Promise.resolve('{"ok":true}'); },
  };
  const wpClient = require(path.join(ROOT, 'vendor', 'wallpaper', 'wallpaper-client.js')).createWallpaperClient({ window: rtWin, document: rtDom.doc });
  try {
    wpClient.attachRuntimeModules();
    wpClient.applyConfig({
      schemaVersion: 2, enabled: true, mediaType: 'live-scene',
      liveScene: { port: 59904, token: 'rtok', width: 1280, height: 720, fps: 30, workshopId: '3001', switchSeq: 1 },
      slotMediaMeta: { dark: { mediaType: 'live-scene', liveScene: { port: 59904, token: 'rtok', width: 1280, height: 720, fps: 30, workshopId: '3001', switchSeq: 1 } } },
      slots: { dark: { mediaType: 'live-scene', source: { kind: 'steam', steamId: '3001' } } },
    });
    rtBusy = true;
    wpClient.syncVideoPlayback();
    assert.equal(rtRpc.some((r) => r.action === 'we-scene-throttle' && r.payload?.fps === 12), true);
    rtBusy = false;
    wpClient.syncVideoPlayback();
    assert.equal(rtRpc.some((r) => r.action === 'we-scene-throttle' && r.payload?.fps === 30), true);
  } finally {
    wpClient.destroy();
  }
});

test('Codex P1-3 + P1-2 + P2-8 回归: 多实例 viewerId 独立与 destroy 释放、断连恢复重连及 Worker switchSeq Mica 隔离', async () => {
  const clock = createFakeClock(2000);
  const { doc } = createCanvasMockDom();
  const callsA = [], callsB = [];
  const wsList = [];
  class MockWs {
    constructor(url) { this.url = url; this.readyState = 1; wsList.push(this); }
    send() {}
    close() { this.readyState = 3; }
  }
  class MockDec {
    constructor() { this.state = 'configured'; }
    configure() {}
    decode() {}
    reset() {}
    close() { this.state = 'closed'; }
  }
  class MockChunk { constructor(o) { Object.assign(this, o); } }

  let recoverPort = 59980;
  const ctlA = createLiveSceneController({
    window: { document: doc, setTimeout: clock.setTimer, clearTimeout: clock.clearTimer, Date: { now: clock.getNow }, WebSocket: MockWs, VideoDecoder: MockDec, EncodedVideoChunk: MockChunk },
    document: doc, stageEl: doc.createElement('div'),
    liveScene: { port: 59910, token: 'tokA', fps: 30, switchSeq: 1, workshopId: '777' },
    useWorker: false,
    onControlPlayback: (action, payload) => {
      callsA.push({ action, payload });
      if (action === 'we-scene-pause' && payload.paused === false) {
        return Promise.resolve({
          ok: true, recovered: true, paused: false,
          liveScene: { port: ++recoverPort, token: 'tokRecovered', fps: 30, switchSeq: 2, workshopId: '777' },
        });
      }
      return Promise.resolve({ ok: true });
    },
    WebSocketImpl: MockWs, VideoDecoderImpl: MockDec, EncodedVideoChunkImpl: MockChunk,
  });
  const ctlB = createLiveSceneController({
    window: { document: doc, setTimeout: clock.setTimer, clearTimeout: clock.clearTimer, Date: { now: clock.getNow }, WebSocket: MockWs, VideoDecoder: MockDec, EncodedVideoChunk: MockChunk },
    document: doc, stageEl: doc.createElement('div'),
    liveScene: { port: 59910, token: 'tokA', fps: 30, switchSeq: 1, workshopId: '777' },
    useWorker: false,
    onControlPlayback: (action, payload) => { callsB.push({ action, payload }); return Promise.resolve({ ok: true }); },
    WebSocketImpl: MockWs, VideoDecoderImpl: MockDec, EncodedVideoChunkImpl: MockChunk,
  });

  assert.notEqual(ctlA.getViewerId(), ctlB.getViewerId(), 'Distinct live-scene instances must generate unique viewerIds');
  ctlA.setPaused(true);
  ctlA.setPaused(false);
  await new Promise((r) => setImmediate(r));
  // Recovered bridge descriptor triggers automatic reconnect to new port/token/switchSeq
  assert.ok(wsList.some((s) => s.url.includes(`:${recoverPort}/stream?token=tokRecovered`)), 'Must reconnect WS onto recovered port & token');
  assert.equal(ctlA.getDebugState().switchSeq, 2);

  ctlB.destroy();
  assert.equal(callsB.slice(-1)[0].action, 'we-scene-pause');
  assert.equal(callsB.slice(-1)[0].payload.release, true);
  assert.equal(callsB.slice(-1)[0].payload.viewerId, ctlB.getViewerId());
  ctlA.destroy();

  // P2-8 Worker mode: stale switchSeq Mica frames dropped; matching switchSeq passes with firstInScene=true
  assert.ok(LIVE_SCENE_WORKER_SRC.includes('switchSeq:fSeq'), 'Worker mica postMessage must carry fSeq');
  const micaSeen = [];
  const workerMsgs = [];
  let workerRef = null;
  class FakeWorker {
    constructor() { workerRef = this; this.onmessage = null; this.onerror = null; }
    postMessage(m) { workerMsgs.push(m); }
    terminate() {}
  }
  const fakeOffCv = {
    style: {},
    setAttribute() {}, removeAttribute() {}, remove() {}, getContext() { return null; },
    transferControlToOffscreen() { return { width: 1280, height: 720 }; },
  };
  const wDoc = createCanvasMockDom().doc;
  const origCE = wDoc.createElement.bind(wDoc);
  wDoc.createElement = (tag) => (String(tag).toLowerCase() === 'canvas' ? fakeOffCv : origCE(tag));
  const wCtl = createLiveSceneController({
    window: {
      document: wDoc, setTimeout: clock.setTimer, clearTimeout: clock.clearTimer, Date: { now: clock.getNow },
      Worker: FakeWorker, Blob: class {}, URL: { createObjectURL: () => 'blob:w1', revokeObjectURL() {} }, OffscreenCanvas: class {},
    },
    document: wDoc, stageEl: wDoc.createElement('div'),
    liveScene: { port: 59920, token: 'tokW', fps: 30, switchSeq: 1, workshopId: '888' },
    WorkerImpl: FakeWorker, BlobImpl: class {}, UrlApi: { createObjectURL: () => 'blob:w1', revokeObjectURL() {} }, OffscreenCanvasImpl: class {},
    onMicaPixels: (_rgba, w, h, meta) => micaSeen.push({ w, h, meta }),
  });
  wCtl.beginHotSwitch('http://127.0.0.1/s2.jpg', 2, '888');
  const px = new Uint8ClampedArray(30 * 17 * 4);
  workerRef.onmessage({ data: { type: 'mica', switchSeq: 1, rgba: px.buffer, width: 30, height: 17 } });
  assert.equal(micaSeen.length, 0, 'Stale switchSeq=1 Mica frame must be discarded after beginHotSwitch(2)');
  workerRef.onmessage({ data: { type: 'mica', switchSeq: 2, rgba: px.buffer, width: 30, height: 17 } });
  assert.equal(micaSeen.length, 1);
  assert.equal(micaSeen[0].meta.firstInScene, true);
  assert.equal(micaSeen[0].meta.switchSeq, 2);
  wCtl.destroy();
});
