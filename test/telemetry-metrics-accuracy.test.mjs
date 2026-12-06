import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

import {
  canonicalModelBase,
  requestCacheMetrics,
  trajectoryMetrics,
} from '../vendor/pulse-dashboard/sidecars/panel/metrics.mjs';
import { DiskStatistics } from '../vendor/pulse-dashboard/sidecars/panel/disk-statistics.mjs';
import { SessionHistory, safeMetrics, reconcileMetrics } from '../vendor/pulse-dashboard/sidecars/panel/history.mjs';
import { normalizeRendererTrajectory } from '../vendor/pulse-dashboard/sidecars/panel/renderer-rpc-adapter.mjs';
import { taskRecords, aggregateTaskUsage, safeTaskUsage } from '../vendor/pulse-dashboard/sidecars/panel/task-usage.mjs';
import { usageRecords } from '../vendor/pulse-dashboard/sidecars/panel/usage.mjs';
import { computeMetricsSnapshotSig } from '../src/daemon/metrics-delta.mjs';

const require = createRequire(import.meta.url);

function makeGen(opts = {}) {
  const {
    stepIndices = [0],
    model = 'Gemini 4 Neon (High)',
    responseModel = 'gemini-4-neon',
    provider = 'API_PROVIDER_GOOGLE_GEMINI',
    cacheReadTokens = 18000,
    cacheWriteTokens = 0,
    thinkingOutputTokens = 400,
    responseOutputTokens = 200,
    ttft = 4,
    stream = 3,
    responseId,
  } = opts;
  const inputTokens = Object.hasOwn(opts, 'inputTokens') ? opts.inputTokens : 2000;
  const outputTokens = Object.hasOwn(opts, 'outputTokens') ? opts.outputTokens : 600;
  const usage = {
    apiProvider: provider,
    ...(outputTokens !== undefined ? { outputTokens } : {}),
    ...(inputTokens !== undefined ? { inputTokens } : {}),
    ...(cacheReadTokens !== undefined ? { cacheReadTokens } : {}),
    ...(cacheWriteTokens !== undefined ? { cacheWriteTokens } : {}),
    ...(thinkingOutputTokens !== undefined ? { thinkingOutputTokens } : {}),
    ...(responseOutputTokens !== undefined ? { responseOutputTokens } : {}),
    ...(responseId ? { responseId } : {}),
  };
  return {
    stepIndices,
    chatModel: {
      modelDisplayName: model,
      responseModel,
      ...(ttft !== undefined ? { timeToFirstToken: ttft } : {}),
      ...(stream !== undefined ? { streamingDuration: stream } : {}),
      usage,
    },
  };
}

test('total-decode TPS includes thinking tokens, keeps responseTps, and falls back when outputTokens is absent', () => {
  const raw = {
    trajectory: {
      cascadeId: '11111111-2222-3333-4444-555555555555',
      steps: [
        { type: 'CORTEX_STEP_TYPE_USER_INPUT', metadata: {} },
        { type: 'CORTEX_STEP_TYPE_PLANNER_RESPONSE', plannerResponse: { response: 'ok', toolCalls: [] }, metadata: {} },
      ],
      generatorMetadata: [
        makeGen({
          stepIndices: [1],
          model: 'Gemini 4 Carbon (High)',
          outputTokens: 695,
          thinkingOutputTokens: 588,
          responseOutputTokens: 107,
          ttft: 8.0,
          stream: 7.25,
          responseId: 'r-think-1',
        }),
      ],
    },
  };

  const m = trajectoryMetrics(raw);
  assert.equal(m.rateBasis, 'total-output');
  assert.equal(m.rateVersion, 3);
  assert.ok(Math.abs(m.tps - 695 / 7.25) < 1e-6);
  assert.ok(Math.abs(m.sessionTps - 695 / 7.25) < 1e-6);
  assert.ok(Math.abs(m.windowTps - 695 / 7.25) < 1e-6);
  assert.ok(Math.abs(m.responseTps - 107 / 7.25) < 1e-6);
  assert.equal(m.counts.output, 695);
  assert.equal(m.counts.thinkingOutput, 588);
  assert.equal(m.counts.responseOutput, 107);

  // Missing outputTokens falls back cleanly to responseOutputTokens ('response' basis)
  const fallback = trajectoryMetrics({
    trajectory: {
      cascadeId: '11111111-2222-3333-4444-555555555550',
      steps: [{ type: 'CORTEX_STEP_TYPE_PLANNER_RESPONSE', metadata: {} }],
      generatorMetadata: [
        makeGen({ stepIndices: [0], outputTokens: undefined, thinkingOutputTokens: undefined, responseOutputTokens: 200, stream: 2.0, responseId: 'fb-1' }),
      ],
    },
  });
  assert.equal(fallback.rateBasis, 'response');
  assert.equal(fallback.tps, 100);
});

