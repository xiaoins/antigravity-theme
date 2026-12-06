import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { Worker } from 'node:worker_threads';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { acquireProcessFileLock } from '../src/utils/process-file-lock.cjs';
import { restoreArchiveBatch } from '../sidecars/daemon/conversation-archive.mjs';

function deadPid() {
  const pid = Number(execFileSync(process.execPath, ['-e', 'console.log(process.pid)'], { encoding: 'utf8', windowsHide: true }));
  assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' });
  return pid;
}

test('archive restore recovers a dead owner, but never steals a live or unverifiable lock', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'prism-archive-lock-'));
  const convDir = path.join(dir, 'conv'), archiveDir = path.join(dir, 'archive');
  fs.mkdirSync(convDir); fs.mkdirSync(archiveDir);
  const lock = path.join(archiveDir, '.archive.lock');
  const restore = () => restoreArchiveBatch({ convDir, archiveDir, checkRunning: () => false });
  try {
    fs.writeFileSync(lock, JSON.stringify({ pid: deadPid(), startedAt: '2020-01-01T00:00:00Z' }));
    assert.equal(restore().code, 'NO_BATCH');
    assert.equal(fs.existsSync(lock), false);
    for (const raw of ['', '{}', '{bad', JSON.stringify({ pid: process.pid, startedAt: '2020-01-01T00:00:00Z' })]) {
      fs.writeFileSync(lock, raw);
      assert.equal(restore().code, 'ARCHIVE_LOCKED');
      assert.equal(fs.readFileSync(lock, 'utf8'), raw);
    }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('recovery guard can recover after a crash; release does not remove a replacement lock', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'prism-lock-generation-'));
  try {
    const lock = path.join(dir, 'test.lock');
    const raw = JSON.stringify({ pid: deadPid(), startedAt: '2020-01-01T00:00:00Z' });
    const generation = crypto.createHash('sha256').update(raw).digest('hex').slice(0, 16);
    fs.writeFileSync(lock, raw);
    fs.writeFileSync(`${lock}.recover-${generation}`, raw);
    const release = acquireProcessFileLock(lock);
    assert.equal(typeof release, 'function');
    assert.equal(acquireProcessFileLock(lock), null, 'Another contender must not enter');
    assert.deepEqual(fs.readdirSync(dir), ['test.lock']);
    const replacement = JSON.stringify({ pid: process.pid, token: 'other-owner' });
    fs.writeFileSync(lock, replacement);
    release();
    assert.equal(fs.readFileSync(lock, 'utf8'), replacement);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('concurrent stale-lock recovery admits exactly one writer', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'prism-lock-race-'));
  const workers = [];
  try {
    const lock = path.join(dir, 'race.lock');
    fs.writeFileSync(lock, JSON.stringify({ pid: deadPid() }));
    const modulePath = fileURLToPath(new URL('../src/utils/process-file-lock.cjs', import.meta.url));
    for (let i = 0; i < 4; i++) {
      workers.push(new Worker(`
        const { parentPort, workerData } = require('node:worker_threads');
        const { acquireProcessFileLock } = require(workerData.modulePath);
        parentPort.once('message', () => {
          const release = acquireProcessFileLock(workerData.lock);
          parentPort.postMessage(Boolean(release));
          parentPort.once('message', () => { if (release) release(); parentPort.close(); });
        });
        parentPort.postMessage('ready');
      `, { eval: true, workerData: { lock, modulePath } }));
    }
    await Promise.all(workers.map(w => once(w, 'message')));
    const results = workers.map(w => once(w, 'message'));
    workers.forEach(w => w.postMessage('start'));
    assert.equal((await Promise.all(results)).filter(([acquired]) => acquired).length, 1);
    const exits = workers.map(w => once(w, 'exit'));
    workers.forEach(w => w.postMessage('release'));
    await Promise.all(exits);
    assert.deepEqual(fs.readdirSync(dir), []);
  } finally {
    await Promise.all(workers.map(w => w.terminate()));
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('process-file-lock gracefully handles EXDEV/ENOTSUP and transient linkSync failures while staying exclusive', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'prism-lock-link-fallback-'));
  const origLinkSync = fs.linkSync;
  try {
    for (const code of ['EXDEV', 'ENOTSUP']) {
      const lock = path.join(dir, `${code.toLowerCase()}.lock`);
      fs.linkSync = () => {
        throw Object.assign(new Error(`simulated ${code}`), { code });
      };
      const release = acquireProcessFileLock(lock);
      assert.equal(typeof release, 'function', `Expected lock acquisition to succeed via exclusive open fallback on ${code}`);
      assert.equal(acquireProcessFileLock(lock), null, `Contender must be blocked while ${code} lock is held`);
      release();
      assert.deepEqual(fs.readdirSync(dir), [], `No residual files allowed after ${code} lock release`);
    }
  } finally {
    fs.linkSync = origLinkSync;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('process-file-lock recovers aged abandoned corrupt lock while preserving fresh locks, and tasklist unknown preserves live Windows lock', async () => {
  const { isArchiveOwnerProcessAlive } = await import('../sidecars/daemon/archive-lock-guard.mjs');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'prism-lock-corrupt-'));
  try {
    const lock = path.join(dir, 'corrupt.lock');
    fs.writeFileSync(lock, '');
    const past = new Date(Date.now() - 20000);
    fs.utimesSync(lock, past, past);
    const release = acquireProcessFileLock(lock);
    assert.equal(typeof release, 'function', 'Abandoned >10s empty lock must be recovered cleanly');
    release();

    // Windows tasklist timeout/error must NOT be misclassified as exited
    assert.equal(
      isArchiveOwnerProcessAlive(process.pid, {
        platform: 'win32',
        isPidAliveFn: () => true,
        execFn: () => { throw new Error('ETIMEDOUT'); },
      }),
      true,
      'tasklist failure/timeout must conservatively treat live PID as alive'
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('process-file-lock normal release retries transient Windows EBUSY and preserves replacement locks', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'prism-lock-release-retry-'));
  const origUnlinkSync = fs.unlinkSync;
  try {
    if (process.platform === 'win32') {
      const lock = path.join(dir, 'retry.lock');
      const release = acquireProcessFileLock(lock);
      assert.equal(typeof release, 'function');
      let unlinkCalls = 0;
      fs.unlinkSync = (p) => {
        if (p === lock && unlinkCalls < 2) {
          unlinkCalls += 1;
          throw Object.assign(new Error('EBUSY'), { code: 'EBUSY' });
        }
        return origUnlinkSync(p);
      };
      release();
      assert.equal(unlinkCalls, 2, 'release() must retry transient Windows EBUSY on unlinkSync');
      assert.equal(fs.existsSync(lock), false, 'lock file must be removed once transient EBUSY clears');

      // If lock file was replaced before retry, release() must NOT delete the replacement lock
      fs.unlinkSync = origUnlinkSync;
      const lock2 = path.join(dir, 'replaced.lock');
      const release2 = acquireProcessFileLock(lock2);
      assert.equal(typeof release2, 'function');
      let swapped = false;
      fs.unlinkSync = (p) => {
        if (p === lock2 && !swapped) {
          swapped = true;
          fs.writeFileSync(lock2, JSON.stringify({ pid: process.pid, token: 'foreign-owner' }), 'utf8');
          throw Object.assign(new Error('EACCES'), { code: 'EACCES' });
        }
        return origUnlinkSync(p);
      };
      release2();
      assert.equal(fs.existsSync(lock2), true, 'replacement lock token must never be deleted on retry');
      origUnlinkSync(lock2);
    }
  } finally {
    fs.unlinkSync = origUnlinkSync;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
