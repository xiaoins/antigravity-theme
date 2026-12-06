import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  WE_PROPS_STORE_FILENAME,
  createWePropsStore,
  loadScenePropsEntry,
  readWeNativeOverrides,
  readWePropsStoreSync,
  resetScenePropsEntry,
  resolveWePropsStorePath,
  saveScenePropsEntry,
  syncFromWeNative,
  writeWePropsStoreSync,
} from '../src/daemon/wallpaper-we-props-store.mjs';
import { parseWeProjectProperties } from '../src/daemon/wallpaper-we-properties.mjs';

function makeTmp(prefix = 'prism-we-props-') {
  return fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
}

function sha256File(fp) {
  return crypto.createHash('sha256').update(fs.readFileSync(fp)).digest('hex');
}

function makeSampleSchema() {
  return parseWeProjectProperties({
    title: 'Cyber Shrine',
    type: 'scene',
    general: {
      properties: {
        bloom: { type: 'bool', text: 'Bloom', value: true, order: 1 },
        speed: { type: 'slider', text: 'Speed', value: 1.0, min: 0, max: 5, step: 0.1, fraction: true, order: 2 },
        tint: { type: 'color', text: 'Tint', value: '0 0 0', order: 3 },
        mode: {
          type: 'combo',
          text: 'Mode',
          value: '0',
          options: [{ label: 'Day', value: '0' }, { label: 'Night', value: '1' }],
          order: 4,
        },
      },
    },
  });
}