test('short-burst guard independently blocks >800 tok/s sub-second spikes and <10% tiny streams without harming real short replies', () => {
  const steps = [0, 1, 2, 3].map(() => ({
    type: 'CORTEX_STEP_TYPE_PLANNER_RESPONSE',
    plannerResponse: { response: 'ok', toolCalls: [] },
    metadata: {},
  }));
  const raw = {
    trajectory: {
      cascadeId: '11111111-2222-3333-4444-555555555556',
      steps,
      generatorMetadata: [
        // 1) Branch A ONLY (duration 0.6s < 1.0s, tps=1000 > 800, ratio=0.375 >= 0.10): must be quarantined
        makeGen({ stepIndices: [0], outputTokens: 600, thinkingOutputTokens: 100, responseOutputTokens: 500, ttft: 1.0, stream: 0.6, responseId: 'burst-tps-only' }),
        // 2) Branch B ONLY (duration 0.3s < 0.5s, tps=300 <= 800, ratio=0.3/8.3=0.036 < 0.10): must be quarantined
        makeGen({ stepIndices: [1], outputTokens: 90, thinkingOutputTokens: 40, responseOutputTokens: 50, ttft: 8.0, stream: 0.3, responseId: 'burst-ratio-only' }),
        // 3) Genuine 0.6s response after 8s prefill (tps=150 <= 800, duration >= 0.5s): must stay ok
        makeGen({ stepIndices: [2], outputTokens: 90, thinkingOutputTokens: 30, responseOutputTokens: 60, ttft: 8.0, stream: 0.6, responseId: 'ok-long-prefill' }),
        // 4) Genuine 0.3s short response (tps=100 <= 800, ratio=0.23 >= 0.10): must stay ok
        makeGen({ stepIndices: [3], outputTokens: 30, thinkingOutputTokens: 0, responseOutputTokens: 30, ttft: 1.0, stream: 0.3, responseId: 'ok-short' }),
      ],
    },
  };

  const m = trajectoryMetrics(raw);
  assert.equal(m.excludedTiming, 2);
  assert.equal(m.timingReasons['short-burst'], 2);
  assert.equal(m.measuredRequests, 2);
  assert.ok(Math.abs(m.sessionTps - (90 + 30) / (0.6 + 0.3)) < 1e-6);
  assert.equal(m.ttftSeconds, 1.0);
  assert.equal(m.latestTtftSeconds, 1.0);
  assert.equal(m.sessionTtftSeconds, (1.0 + 8.0 + 8.0 + 1.0) / 4);
});

