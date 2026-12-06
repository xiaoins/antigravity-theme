// Obsidian Prism — Channel 7 浅色槽切换、每壁纸独立记忆账本 (mediaPresets LRU 64) 与重置回归测试
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

import {
  DEFAULT_WALLPAPER_CONFIG_V2,
  MAX_MEDIA_PRESETS,
  computeMediaKey,
  sanitizeStoredConfig,
} from '../vendor/wallpaper/recipe-store.mjs';
import {
  createWallpaperService,
  getSmartDefaultPreset,
  sanitizeMediaPresets,
} from '../vendor/wallpaper/wallpaper-service.mjs';

const require = createRequire(import.meta.url);
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');
const wallpaperClientPath = path.join(ROOT, 'vendor', 'wallpaper', 'wallpaper-client.js');
const wallpaperClientMod = require(wallpaperClientPath);

function mkTempDir(prefix = 'prism-wp-presets-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function makePngBytes(seed = 0x42, extraBytes = 24) {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  return Buffer.concat([sig, Buffer.alloc(extraBytes, seed)]);
}

function createMiniDom(initialTheme = 'dark') {
  const mk = (tag, init = {}) => {
    const attrs = new Map(Object.entries(init).map(([k, v]) => [k, String(v)]));
    const cls = new Set(String(init.class || '').split(/\s+/).filter(Boolean));
    const styles = new Map();
    const listeners = new Map();
    const children = [];
    let text = '';
    const el = {
      nodeType: 1,
      tagName: String(tag).toUpperCase(),
      ownerDocument: null,
      parentElement: null,
      parentNode: null,
      children,
      childNodes: children,
      hidden: false,
      src: '',
      paused: true,
      dataset: {},
      classList: {
        add(...cs) { for (const c of cs) if (c) cls.add(c); attrs.set('class', [...cls].join(' ')); },
        remove(...cs) { for (const c of cs) cls.delete(c); attrs.set('class', [...cls].join(' ')); },
        contains(c) { return cls.has(c); },
      },
      style: {
        setProperty(k, v) { styles.set(k, String(v)); this[k] = String(v); },
        getPropertyValue(k) { return styles.get(k) || ''; },
        removeProperty(k) { styles.delete(k); delete this[k]; },
      },
      get id() { return attrs.get('id') || ''; },
      set id(v) { if (v) attrs.set('id', String(v)); else attrs.delete('id'); },
      get className() { return [...cls].join(' '); },
      set className(v) { cls.clear(); for (const c of String(v || '').split(/\s+/).filter(Boolean)) cls.add(c); attrs.set('class', [...cls].join(' ')); },
      get firstChild() { return children[0] || null; },
      get textContent() { return text; },
      set textContent(v) { text = String(v ?? ''); },
      setAttribute(k, v) { attrs.set(k, String(v)); if (k === 'class') this.className = String(v); },
      getAttribute(k) { return attrs.has(k) ? attrs.get(k) : null; },
      hasAttribute(k) { return attrs.has(k); },
      removeAttribute(k) { attrs.delete(k); },
      appendChild(c) { if (c.parentElement) c.remove(); c.parentElement = c.parentNode = this; c.ownerDocument = doc; children.push(c); return c; },
      insertBefore(c, ref) { if (c.parentElement) c.remove(); c.parentElement = c.parentNode = this; c.ownerDocument = doc; const i = ref ? children.indexOf(ref) : -1; if (i >= 0) children.splice(i, 0, c); else children.push(c); return c; },
      removeChild(c) { const i = children.indexOf(c); if (i >= 0) children.splice(i, 1); c.parentElement = c.parentNode = null; return c; },
      remove() { if (this.parentElement) this.parentElement.removeChild(this); },
      addEventListener(t, f) { if (!listeners.has(t)) listeners.set(t, new Set()); listeners.get(t).add(f); },
      removeEventListener(t, f) { listeners.get(t)?.delete(f); },
      querySelector(sel) {
        const walk = (n) => {
          for (const ch of n.children) {
            if (sel.startsWith('#') && ch.id === sel.slice(1)) return ch;
            if (sel.startsWith('.') && ch.classList.contains(sel.slice(1))) return ch;
            const r = walk(ch);
            if (r) return r;
          }
          return null;
        };
        return walk(this);
      },
      querySelectorAll() { return []; },
    };
    return el;
  };

  const html = mk('html', { 'data-ag-cs-theme': initialTheme });
  const head = mk('head');
  const body = mk('body');
  const doc = {
    documentElement: html,
    head,
    body,
    hidden: false,
    hasFocus: () => true,
    createElement: (t) => mk(t),
    getElementById: (id) => {
      const walk = (n) => { if (n.id === id) return n; for (const c of n.children) { const r = walk(c); if (r) return r; } return null; };
      return walk(html);
    },
    querySelector: (s) => html.querySelector(s),
    querySelectorAll: () => [],
    addEventListener() {},
    removeEventListener() {},
  };
  html.appendChild(head);
  html.appendChild(body);
  const win = {
    document: doc,
    navigator: { language: 'zh-CN' },
    addEventListener() {},
    removeEventListener() {},
    setTimeout,
    clearTimeout,
  };
  return { win, doc, html, body };
}

