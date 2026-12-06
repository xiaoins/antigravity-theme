import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { writeFileAtomicSync, writeFileAtomicAsync } from '../src/daemon/fs-atomic.mjs';
import { writeFileAtomicNoSymlinkSync } from '../src/utils/fs-safe.cjs';

test('atomic writers preserve the complete original when replacement fails, without copying over it', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'prism-atomic-failure-'));
  const target = path.join(dir, 'config.json');
  const old = '{"keep":"original"}\n', next = '{"keep":"replacement"}\n';
  const rename = fs.renameSync, copy = fs.copyFileSync;
  const renameAsync = fs.promises.rename, copyAsync = fs.promises.copyFile;
  let copies = 0;
  try {
    fs.renameSync = () => { throw Object.assign(new Error('sharing conflict'), { code: 'EPERM' }); };
    fs.promises.rename = async () => { throw Object.assign(new Error('sharing conflict'), { code: 'EPERM' }); };
    fs.copyFileSync = () => { copies++; throw new Error('Must never overwrite original'); };
    fs.promises.copyFile = async () => { copies++; throw new Error('Must never overwrite original'); };
    for (const write of [writeFileAtomicSync, writeFileAtomicNoSymlinkSync, writeFileAtomicAsync]) {
      fs.writeFileSync(target, old);
      await assert.rejects(async () => write(target, next), { code: 'EPERM' });
      assert.equal(fs.readFileSync(target, 'utf8'), old);
      assert.deepEqual(fs.readdirSync(dir), ['config.json']);
    }
    assert.equal(copies, 0);
  } finally {
    fs.renameSync = rename; fs.copyFileSync = copy;
    fs.promises.rename = renameAsync; fs.promises.copyFile = copyAsync;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('atomic async writes honor cancellation and both APIs replace successfully', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'prism-atomic-success-'));
  try {
    const target = path.join(dir, 'config.json');
    writeFileAtomicSync(target, 'old');
    assert.equal(await writeFileAtomicAsync(target, 'cancelled', { shouldAbort: () => true }), false);
    assert.equal(fs.readFileSync(target, 'utf8'), 'old');
    assert.equal(await writeFileAtomicAsync(target, 'new'), true);
    assert.equal(fs.readFileSync(target, 'utf8'), 'new');
    assert.deepEqual(fs.readdirSync(dir), ['config.json']);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