test('active-model sliding window evicts samples beyond 5, isolates model family, and ignores tiny/compaction steps', () => {
  assert.equal(canonicalModelBase('Gemini 4 Neon (Extra High)'), 'gemini 4 neon');
  assert.equal(canonicalModelBase('Claude Opus 4.6 [1M] (High)'), 'claude opus 4 6');
  assert.equal(canonicalModelBase('Claude Opus 4.6 (High) [1M]'), 'claude opus 4 6');
  assert.equal(canonicalModelBase('ccs-proxy--Claude Opus 5.5 (High) [200k]'), 'claude opus 5 5');

  const steps = Array.from({ length: 9 }, (_, i) =>
    i === 8
      ? { type: 'CORTEX_STEP_TYPE_CHECKPOINT', checkpoint: { checkpointIndex: 1 }, metadata: {} }
      : { type: 'CORTEX_STEP_TYPE_PLANNER_RESPONSE', metadata: {} }
  );
  const gens = [
    // Prior slow Carbon step (50 tok/s)
    makeGen({ stepIndices: [0], model: 'Gemini 4 Carbon (High)', outputTokens: 500, thinkingOutputTokens: 200, responseOutputTokens: 300, stream: 10, responseId: 'c1' }),
    // 6 representative Neon steps: first is slow (50 tok/s) and MUST be evicted by the 5-sample window; next 5 are 150 tok/s
    makeGen({ stepIndices: [1], model: 'Gemini 4 Neon (High)', outputTokens: 500, thinkingOutputTokens: 250, responseOutputTokens: 250, stream: 10, responseId: 'n0-evicted' }),
    makeGen({ stepIndices: [2], model: 'Gemini 4 Neon (High)', outputTokens: 300, thinkingOutputTokens: 150, responseOutputTokens: 150, stream: 2, responseId: 'n1' }),
    makeGen({ stepIndices: [3], model: 'Gemini 4 Neon (Extra High)', outputTokens: 450, thinkingOutputTokens: 300, responseOutputTokens: 150, stream: 3, responseId: 'n2' }),
    makeGen({ stepIndices: [4], model: 'Gemini 4 Neon (High)', outputTokens: 300, thinkingOutputTokens: 150, responseOutputTokens: 150, stream: 2, responseId: 'n3' }),
    makeGen({ stepIndices: [5], model: 'Gemini 4 Neon (XHigh)', outputTokens: 300, thinkingOutputTokens: 150, responseOutputTokens: 150, stream: 2, responseId: 'n4' }),
    makeGen({ stepIndices: [6], model: 'Gemini 4 Neon (High)', outputTokens: 300, thinkingOutputTokens: 150, responseOutputTokens: 150, stream: 2, responseId: 'n5' }),
    // Tiny 10-token follow-up must not push out representative samples
    makeGen({ stepIndices: [7], model: 'Gemini 4 Neon (High)', outputTokens: 10, thinkingOutputTokens: 0, responseOutputTokens: 10, stream: 1, responseId: 'n-tiny' }),
    // Compaction checkpoint step with different model must not hijack activeModel, windowTps, or live cache
    makeGen({ stepIndices: [8], model: 'Gemini 4 Carbon (High)', outputTokens: 200, thinkingOutputTokens: 0, responseOutputTokens: 200, stream: 10, inputTokens: 100000, cacheReadTokens: 0, responseId: 'cp1' }),
  ];

  const m = trajectoryMetrics({ trajectory: { cascadeId: '11111111-2222-3333-4444-555555555557', steps, generatorMetadata: gens } });
  assert.equal(m.model, 'Gemini 4 Neon (High)');
  assert.ok(Math.abs(m.windowTps - 150) < 1e-6, `Expected 5-sample window to evict n0 and yield 150, got ${m.windowTps}`);
  assert.equal(m.tps, m.windowTps);
  assert.ok(m.sessionTps < 100, `Expected whole-session TPS < 100, got ${m.sessionTps}`);
  assert.equal(m.cache.latestHitRate, 0.9);
  assert.equal(m.cache.latestBreak, false);
});