function loadL0ClientFactory(win) {
  const src = fs.readFileSync(wallpaperClientPath, 'utf8');
  const sb = {
    window: win,
    document: win.document,
    setTimeout,
    clearTimeout,
    Promise,
    Map,
    Set,
    Number,
    String,
    Boolean,
    Array,
    Object,
    Math,
    JSON,
    RegExp,
    Symbol,
  };
  sb.globalThis = sb;
  vm.runInNewContext(src, sb, { filename: 'wallpaper-client.js' });
  return sb.__agPrismWallpaperFactory;
}

// ---------------------------------------------------------------------------
// a) 默认配置与显式 activeSlotKey / effectiveSlotKey 契约
// ---------------------------------------------------------------------------

test('a) recipe-store & wallpaper-service: 单槽真源下 activeSlotKey 与 effectiveSlotKey 恒为 dark 且 adaptiveTint 默认 true', async () => {
  assert.equal(DEFAULT_WALLPAPER_CONFIG_V2.syncLightDarkSlot, false);
  assert.equal(DEFAULT_WALLPAPER_CONFIG_V2.adaptiveTint, true);

  const sanitized = sanitizeStoredConfig({});
  assert.equal(sanitized.syncLightDarkSlot, false);
  assert.equal(sanitized.adaptiveTint, true);

  const tmpDir = mkTempDir('prism-wp-defaults-');
  const configPath = path.join(tmpDir, 'obsidian-prism-wallpaper.json');
  const svc = createWallpaperService({ configPath });
  try {
    const darkCfg = svc.getConfigSync('dark');
    assert.equal(darkCfg.syncLightDarkSlot, false);
    assert.equal(darkCfg.adaptiveTint, true);
    assert.equal(darkCfg.activeSlotKey, 'dark');
    assert.equal(darkCfg.effectiveSlotKey, 'dark');

    const lightCfg = svc.getConfigSync('light');
    assert.equal(lightCfg.syncLightDarkSlot, false);
    assert.equal(lightCfg.adaptiveTint, true);
    assert.equal(lightCfg.activeSlotKey, 'dark');
    assert.equal(lightCfg.effectiveSlotKey, 'dark');

    const lightState = svc.getStateSync('light');
    assert.equal(lightState.ok, true);
    assert.equal(lightState.activeSlotKey, 'dark');
    assert.equal(lightState.effectiveSlotKey, 'dark');
    assert.equal(lightState.adaptiveTint, true);
    assert.equal(lightState.config.activeSlotKey, 'dark');
    assert.equal(lightState.config.effectiveSlotKey, 'dark');

    const syncedRes = await svc.handleRpc('save-config', {
      syncLightDarkSlot: true,
      adaptiveTint: false,
      activeTheme: 'light',
    });
    assert.equal(syncedRes.ok, true);
    assert.equal(syncedRes.activeSlotKey, 'dark');
    assert.equal(syncedRes.effectiveSlotKey, 'dark');
    assert.equal(syncedRes.adaptiveTint, false);
    assert.equal(syncedRes.config.activeSlotKey, 'dark');
    assert.equal(syncedRes.config.effectiveSlotKey, 'dark');

    const splitRes = await svc.handleRpc('save-config', {
      syncLightDarkSlot: false,
      adaptiveTint: true,
      activeTheme: 'light',
    });
    assert.equal(splitRes.ok, true);
    assert.equal(splitRes.activeSlotKey, 'dark');
    assert.equal(splitRes.effectiveSlotKey, 'dark');
    assert.equal(splitRes.adaptiveTint, true);
    assert.equal(splitRes.config.activeSlotKey, 'dark');
    assert.equal(splitRes.config.effectiveSlotKey, 'dark');
  } finally {
    await svc.dispose();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// b) 单槽统一深色舞台：activeTheme=light 时仍锁定 slots.dark 与 data-ag-wp-live="dark"
// ---------------------------------------------------------------------------

test('b) 单槽统一深色舞台：activeTheme=light 时切换壁纸统一写入 slots.dark，且 wallpaper-client 锁定 dark 舞台与媒体', async () => {
  const tmpDir = mkTempDir('prism-wp-light-slot-');
  const configPath = path.join(tmpDir, 'obsidian-prism-wallpaper.json');
  const darkWall = path.join(tmpDir, 'dark-wall.png');
  const lightWall1 = path.join(tmpDir, 'light-wall-1.png');
  const lightWall2 = path.join(tmpDir, 'light-wall-2.png');
  fs.writeFileSync(darkWall, makePngBytes(0x11, 32));
  fs.writeFileSync(lightWall1, makePngBytes(0x77, 36));
  fs.writeFileSync(lightWall2, makePngBytes(0x99, 40));

  const svc = createWallpaperService({ configPath });
  const env = createMiniDom('dark');
  const l0Factory = loadL0ClientFactory(env.win);
  const client = l0Factory({ window: env.win, document: env.doc });

  try {
    const darkRes = await svc.handleRpc('save-config', {
      enabled: true,
      activeTheme: 'dark',
      mediaPath: darkWall,
    });
    assert.equal(darkRes.ok, true);
    assert.equal(darkRes.config.syncLightDarkSlot, false);
    assert.ok(darkRes.config.slots.dark.source.path.endsWith('dark-wall.png'));

    const lightRes1 = await svc.handleRpc('save-config', {
      enabled: true,
      activeTheme: 'light',
      mediaPath: lightWall1,
    });
    assert.equal(lightRes1.ok, true);
    assert.equal(lightRes1.activeSlotKey, 'dark');
    assert.equal(lightRes1.effectiveSlotKey, 'dark');
    assert.ok(lightRes1.config.slots.dark.source.path.endsWith('light-wall-1.png'));
    assert.ok(lightRes1.config.slotMediaUrls.dark);

    client.applyConfig(darkRes.config);
    assert.equal(client.getState().activeSlotKey, 'dark');
    assert.equal(client.getState().effectiveSlotKey, 'dark');
    let mediaEl = env.doc.querySelector('.ag-prism-wp-media');
    assert.ok(mediaEl);
    assert.equal(mediaEl.src, darkRes.config.slotMediaUrls.dark);

    env.html.setAttribute('data-ag-cs-theme', 'light');
    client.applyConfig(lightRes1.config);
    const stLight1 = client.getState();
    assert.equal(stLight1.activeSlotKey, 'dark');
    assert.equal(stLight1.effectiveSlotKey, 'dark');
    assert.equal(env.html.getAttribute('data-ag-prism-wallpaper'), 'on');
    mediaEl = env.doc.querySelector('.ag-prism-wp-media');
    assert.ok(mediaEl);
    assert.equal(mediaEl.src, lightRes1.config.slotMediaUrls.dark);

    const lightRes2 = await svc.handleRpc('save-config', {
      activeTheme: 'light',
      slots: { dark: { source: { kind: 'local', path: lightWall2 } } },
    });
    assert.equal(lightRes2.ok, true);
    assert.ok(lightRes2.config.slots.dark.source.path.endsWith('light-wall-2.png'));

    client.applyConfig(lightRes2.config);
    assert.equal(client.getState().activeSlotKey, 'dark');
    assert.equal(client.getState().effectiveSlotKey, 'dark');
    mediaEl = env.doc.querySelector('.ag-prism-wp-media');
    assert.equal(mediaEl.src, lightRes2.config.slotMediaUrls.dark);

    // 验证 --ag-prism-wp-* 从未写入 html.style，只写入 #ag-prism-wallpaper-root
    for (const v of ['--ag-prism-wp-opacity', '--ag-prism-wp-blur', '--ag-prism-wp-filter', '--ag-prism-wp-blur-pad', '--ag-prism-wp-dim', '--ag-prism-wp-fit']) {
      assert.equal(env.html.style.getPropertyValue(v), '', `html.style must not contain ${v}`);
    }
    const wpRoot = env.doc.getElementById('ag-prism-wallpaper-root');
    assert.ok(wpRoot && wpRoot.style.getPropertyValue('--ag-prism-wp-opacity'));
  } finally {
    client.destroy();
    await svc.dispose();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// c) 护城河 ④ mediaPresets 独立记忆账本、LRU 64 淘汰与防原型污染
// ---------------------------------------------------------------------------

test('c) mediaPresets 独立记忆账本：切新壁纸自动应用智能默认、切回无损还原专属调参、LRU 64 淘汰与防原型污染', async () => {
  const tmpDir = mkTempDir('prism-wp-ledger-');
  const configPath = path.join(tmpDir, 'obsidian-prism-wallpaper.json');
  const wallA = path.join(tmpDir, 'wall-a.png');
  const wallB = path.join(tmpDir, 'wall-b.png');
  fs.writeFileSync(wallA, makePngBytes(0x21, 32));
  fs.writeFileSync(wallB, makePngBytes(0x32, 32));

  const svc = createWallpaperService({ configPath });
  try {
    // 1. 选壁纸 A 并调整全部专属调参字段
    const setA = await svc.handleRpc('save-config', {
      enabled: true,
      slot: 'dark',
      mediaPath: wallA,
      opacity: 0.62,
      blurPx: 12,
      scale: 1.35,
      sat: 1.45,
      dimOverlay: 0.25,
      convOverlay: 0.3,
      mood: 'editorial',
      stage: 'aperture',
      fit: 'contain',
      focalX: 0.28,
      focalY: 0.72,
    });
    assert.equal(setA.ok, true);
    const keyA = Object.keys(setA.mediaPresets).find((k) => k.startsWith('local:')) || computeMediaKey(setA.config.slots.dark, 'dark');
    const savedA = setA.mediaPresets[keyA];
    assert.ok(savedA, `mediaPresets must store preset for ${keyA}`);
    assert.equal(savedA.opacity, 0.62);
    assert.equal(savedA.blurPx, 12);
    assert.equal(savedA.scale, 1.35);
    assert.equal(savedA.sat, 1.45);
    assert.equal(savedA.dimOverlay, 0.25);
    assert.equal(savedA.convOverlay, 0.3);
    assert.equal(savedA.mood, 'editorial');
    assert.equal(savedA.stage, 'aperture');
    assert.equal(savedA.fit, 'contain');
    assert.equal(savedA.focalX, 0.28);
    assert.equal(savedA.focalY, 0.72);

    // 2. 切换到全新未调校壁纸 B -> 自动应用智能默认，不继承 A 的脏参数
    const smartDark = getSmartDefaultPreset('dark');
    const switchB = await svc.handleRpc('save-config', {
      slot: 'dark',
      mediaPath: wallB,
    });
    assert.equal(switchB.ok, true);
    assert.equal(switchB.config.slots.dark.exposure, smartDark.exposure);
    assert.equal(switchB.config.slots.dark.blurPx, smartDark.blurPx);
    assert.equal(switchB.config.slots.dark.scale, smartDark.scale);
    assert.equal(switchB.config.slots.dark.sat, smartDark.sat);
    assert.equal(switchB.config.dimOverlay, smartDark.dimOverlay);
    assert.equal(switchB.config.convOverlay, smartDark.convOverlay);
    assert.equal(switchB.config.slots.dark.directorMood, smartDark.mood);
    assert.equal(switchB.config.slots.dark.stage, smartDark.stage);
    assert.equal(switchB.config.slots.dark.fit, smartDark.fit);
    assert.equal(switchB.config.slots.dark.focalX, smartDark.focalX);
    assert.equal(switchB.config.slots.dark.focalY, smartDark.focalY);

    // 3. 切回壁纸 A -> 无损还原全部专属调参
    const backA = await svc.handleRpc('save-config', {
      slot: 'dark',
      mediaPath: wallA,
    });
    assert.equal(backA.ok, true);
    assert.equal(backA.config.slots.dark.exposure, 0.62);
    assert.equal(backA.config.opacity, 0.62);
    assert.equal(backA.config.slots.dark.blurPx, 12);
    assert.equal(backA.config.slots.dark.scale, 1.35);
    assert.equal(backA.config.slots.dark.sat, 1.45);
    assert.equal(backA.config.dimOverlay, 0.25);
    assert.equal(backA.config.convOverlay, 0.3);
    assert.equal(backA.config.slots.dark.directorMood, 'editorial');
    assert.equal(backA.config.slots.dark.stage, 'aperture');
    assert.equal(backA.config.slots.dark.fit, 'contain');
    assert.equal(backA.config.slots.dark.focalX, 0.28);
    assert.equal(backA.config.slots.dark.focalY, 0.72);

    // 4. 超过 64 张按 LRU 淘汰最久未用项 + 拒绝 __proto__/constructor/prototype 原型污染
    const protoEvil = JSON.parse(
      '{"__proto__":{"polluted":true,"blurPx":20},"constructor":{"polluted":true},"prototype":{"polluted":true}}'
    );
    const bulkPresets = { ...protoEvil };
    for (let i = 1; i <= 70; i += 1) {
      bulkPresets[`steam:${2000 + i}`] = {
        opacity: 0.44,
        blurPx: 6,
        scale: 1.1,
        sat: 1.05,
        dimOverlay: 0.4,
        convOverlay: 0.5,
        mood: 'focus',
        stage: 'island',
        fit: 'cover',
        focalX: 0.5,
        focalY: 0.5,
        updatedAt: 1710000000000 + i * 1000,
      };
    }

    const sanitizedPresets = sanitizeMediaPresets(bulkPresets);
    assert.equal(({}).polluted, undefined, 'Object.prototype must not be polluted by sanitizeMediaPresets');
    assert.equal(Object.prototype.hasOwnProperty.call(sanitizedPresets, '__proto__'), false);
    assert.equal(Object.prototype.hasOwnProperty.call(sanitizedPresets, 'constructor'), false);
    assert.equal(Object.prototype.hasOwnProperty.call(sanitizedPresets, 'prototype'), false);
    assert.equal(Object.keys(sanitizedPresets).length, MAX_MEDIA_PRESETS);
    for (let i = 1; i <= 6; i += 1) {
      assert.equal(sanitizedPresets[`steam:${2000 + i}`], undefined, `oldest entry steam:${2000 + i} must be evicted`);
    }
    for (let i = 7; i <= 70; i += 1) {
      assert.ok(sanitizedPresets[`steam:${2000 + i}`], `recent entry steam:${2000 + i} must be kept`);
    }

    const storedCfg = sanitizeStoredConfig({ mediaPresets: bulkPresets });
    assert.equal(({}).polluted, undefined);
    assert.equal(Object.keys(storedCfg.mediaPresets).length, MAX_MEDIA_PRESETS);

    const savedBulk = await svc.handleRpc('save-config', { mediaPresets: bulkPresets });
    assert.equal(savedBulk.ok, true);
    assert.equal(({}).polluted, undefined);
    assert.equal(Object.prototype.hasOwnProperty.call(savedBulk.mediaPresets, '__proto__'), false);
    assert.equal(Object.prototype.hasOwnProperty.call(savedBulk.mediaPresets, 'constructor'), false);
    assert.equal(Object.prototype.hasOwnProperty.call(savedBulk.mediaPresets, 'prototype'), false);
    assert.equal(Object.keys(savedBulk.mediaPresets).length, MAX_MEDIA_PRESETS);
    assert.equal(savedBulk.mediaPresets['steam:2001'], undefined);
    assert.equal(savedBulk.mediaPresets['steam:2006'], undefined);
    assert.ok(savedBulk.mediaPresets['steam:2070']);
  } finally {
    await svc.dispose();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// d) reset-media-preset RPC 与 client.resetMediaPreset()
// ---------------------------------------------------------------------------

test('d) reset-media-preset RPC 与 client.resetMediaPreset(): 删除对应 mediaKey 记忆、恢复智能默认并同步刷新客户端状态', async () => {
  const tmpDir = mkTempDir('prism-wp-reset-');
  const configPath = path.join(tmpDir, 'obsidian-prism-wallpaper.json');
  const wallA = path.join(tmpDir, 'reset-a.png');
  const wallB = path.join(tmpDir, 'reset-b.png');
  fs.writeFileSync(wallA, makePngBytes(0x55, 32));
  fs.writeFileSync(wallB, makePngBytes(0x66, 32));

  const svc = createWallpaperService({ configPath });
  const env = createMiniDom('dark');
  const rpcLog = [];
  env.win.__agPrismWallpaperCall = (rawJson) => {
    const req = JSON.parse(rawJson);
    rpcLog.push(req);
    void svc.handleRpc(req.action, req.payload, {
      getActiveTheme: () => env.html.getAttribute('data-ag-cs-theme') || 'dark',
    }).then((res) => {
      env.win.__agPrismWallpaperResolve(req.id, res);
    });
  };

  const client = wallpaperClientMod.createWallpaperClient({ window: env.win, document: env.doc });
  try {
    // 1. 保存壁纸 A 的自定义参数，并同步到客户端
    const tuned = await svc.handleRpc('save-config', {
      enabled: true,
      slot: 'dark',
      mediaPath: wallA,
      opacity: 0.71,
      blurPx: 16,
      scale: 1.4,
      sat: 1.6,
      dimOverlay: 0.18,
      convOverlay: 0.22,
      mood: 'immersive',
      stage: 'island',
      fit: 'contain',
      focalX: 0.2,
      focalY: 0.8,
    });
    assert.equal(tuned.ok, true);
    const keyA = Object.keys(tuned.mediaPresets).find((k) => k.startsWith('local:'));
    assert.ok(keyA);
    client.applyConfig(tuned.config);
    assert.equal(client.getState().blurPx, 16);
    assert.equal(client.getState().slots.dark.stage, 'island');

    // 2. 非法原型 key 必须被 RPC 拒绝
    const badReset = await svc.handleRpc('reset-media-preset', { mediaKey: '__proto__' });
    assert.equal(badReset.ok, false);
    assert.equal(badReset.code, 'invalid-media-key');

    // 3. 通过 client.resetMediaPreset() 触发 reset-media-preset RPC：删除记忆并恢复智能默认
    const resetRes = await client.resetMediaPreset();
    assert.equal(resetRes.ok, true);
    assert.equal(resetRes.removed, true);
    assert.equal(resetRes.mediaKey, keyA);
    assert.equal(resetRes.mediaPresets[keyA], undefined);
    assert.ok(rpcLog.some((r) => r.action === 'reset-media-preset' && r.payload.slot === 'dark'));

    const smartDark = getSmartDefaultPreset('dark');
    assert.equal(resetRes.config.slots.dark.exposure, smartDark.exposure);
    assert.equal(resetRes.config.slots.dark.blurPx, smartDark.blurPx);
    assert.equal(resetRes.config.slots.dark.scale, smartDark.scale);
    assert.equal(resetRes.config.slots.dark.sat, smartDark.sat);
    assert.equal(resetRes.config.dimOverlay, smartDark.dimOverlay);
    assert.equal(resetRes.config.convOverlay, smartDark.convOverlay);
    assert.equal(resetRes.config.slots.dark.directorMood, smartDark.mood);
    assert.equal(resetRes.config.slots.dark.stage, smartDark.stage);
    assert.equal(resetRes.config.slots.dark.fit, smartDark.fit);
    assert.equal(resetRes.config.slots.dark.focalX, smartDark.focalX);
    assert.equal(resetRes.config.slots.dark.focalY, smartDark.focalY);

    // bridge onMutate 已自动将重置后配置同步回客户端
    const afterClient = client.getState();
    assert.equal(afterClient.blurPx, smartDark.blurPx);
    assert.equal(afterClient.slots.dark.stage, smartDark.stage);
    assert.equal(afterClient.mediaPresets[keyA], undefined);

    // 4. 切去 wallB 再切回 wallA，确认不会回弹旧参数
    await svc.handleRpc('save-config', { slot: 'dark', mediaPath: wallB, blurPx: 11 });
    const reselectA = await svc.handleRpc('save-config', { slot: 'dark', mediaPath: wallA });
    assert.equal(reselectA.ok, true);
    assert.equal(reselectA.config.slots.dark.blurPx, smartDark.blurPx);
    assert.equal(reselectA.config.slots.dark.stage, smartDark.stage);
    assert.equal(reselectA.mediaPresets[keyA], undefined);

    // 5. 显式传入 mediaKey 单槽锁定 dark 与 destroy 后保护
    const explicitRes = await client.resetMediaPreset('steam:9999', 'light');
    assert.equal(explicitRes.ok, true);
    assert.ok(rpcLog.some((r) => r.action === 'reset-media-preset' && r.payload.slot === 'dark' && r.payload.mediaKey === 'steam:9999'));

    client.destroy();
    const afterDestroy = await client.resetMediaPreset();
    assert.deepEqual(afterDestroy, { ok: false, destroyed: true });
  } finally {
    client.destroy();
    await svc.dispose();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