test('obsidian-prism-we-props.json 路径解析、原子落盘、跨深浅槽持久化与原型污染过滤', () => {
  const tmp = makeTmp('prism-we-props-basic-');
  const configPath = path.join(tmp, 'cfg', 'obsidian-prism-wallpaper.json');
  const homeDir = path.join(tmp, 'home');
  const sidecarDataDir = path.join(tmp, 'sidecar');
  const schema = makeSampleSchema();

  try {
    assert.equal(
      resolveWePropsStorePath({ configPath }),
      path.join(tmp, 'cfg', WE_PROPS_STORE_FILENAME)
    );
    assert.equal(
      resolveWePropsStorePath({ homeDir }),
      path.join(homeDir, '.gemini', 'config', WE_PROPS_STORE_FILENAME)
    );

    const store = createWePropsStore({ configPath, sidecarDataDir });
    const malicious = JSON.parse('{"bloom":false,"speed":3.2,"tint":"1 0 0.5","mode":"1","__proto__":{"polluted":true},"constructor":{"bad":1}}');
    const saved = store.save('29001122', malicious, { parsedSchema: schema });
    assert.equal(saved.ok, true);
    assert.equal(saved.source, 'prism');
    assert.equal(saved.values.bloom, false);
    assert.equal(saved.values.speed, 3.2);
    assert.equal(saved.values.tint, '#ff0080');
    assert.equal(saved.values.mode, '1');
    assert.equal(({}).polluted, undefined, '绝不可污染 Object.prototype');

    const storePath = store.resolvePath();
    assert.equal(fs.existsSync(storePath), true);
    const rawDisk = JSON.parse(fs.readFileSync(storePath, 'utf8'));
    assert.equal(rawDisk.schemaVersion, 1);
    assert.equal(rawDisk.items['29001122'].source, 'prism');
    assert.equal(rawDisk.items['29001122'].values.tint, '#ff0080');
    assert.equal(Object.prototype.hasOwnProperty.call(rawDisk.items['29001122'].values, '__proto__'), false);

    // 模拟重开实例读取同一 workshopId（跨深浅槽统一记忆）
    const reloaded = loadScenePropsEntry('29001122', { configPath, sidecarDataDir, parsedSchema: schema });
    assert.equal(reloaded.ok, true);
    assert.equal(reloaded.source, 'prism');
    assert.deepEqual(reloaded.values, { bloom: false, speed: 3.2, tint: '#ff0080', mode: '1' });

    assert.throws(() => saveScenePropsEntry('../evil', { bloom: true }, { configPath }), /Invalid Steam Workshop ID/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('损坏 JSON 与非法 Schema 自动隔离为 .corrupt.<ts> 且最多仅保留最新 2 份', () => {
  const tmp = makeTmp('prism-we-props-corrupt-');
  const configPath = path.join(tmp, 'obsidian-prism-wallpaper.json');
  const storePath = resolveWePropsStorePath({ configPath });
  const sidecarDataDir = path.join(tmp, 'sidecar');

  try {
    fs.mkdirSync(path.dirname(storePath), { recursive: true });
    // 连续触发 4 次损坏隔离（含非法 JSON、非法 schemaVersion、空数组、非对象 items）
    const badPayloads = [
      '{broken-json',
      JSON.stringify({ schemaVersion: 99, items: {} }),
      '[]',
      JSON.stringify({ schemaVersion: 1, items: 'not-an-object' }),
    ];
    for (const payload of badPayloads) {
      fs.writeFileSync(storePath, payload, 'utf8');
      const res = readWePropsStoreSync({ configPath, sidecarDataDir });
      assert.equal(res.schemaVersion, 1);
      assert.deepEqual(res.items, {});
      assert.ok(res.quarantinedPath && res.quarantinedPath.includes('.corrupt.'));
      assert.equal(fs.existsSync(storePath), false, '损坏原文件应已被移走隔离');
    }

    const corruptFiles = fs.readdirSync(tmp).filter((f) => f.startsWith(`${WE_PROPS_STORE_FILENAME}.corrupt.`));
    assert.equal(corruptFiles.length, 2, `最多仅保留最新 2 份 .corrupt.* 备份，实际=${corruptFiles.length}`);

    // 隔离后应可正常原子写入恢复
    const saved = saveScenePropsEntry('123456', { bloom: false }, { configPath, sidecarDataDir });
    assert.equal(saved.ok, true);
    assert.equal(readWePropsStoreSync({ configPath }).items['123456'].values.bloom, false);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('旧 we-scene-props/<id>.json（baseDir 与 sidecarDataDir、包装与扁平格式）幂等只读迁移且绝不删旧档', () => {
  const tmp = makeTmp('prism-we-props-migrate-');
  const configPath = path.join(tmp, 'cfg', 'obsidian-prism-wallpaper.json');
  const baseDir = path.join(tmp, 'base');
  const sidecarDataDir = path.join(tmp, 'sidecar');
  const schema = makeSampleSchema();

  try {
    // 1) baseDir 下包装格式 { workshopId, properties, updatedAt }
    const legacyBaseFile = path.join(baseDir, 'we-scene-props', '111222.json');
    fs.mkdirSync(path.dirname(legacyBaseFile), { recursive: true });
    fs.writeFileSync(legacyBaseFile, JSON.stringify({
      workshopId: '111222',
      properties: { bloom: false, speed: 2.5, tint: '0 1 0', mode: '1' },
      updatedAt: 1700000000000,
    }), 'utf8');

    // 2) sidecarDataDir 下扁平格式
    const legacySidecarFile = path.join(sidecarDataDir, 'we-scene-props', '333444.json');
    fs.mkdirSync(path.dirname(legacySidecarFile), { recursive: true });
    fs.writeFileSync(legacySidecarFile, JSON.stringify({ bloom: true, speed: 4.0, mode: '1' }), 'utf8');

    const load1 = loadScenePropsEntry('111222', { configPath, baseDir, sidecarDataDir, parsedSchema: schema });
    assert.equal(load1.migrated, true);
    assert.equal(load1.source, 'prism');
    assert.deepEqual(load1.values, { bloom: false, speed: 2.5, tint: '#00ff00', mode: '1' });
    assert.equal(fs.existsSync(legacyBaseFile), true, '旧 baseDir 属性文件绝不可被删除');

    // 第二次读取应直接命中新库，不再迁移
    const load1Again = loadScenePropsEntry('111222', { configPath, baseDir, sidecarDataDir, parsedSchema: schema });
    assert.equal(load1Again.migrated, false);
    assert.equal(load1Again.source, 'prism');
    assert.equal(load1Again.values.speed, 2.5);

    // 读取仅存在于 sidecarDataDir 的旧扁平档
    const load2 = loadScenePropsEntry('333444', { configPath, baseDir, sidecarDataDir, parsedSchema: schema });
    assert.equal(load2.migrated, true);
    assert.equal(load2.source, 'prism');
    assert.equal(load2.values.speed, 4);
    assert.equal(load2.values.mode, '1');
    assert.equal(fs.existsSync(legacySidecarFile), true, '旧 sidecarDataDir 属性文件绝不可被删除');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('正版 WE config.json <User>.wproperties 只读继承、浮点色转 Hex、重置防偷导与零写入校验', () => {
  const tmp = makeTmp('prism-we-props-native-');
  const configPath = path.join(tmp, 'cfg', 'obsidian-prism-wallpaper.json');
  const sidecarDataDir = path.join(tmp, 'sidecar');
  const weDir = path.join(tmp, 'we-app');
  const weExe = path.join(weDir, 'wallpaper64.exe');
  const weCfgPath = path.join(weDir, 'config.json');
  const schema = makeSampleSchema();

  try {
    fs.mkdirSync(weDir, { recursive: true });
    const weCfgContent = JSON.stringify({
      '?installdirectory': weDir,
      OtherUser: {
        wproperties: {
          'D:/Steam/steamapps/workshop/content/431960/778800/project.json': {
            Monitor0: { bloom: true, speed: 0.5 },
          },
        },
      },
      TestUser: {
        wproperties: {
          'D:\\SteamLibrary\\steamapps\\workshop\\content\\431960\\778800\\project.json': {
            Monitor0: { bloom: false, speed: 3.5, tint: '0.5 0.25 1', mode: '1', __proto__: { x: 1 } },
            Monitor1: { bloom: true, speed: 1.0 },
          },
          'D:/SteamLibrary/steamapps/workshop/content/431960/778801/scene.json': {
            Monitor0: {},
            Monitor1: { speed: { value: 4.5 } },
          },
        },
      },
    }, null, 2);
    // 加 BOM 验证去 BOM 读取
    fs.writeFileSync(weCfgPath, `\uFEFF${weCfgContent}`, 'utf8');
    const beforeHash = sha256File(weCfgPath);
    const beforeStat = fs.statSync(weCfgPath);

    // 1) 直接测试 readWeNativeOverrides：优先匹配 username 与 Monitor0，归一化浮点色
    const nativeHit = readWeNativeOverrides(weExe, '778800', {}, { username: 'TestUser', parsedSchema: schema });
    assert.equal(nativeHit.found, true);
    assert.equal(nativeHit.hasOverrides, true);
    assert.equal(nativeHit.monitorKey, 'Monitor0');
    assert.equal(nativeHit.normalizedValues.bloom, false);
    assert.equal(nativeHit.normalizedValues.speed, 3.5);
    assert.equal(nativeHit.normalizedValues.tint, '#8040ff');
    assert.equal(nativeHit.normalizedValues.mode, '1');

    // Monitor0 为空时自动回退 Monitor1 并解包 { value }
    const mon1Hit = readWeNativeOverrides(weExe, '778801', { file: 'scene.json' }, { username: 'TestUser', parsedSchema: schema });
    assert.equal(mon1Hit.found, true);
    assert.equal(mon1Hit.hasOverrides, true);
    assert.equal(mon1Hit.monitorKey, 'Monitor1');
    assert.equal(mon1Hit.normalizedValues.speed, 4.5);

    // 2) 首次 loadScenePropsEntry 无 Prism 记录时自动继承为 we-imported 并落盘
    const imported = loadScenePropsEntry('778800', {
      configPath, sidecarDataDir, weExe, username: 'TestUser', parsedSchema: schema,
    });
    assert.equal(imported.source, 'we-imported');
    assert.equal(imported.importedFromWe, true);
    assert.equal(imported.hasWeNativeOverrides, true);
    assert.equal(imported.values.tint, '#8040ff');
    assert.equal(imported.values.speed, 3.5);

    // 3) 用户显式 reset 后变为 default，再次 load 绝不重新自动偷导 WE
    const resetRes = resetScenePropsEntry('778800', {
      configPath, sidecarDataDir, weExe, username: 'TestUser', parsedSchema: schema,
    });
    assert.equal(resetRes.source, 'default');
    assert.equal(resetRes.explicitReset, true);
    assert.equal(resetRes.hasWeNativeOverrides, true);
    assert.deepEqual(resetRes.values, schema.defaults);

    const afterResetLoad = loadScenePropsEntry('778800', {
      configPath, sidecarDataDir, weExe, username: 'TestUser', parsedSchema: schema,
    });
    assert.equal(afterResetLoad.source, 'default');
    assert.equal(afterResetLoad.explicitReset, true);
    assert.equal(afterResetLoad.importedFromWe, false);
    assert.equal(afterResetLoad.hasWeNativeOverrides, true);
    assert.deepEqual(afterResetLoad.values, schema.defaults);

    // 4) 用户手动点「同步原版 WE」可再次导回 we-imported
    const synced = syncFromWeNative('778800', {
      configPath, sidecarDataDir, weExe, username: 'TestUser', parsedSchema: schema,
    });
    assert.equal(synced.ok, true);
    assert.equal(synced.source, 'we-imported');
    assert.equal(synced.values.speed, 3.5);
    assert.equal(synced.values.tint, '#8040ff');

    // 5) 严格验证原版 WE config.json 字节哈希与 mtime 100% 未改动
    assert.equal(sha256File(weCfgPath), beforeHash, '绝不可写入或修改正版 WE config.json');
    assert.equal(fs.statSync(weCfgPath).mtimeMs, beforeStat.mtimeMs, '正版 WE config.json mtime 不可变化');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('writeWePropsStoreSync 超出体积上限时拒绝覆盖并保留既有文件', () => {
  const tmp = makeTmp('prism-we-props-limit-');
  const configPath = path.join(tmp, 'obsidian-prism-wallpaper.json');
  try {
    const okWrite = saveScenePropsEntry('111111', { speed: 2 }, { configPath });
    assert.equal(okWrite.ok, true);
    const storePath = okWrite.storePath;
    const prevBytes = fs.readFileSync(storePath, 'utf8');

    const tooBig = writeWePropsStoreSync({
      items: {
        111111: { values: { speed: 2, pad: 'x'.repeat(2048) }, source: 'prism', updatedAt: 1 },
      },
    }, { configPath, maxStoreBytes: 512 });
    assert.equal(tooBig.ok, false);
    assert.equal(tooBig.code, 'store_size_limit_exceeded');
    assert.equal(fs.readFileSync(storePath, 'utf8'), prevBytes, '超限拒绝写入后不得覆盖原文件');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