test('cache breaks distinguish true prefix loss from large uncached tool outputs, and handle proto3 zero-input & provider 26 end-to-end', () => {
  // 1) Proto3 omitted inputTokens=0 across requestCacheMetrics, usageRecords (even unknown provider), and task-usage
  assert.deepEqual(
    requestCacheMetrics({ cacheReadTokens: '150000', apiProvider: 'API_PROVIDER_GOOGLE_GEMINI' }),
    { inputTokens: 150000, cachedTokens: 150000, cacheWriteTokens: 0, uncachedTokens: 0 }
  );
  assert.equal(requestCacheMetrics({ outputTokens: 100, apiProvider: 'API_PROVIDER_GOOGLE_GEMINI' }), null);
  const customUsageRows = usageRecords({
    trajectory: {
      steps: [{ type: 'CORTEX_STEP_TYPE_PLANNER_RESPONSE', metadata: {} }],
      generatorMetadata: [
        makeGen({ stepIndices: [0], provider: 'API_PROVIDER_CUSTOM', inputTokens: undefined, cacheReadTokens: 50000, outputTokens: 200, responseId: 'custom-0' }),
      ],
    },
  }, '11111111-2222-3333-4444-555555555551');
  assert.equal(customUsageRows[0].uncached, 0);
  assert.equal(customUsageRows[0].cacheRead, 50000);

  // 2) End-to-end normalizeRendererTrajectory with numeric Anthropic provider 26 (no model name hint)
  const normAnth = normalizeRendererTrajectory({
    status: 1,
    numTotalSteps: 1,
    numTotalGeneratorMetadata: 1,
    trajectory: {
      cascadeId: '11111111-2222-3333-4444-555555555552',
      steps: [{ type: 15, stepCase: 'plannerResponse', hasResponseText: true, metadata: {} }],
      generatorMetadata: [{
        stepIndices: [0],
        chatModel: {
          model: 1402,
          timeToFirstToken: { seconds: '1', nanos: 500000000 },
          streamingDuration: { seconds: '2', nanos: 0 },
          usage: { model: 1402, inputTokens: '1000', cacheReadTokens: '9000', outputTokens: '250', apiProvider: 26, responseId: 'anth-26' },
        },
      }],
    },
  }, '11111111-2222-3333-4444-555555555552');
  const anthMetrics = trajectoryMetrics(normAnth);
  assert.equal(anthMetrics.cache.complete, true);
  assert.equal(anthMetrics.cache.hitRate, 0.9);
  assert.equal(anthMetrics.cache.latestHitRate, 0.9);

  // 3) Anti-false-positive + separate break branches
  const steps = Array.from({ length: 6 }, () => ({ type: 'CORTEX_STEP_TYPE_PLANNER_RESPONSE', metadata: {} }));
  const gens = [
    // Step 0: 90% hit (18k cached / 20k)
    makeGen({ stepIndices: [0], inputTokens: 2000, cacheReadTokens: 18000, responseId: 'b0' }),
    // Step 1: Large 30k tool output, prefix cache INTACT & GREW (20k cached / 50k = 40%): MUST NOT be a break!
    makeGen({ stepIndices: [1], inputTokens: 30000, cacheReadTokens: 20000, responseId: 'b1-intact' }),
    // Step 2: Recovered 100% cached via proto3 omitted inputTokens (50k cached / 50k = 100%)
    makeGen({ stepIndices: [2], inputTokens: undefined, cacheReadTokens: 50000, responseId: 'b2-proto3' }),
    // Step 3: Branch 1 ONLY (partial prefix loss: 50k -> 20k cached, 100% -> 40%, cached > 0): break #1
    makeGen({ stepIndices: [3], inputTokens: 30000, cacheReadTokens: 20000, responseId: 'b3-partial-break' }),
    // Step 4: Tool follow-up with 0 input (neutral, must not alter latestBreak or breakCount)
    makeGen({ stepIndices: [4], inputTokens: 0, cacheReadTokens: 0, responseId: 'b4-zero' }),
    // Step 5: Branch 2 ONLY (prevHit 40% < 50%, prevCached 20k >= 20k -> curCached 0): break #2
    makeGen({ stepIndices: [5], inputTokens: 55000, cacheReadTokens: 0, responseId: 'b5-full-wipe' }),
  ];
  const raw = { trajectory: { cascadeId: '11111111-2222-3333-4444-555555555558', steps, generatorMetadata: gens } };
  const m = trajectoryMetrics(raw);

  const expectedCum = (18000 + 20000 + 50000 + 20000) / (20000 + 50000 + 50000 + 50000 + 55000);
  assert.ok(Math.abs(m.cache.hitRate - expectedCum) < 1e-9);
  assert.equal(m.cache.latestHitRate, 0);
  assert.equal(m.cache.breakCount, 2, 'Step 1 (intact prefix) must not count; Steps 3 and 5 must each count once');
  assert.equal(m.cache.latestBreak, true);
  assert.equal(m.cache.missingRequests, 0);
  assert.equal(m.tokens.complete, true);

  // Verify intact-prefix step alone produces breakCount === 0, latestBreak === false
  const intactOnly = trajectoryMetrics({ trajectory: { cascadeId: '11111111-2222-3333-4444-555555555559', steps: steps.slice(0, 2), generatorMetadata: gens.slice(0, 2) } });
  assert.equal(intactOnly.cache.breakCount, 0);
  assert.equal(intactOnly.cache.latestBreak, false);
  assert.equal(intactOnly.cache.latestHitRate, 0.4);

  // Task usage contract stays valid with proto3 zero-input records
  const recs = taskRecords(raw, '11111111-2222-3333-4444-555555555558');
  const agg = aggregateTaskUsage(recs, [], { subagents: 0, loadedSubagents: 0, state: 'ready' });
  const safe = safeTaskUsage(agg);
  assert.ok(safe, 'safeTaskUsage must accept proto3 zero-input records');
  assert.ok(Math.abs(safe.cache.hitRate - expectedCum) < 1e-9);
});

test('DiskStatistics matches in-memory trajectoryMetrics on short-burst, checkpoint exclusion, cache breaks, and TTFT', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'prism-disk-stats-'));
  const dbFile = path.join(dir, 'stats.sqlite');
  const cid = '22222222-3333-4444-5555-666666666666';
  const steps = [
    { type: 'CORTEX_STEP_TYPE_PLANNER_RESPONSE', metadata: {} },
    { type: 'CORTEX_STEP_TYPE_PLANNER_RESPONSE', metadata: {} },
    { type: 'CORTEX_STEP_TYPE_PLANNER_RESPONSE', metadata: {} },
    { type: 'CORTEX_STEP_TYPE_CHECKPOINT', checkpoint: { checkpointIndex: 1 }, metadata: {} },
  ];
  const gens = [
    makeGen({ stepIndices: [0], model: 'Gemini 4 Neon (High)', inputTokens: 2000, cacheReadTokens: 48000, outputTokens: 600, thinkingOutputTokens: 450, responseOutputTokens: 150, ttft: 5.0, stream: 3.0, responseId: 'd0' }),
    // Real cache break (48k -> 0) + short-burst (>800 tok/s at 0.6s)
    makeGen({ stepIndices: [1], model: 'Gemini 4 Neon (High)', inputTokens: 52000, cacheReadTokens: 0, outputTokens: 900, thinkingOutputTokens: 200, responseOutputTokens: 700, ttft: 2.0, stream: 0.6, responseId: 'd1' }),
    // Valid Neon step with distinct TTFT
    makeGen({ stepIndices: [2], model: 'Gemini 4 Neon (High)', inputTokens: 1000, cacheReadTokens: 52000, outputTokens: 450, thinkingOutputTokens: 300, responseOutputTokens: 150, ttft: 1.5, stream: 3.0, responseId: 'd2' }),
    // Checkpoint step must not pollute activeModel, cache, or latestTtft
    makeGen({ stepIndices: [3], model: 'Gemini 4 Carbon (High)', inputTokens: 60000, cacheReadTokens: 0, outputTokens: 200, thinkingOutputTokens: 0, responseOutputTokens: 200, ttft: 9.0, stream: 4.0, responseId: 'd3-cp' }),
  ];

  const mem = trajectoryMetrics({ trajectory: { cascadeId: cid, steps, generatorMetadata: gens } });
  const disk = new DiskStatistics({ file: dbFile, conversationId: cid });
  try {
    steps.forEach((s, i) => disk.addStep(i, s));
    gens.forEach((g, i) => disk.addGenerator(i, g));
    const { metrics: dm } = disk.finish({ numTotalSteps: steps.length, numTotalGeneratorMetadata: gens.length });
    assert.equal(dm.model, mem.model);
    assert.equal(dm.tps, mem.tps);
    assert.equal(dm.windowTps, mem.windowTps);
    assert.equal(dm.sessionTps, mem.sessionTps);
    assert.equal(dm.responseTps, mem.responseTps);
    assert.equal(dm.ttftSeconds, mem.ttftSeconds);
    assert.equal(dm.latestTtftSeconds, mem.latestTtftSeconds);
    assert.equal(dm.sessionTtftSeconds, mem.sessionTtftSeconds);
    assert.equal(dm.excludedTiming, mem.excludedTiming);
    assert.deepEqual(dm.timingReasons, mem.timingReasons);
    assert.equal(dm.cache.hitRate, mem.cache.hitRate);
    assert.equal(dm.cache.latestHitRate, mem.cache.latestHitRate);
    assert.equal(dm.cache.breakCount, 1);
    assert.equal(dm.cache.breakCount, mem.cache.breakCount);
    assert.equal(dm.cache.latestBreak, mem.cache.latestBreak);
  } finally {
    disk.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('SessionHistory round-trip, reconcileMetrics, legacy v2 invalidation, and delta signature sensitivity', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'prism-hist-'));
  const scope = 'a'.repeat(64);
  const cid = '33333333-4444-5555-6666-777777777777';
  try {
    const legacyV2 = safeMetrics({
      rateVersion: 2,
      rateBasis: 'response',
      tps: 35,
      windowTps: 35,
      sessionTps: 35,
      responseTps: 35,
      latestTps: 35,
      measuredRequests: 3,
      cache: { inputTokens: 10000, cachedTokens: 8000, hitRate: 0.8 },
    }, cid);
    assert.equal(legacyV2.tps, null);
    assert.equal(legacyV2.windowTps, null);
    assert.equal(legacyV2.sessionTps, null);
    assert.equal(legacyV2.responseTps, null);
    assert.equal(legacyV2.rateBasis, 'all-output');
    assert.equal(legacyV2.latestRateStatus, 'legacy');
    assert.equal(legacyV2.cache.breakCount, 0);

    const history = new SessionHistory(dir);
    const freshV3 = {
      rateVersion: 3,
      rateBasis: 'total-output',
      requests: 4,
      measuredRequests: 4,
      counts: { input: 2000, output: 1600, responseOutput: 600, thinkingOutput: 1000, cacheRead: 8000, cacheWrite: 0 },
      tps: 155,
      windowTps: 155,
      sessionTps: 140,
      responseTps: 60,
      latestTps: 162,
      ttftSeconds: 1.85,
      sessionTtftSeconds: 3.1,
      latestTtftSeconds: 1.85,
      cache: { inputTokens: 10000, cachedTokens: 8000, cacheWriteTokens: 0, uncachedTokens: 2000, outputTokens: 1600, measuredRequests: 4, missingRequests: 0, totalTokens: 11600, hitRate: 0.8, latestHitRate: 0.0, latestInputTokens: 6000, latestCachedTokens: 0, latestCacheWriteTokens: 0, breakCount: 1, latestBreak: true, complete: true },
      complete: true,
    };
    const saved = await history.save(scope, cid, freshV3);
    assert.ok(saved);
    const loaded = await history.load(scope, cid);
    assert.equal(loaded.metrics.tps, 155);
    assert.equal(loaded.metrics.windowTps, 155);
    assert.equal(loaded.metrics.sessionTps, 140);
    assert.equal(loaded.metrics.responseTps, 60);
    assert.equal(loaded.metrics.ttftSeconds, 1.85);
    assert.equal(loaded.metrics.sessionTtftSeconds, 3.1);
    assert.equal(loaded.metrics.cache.latestHitRate, 0);
    assert.equal(loaded.metrics.cache.breakCount, 1);
    assert.equal(loaded.metrics.cache.latestBreak, true);

    const reconciled = reconcileMetrics(loaded.metrics, { ...freshV3, requests: 5, counts: { ...freshV3.counts, output: 2000 }, tps: 170, windowTps: 170, cache: { ...freshV3.cache, measuredRequests: 5, latestHitRate: 0.96, latestBreak: false } }, saved.savedAt);
    assert.equal(reconciled.tps, 170);
    assert.equal(reconciled.cache.latestHitRate, 0.96);
    assert.equal(reconciled.cache.latestBreak, false);

    const base = { connection: 'live', groups: [], speed: { tps: 150, windowTps: 150, ttftSeconds: 2.0, latestTtftSeconds: 2.0, cache: { hitRate: 0.85, latestHitRate: 0.98, breakCount: 0, latestBreak: false } } };
    const sigBase = computeMetricsSnapshotSig(base);
    assert.notEqual(sigBase, computeMetricsSnapshotSig({ ...base, speed: { ...base.speed, cache: { ...base.speed.cache, latestHitRate: 0.0, breakCount: 1, latestBreak: true } } }));
    assert.notEqual(sigBase, computeMetricsSnapshotSig({ ...base, speed: { ...base.speed, windowTps: 185 } }));
    assert.notEqual(sigBase, computeMetricsSnapshotSig({ ...base, speed: { ...base.speed, latestTtftSeconds: 4.5 } }));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('inline-fallback + pulse-vial-bridge co-mount stays consistent on TTFT and renders tiered cache-break warnings', async () => {
  const { createTelemetryController } = require('../vendor/pulse-dashboard/inline-fallback.js');
  const { mountPulseVialBridge } = require('../pulse-vial-bridge.js');

  class FakeEl {
    constructor(tag, doc) {
      this.tagName = String(tag || 'div').toUpperCase();
      this.ownerDocument = doc;
      this.children = [];
      this.parentElement = null;
      this.parentNode = null;
      this.attrs = new Map();
      this.listeners = new Map();
      this.hidden = false;
      this.textContent = '';
      this.style = {
        setProperty: (k, v) => { this.style[k] = v; },
        removeProperty: (k) => { delete this.style[k]; },
        getPropertyValue: (k) => this.style[k] || '',
      };
      this.isConnected = true;
    }
    get firstChild() { return this.children[0] || null; }
    get firstElementChild() { return this.children[0] || null; }
    get nextSibling() {
      if (!this.parentElement) return null;
      const i = this.parentElement.children.indexOf(this);
      return i >= 0 ? this.parentElement.children[i + 1] || null : null;
    }
    get id() { return this.attrs.get('id') || ''; }
    set id(v) { if (v) this.attrs.set('id', String(v)); else this.attrs.delete('id'); }
    get className() { return this.attrs.get('class') || ''; }
    set className(v) { this.attrs.set('class', String(v)); }
    setAttribute(k, v) { this.attrs.set(k, String(v)); }
    getAttribute(k) { return this.attrs.has(k) ? this.attrs.get(k) : null; }
    removeAttribute(k) { this.attrs.delete(k); }
    hasAttribute(k) { return this.attrs.has(k); }
    appendChild(child) { child.parentElement = this; child.parentNode = this; this.children.push(child); return child; }
    insertBefore(child, ref) {
      const idx = this.children.indexOf(ref);
      child.parentElement = this; child.parentNode = this;
      if (idx >= 0) this.children.splice(idx, 0, child); else this.children.push(child);
      return child;
    }
    remove() {
      if (this.parentElement) {
        const i = this.parentElement.children.indexOf(this);
        if (i >= 0) this.parentElement.children.splice(i, 1);
      }
      this.parentElement = this.parentNode = null;
      this.isConnected = false;
    }
    addEventListener(t, fn) { if (!this.listeners.has(t)) this.listeners.set(t, []); this.listeners.get(t).push(fn); }
    removeEventListener(t, fn) { const a = this.listeners.get(t); if (a) this.listeners.set(t, a.filter((x) => x !== fn)); }
    attachShadow() { this.shadowRoot = new FakeEl('#shadow', this.ownerDocument); return this.shadowRoot; }
    getElementById(id) {
      if (this.id === id) return this;
      for (const c of this.children) { const hit = c.getElementById(id); if (hit) return hit; }
      return null;
    }
    matches(sel) {
      return String(sel).split(',').map((s) => s.trim()).filter(Boolean).some((p) => {
        if (p.startsWith('#')) return this.id === p.slice(1);
        if (p.startsWith('.')) return this.className.split(/\s+/).includes(p.slice(1));
        const am = p.match(/^\[([^=\]]+)(?:="([^"]*)")?\]$/);
        if (am) return am[2] !== undefined ? this.getAttribute(am[1]) === am[2] : this.hasAttribute(am[1]);
        return false;
      });
    }
    querySelectorAll(sel) {
      const out = [];
      const walk = (node) => {
        for (const c of node.children) {
          if (c.matches(sel)) out.push(c);
          walk(c);
        }
      };
      walk(this);
      return out;
    }
    querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
    closest(sel) {
      for (let cur = this; cur; cur = cur.parentElement) {
        if (cur.matches(sel)) return cur;
      }
      return null;
    }
    getBoundingClientRect() { return { left: 0, top: 0, right: 900, bottom: 40, width: 900, height: 40 }; }
  }

  const doc = new FakeEl('#document', null);
  doc.documentElement = new FakeEl('html', doc);
  doc.body = new FakeEl('body', doc);
  doc.appendChild(doc.documentElement);
  doc.documentElement.appendChild(doc.body);
  doc.createElement = (tag) => new FakeEl(tag, doc);

  const conv = new FakeEl('div', doc);
  conv.setAttribute('data-testid', 'conversation-view');
  conv.setAttribute('data-cascade-id', '44444444-5555-6666-7777-888888888888');
  const footer = new FakeEl('div', doc);
  footer.className = 'agy-composer-footer';
  footer.appendChild(new FakeEl('button', doc));
  footer.appendChild(new FakeEl('button', doc));
  conv.appendChild(footer);
  doc.body.appendChild(conv);

  let nextSnap = {
    connection: 'live',
    quotaContext: 'local:test',
    groups: [],
    speed: {
      model: 'Gemini 4 Neon (High)',
      tps: 158.4,
      windowTps: 158.4,
      sessionTps: 112.0,
      latestTps: 164.2,
      ttftSeconds: 3.15,
      sessionTtftSeconds: 6.2,
      latestTtftSeconds: 3.15,
      rounds: 5,
      cache: { hitRate: 0.856, latestHitRate: 0.988, breakCount: 0, latestBreak: false, totalTokens: 280000 },
      context: { model: 'Gemini 4 Neon (High)', usedTokens: 120000, maxTokens: 512000, usedFraction: 0.234, sampledAt: '2026-12-02T00:00:01.000Z' },
    },
  };

  const win = {
    document: doc,
    location: { href: 'https://app.local/c/44444444-5555-6666-7777-888888888888', pathname: '/c/44444444-5555-6666-7777-888888888888', hash: '' },
    navigator: { language: 'zh-CN' },
    innerWidth: 1200,
    addEventListener: () => {},
    removeEventListener: () => {},
    __agPrismMetricsCall: (payload) => {
      const { id } = JSON.parse(payload);
      queueMicrotask(() => win.__agPrismMetricsResolve?.(id, nextSnap));
    },
  };

  const ctl = createTelemetryController({ window: win, document: doc });
  const bridge = mountPulseVialBridge({ win, doc, autoPoll: false, allowMultiple: true, defaultMode: 'bar' });
  try {
    ctl.sync({ telemetryModule: 'on', language: 'zh-CN' });
    await ctl.refresh({ force: true });
    const bar = ctl.getPrimaryBar();
    const sr = bar.shadowRoot;
    sr.getElementById('context-card').hidden = false;
    await bridge.sync();

    // All three TTFT surfaces (#ttft, #context-speed, pulse-vial-bridge telemetry bar) MUST agree on 3.15s
    assert.equal(sr.getElementById('ttft').textContent, '3.15s');
    assert.match(sr.getElementById('context-speed').textContent, /158\.4 tok\/s · TTFT 3\.15s/);
    assert.match(sr.querySelector('[data-ag-pulse-telemetry]').textContent, /TTFT 3\.15s/);
    assert.equal(sr.getElementById('cache-rate').textContent, '98.8%');
    assert.equal(sr.getElementById('context-cache').textContent, '98.8% (累计 85.6%)');
    assert.equal(sr.querySelector('[data-card="cache"]').getAttribute('data-warn'), null);

    // Partial prefix break (48% hit, latestBreak=true) -> amber data-warn="1"
    nextSnap = {
      ...nextSnap,
      speed: {
        ...nextSnap.speed,
        cache: { hitRate: 0.84, latestHitRate: 0.48, breakCount: 1, latestBreak: true, totalTokens: 340000 },
        context: { ...nextSnap.speed.context, sampledAt: '2026-12-02T00:00:03.000Z' },
      },
    };
    await ctl.refresh({ force: true });
    assert.equal(sr.querySelector('[data-card="cache"]').getAttribute('data-warn'), '1');
    assert.equal(sr.getElementById('context-cache').getAttribute('data-warn'), '1');

    // Severe cache break (0% hit, latestBreak=true) -> red data-warn="2"
    nextSnap = {
      ...nextSnap,
      speed: {
        ...nextSnap.speed,
        cache: { hitRate: 0.812, latestHitRate: 0.0, breakCount: 2, latestBreak: true, totalTokens: 400000 },
        context: { ...nextSnap.speed.context, sampledAt: '2026-12-02T00:00:05.000Z' },
      },
    };
    await ctl.refresh({ force: true });
    assert.equal(sr.getElementById('cache-rate').textContent, '0.0%');
    assert.equal(sr.getElementById('context-cache').textContent, '0.0% (累计 81.2%)');
    assert.equal(sr.querySelector('[data-card="cache"]').getAttribute('data-warn'), '2');
    assert.equal(sr.getElementById('context-cache').getAttribute('data-warn'), '2');

    // English locale renders ASCII-clean 'avg'
    ctl.sync({ telemetryModule: 'on', language: 'en' });
    assert.equal(sr.getElementById('context-cache').textContent, '0.0% (avg 81.2%)');
  } finally {
    bridge.destroy();
    ctl.destroy();
  }
});

test('trajectoryMetrics tolerates tool steps with null/undefined metadata when storage is absent', () => {
  const m = trajectoryMetrics({
    trajectory: {
      cascadeId: '55555555-6666-7777-8888-999999999999',
      steps: [
        { type: 'CORTEX_STEP_TYPE_RUN_COMMAND', metadata: null },
        { type: 'CORTEX_STEP_TYPE_TOOL', metadata: undefined },
        { type: 'CORTEX_STEP_TYPE_PLANNER_RESPONSE', metadata: {} },
      ],
      generatorMetadata: [
        makeGen({ stepIndices: [2], outputTokens: 120, thinkingOutputTokens: 20, responseOutputTokens: 100, ttft: 1.0, stream: 1.0, responseId: 'null-meta-1' }),
      ],
    },
  });
  assert.equal(m.steps, 3);
  assert.equal(m.toolSeconds, 0);
});
