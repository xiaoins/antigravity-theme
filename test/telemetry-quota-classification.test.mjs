import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(import.meta.dirname, '..');
const usageCore = require(path.join(ROOT, 'usage-core.js'));
const inlineMod = require(path.join(ROOT, 'vendor', 'pulse-dashboard', 'inline-fallback.js'));

const UNIFIED_GEMINI_POOL = {
  id: 'gemini',
  name: 'Gemini Models',
  description:
    'Models within this group: Gemini 4 Neon, Gemini 4 Carbon, Gemini 4 Argon, Gemini 4 Hydrogen, Orchestrator (Neon), Orchestrator (Carbon), Orchestrator (Argon), Gemini 3.8 Flash',
  windows: {
    '5h': { available: true, id: 'gemini-5h', remaining: 0.78, resetAt: '2026-11-28T18:00:00.000Z' },
    weekly: { available: true, id: 'gemini-weekly', remaining: 0.64, resetAt: '2026-12-03T00:00:00.000Z' },
  },
};

const DEDICATED_ARGON_POOL = {
  id: 'gemini-argon-wtu',
  name: 'Gemini (Argon)',
  description: 'Models within this group: Gemini 4 Argon',
  windows: {
    '5h': { available: false },
    weekly: { available: true, id: 'gemini-argon-wtu-weekly', remaining: 0.35, resetAt: '2026-12-03T00:00:00.000Z' },
  },
};

const CLAUDE_POOL = {
  id: 'claude',
  name: 'Claude / GPT',
  description: 'Models within this group: Claude Opus 4.6, Claude Sonnet 4.6, GPT-OSS',
  windows: {
    '5h': { available: true, id: 'claude-5h', remaining: 0.91, resetAt: '2026-11-28T18:00:00.000Z' },
    weekly: { available: true, id: 'claude-weekly', remaining: 0.88, resetAt: '2026-12-03T00:00:00.000Z' },
  },
};

test('quotaGroupKind & qKind classify Antigravity v2.35.2 unified Gemini Models pool as gemini despite Argon in description', () => {
  assert.equal(usageCore.quotaGroupKind(UNIFIED_GEMINI_POOL), 'gemini');
  assert.equal(usageCore.quotaGroupLabel(UNIFIED_GEMINI_POOL, 'en'), 'Gemini');
  assert.equal(usageCore.quotaGroupLabel(UNIFIED_GEMINI_POOL, 'zh-CN'), 'Gemini');
  assert.equal(inlineMod.qKind(UNIFIED_GEMINI_POOL), 'gemini');

  // Split Gemini Pro / Gemini Flash pools whose descriptions mention Argon remain gemini
  const geminiPro = {
    id: 'gemini-pro',
    name: 'Gemini Pro',
    description: 'Models within this group: Gemini 4 Carbon, Gemini 4 Argon',
    windows: { '5h': { available: true, id: 'gemini-pro-5h', remaining: 0.5 } },
  };
  const geminiFlash = {
    groupId: 'gemini-flash',
    label: 'Gemini Flash',
    description: 'Models within this group: Gemini 3.8 Flash',
    fiveHour: { available: true, id: 'gemini-flash-5h', remaining: 0.9 },
  };
  assert.equal(usageCore.quotaGroupKind(geminiPro), 'gemini');
  assert.equal(usageCore.quotaGroupLabel(geminiPro, 'en'), 'Gemini');
  assert.equal(inlineMod.qKind(geminiPro), 'gemini');
  assert.equal(usageCore.quotaGroupKind(geminiFlash), 'gemini');
  assert.equal(inlineMod.qKind(geminiFlash), 'gemini');
});

test('quotaGroupKind & qKind preserve dedicated Argon/WTU and Claude pools across id/groupId/name/label/window.id variants', () => {
  assert.equal(usageCore.quotaGroupKind(DEDICATED_ARGON_POOL), 'gemini-argon');
  assert.equal(usageCore.quotaGroupLabel(DEDICATED_ARGON_POOL, 'en'), 'Gemini (Argon)');
  assert.equal(inlineMod.qKind(DEDICATED_ARGON_POOL), 'argon');

  assert.equal(usageCore.quotaGroupKind(CLAUDE_POOL), 'claude');
  assert.equal(usageCore.quotaGroupLabel(CLAUDE_POOL, 'en'), 'Claude / GPT');
  assert.equal(inlineMod.qKind(CLAUDE_POOL), 'claude');

  // Explicit identification via groupId / label / displayName / fiveHour.id / weekly.id
  const argonByWindow = {
    id: 'group-2',
    name: 'Quota Group 3',
    windows: { weekly: { available: true, id: 'gemini-argon-wtu-weekly', remaining: 0.4 } },
  };
  const argonByLabel = {
    groupId: 'pool-a',
    label: 'Gemini (Argon)',
    fiveHour: { available: true, id: 'pool-a-5h', remaining: 0.6 },
  };
  const claudeByDisplayName = {
    id: 'pool-b',
    displayName: 'Anthropic Claude',
  };
  assert.equal(usageCore.quotaGroupKind(argonByWindow), 'gemini-argon');
  assert.equal(inlineMod.qKind(argonByWindow), 'argon');
  assert.equal(usageCore.quotaGroupKind(argonByLabel), 'gemini-argon');
  assert.equal(inlineMod.qKind(argonByLabel), 'argon');
  assert.equal(usageCore.quotaGroupKind(claudeByDisplayName), 'claude');
  assert.equal(inlineMod.qKind(claudeByDisplayName), 'claude');
});

test('quotaGroupKind & qKind fall back to description only when explicit identifiers are missing or generic', () => {
  // Generic group with unified Gemini+Argon roster in description resolves to gemini (not gemini-argon)
  const genericUnified = {
    id: 'group-0',
    name: 'Quota Group 1',
    description: 'Models within this group: Gemini 4 Carbon, Gemini 4 Argon, Gemini 3.8 Flash',
  };
  assert.equal(usageCore.quotaGroupKind(genericUnified), 'gemini');
  assert.equal(usageCore.quotaGroupLabel(genericUnified, 'en'), 'Gemini');
  assert.equal(inlineMod.qKind(genericUnified), 'gemini');

  // Generic 3P pool identified only through description resolves to claude
  const generic3p = {
    id: '3p',
    name: 'Third-party Models',
    description: 'Models within this group: Claude Sonnet 4.6, GPT-5.2',
  };
  assert.equal(usageCore.quotaGroupKind(generic3p), 'claude');
  assert.equal(inlineMod.qKind(generic3p), 'claude');

  // Generic pool with Argon-only WTU description still resolves to gemini-argon / argon
  const genericArgonOnly = {
    id: 'group-9',
    name: 'Special Pool',
    description: 'Weekly WTU allowance for Argon preview',
  };
  assert.equal(usageCore.quotaGroupKind(genericArgonOnly), 'gemini-argon');
  assert.equal(inlineMod.qKind(genericArgonOnly), 'argon');

  // Empty / non-object inputs stay safe and return other
  assert.equal(usageCore.quotaGroupKind(null), 'other');
  assert.equal(usageCore.quotaGroupKind({ id: 'custom-pool', name: 'Custom Pool' }), 'other');
  assert.equal(inlineMod.qKind(null), 'other');
  assert.equal(inlineMod.qKind({ id: 'custom-pool', name: 'Custom Pool' }), 'other');
});

test('chooseQuotaGroup & chooseQuotaGroupFallback select unified Gemini or dedicated Argon pool accurately', () => {
  // 1) Unified Gemini Models + Claude (Antigravity v2.35.2 layout)
  const unifiedGroups = [CLAUDE_POOL, UNIFIED_GEMINI_POOL];
  assert.equal(usageCore.chooseQuotaGroup(unifiedGroups, 'Gemini 4 Carbon (High)')?.id, 'gemini');
  assert.equal(usageCore.chooseQuotaGroup(unifiedGroups, 'Gemini 4 Argon (High)')?.id, 'gemini');
  assert.equal(usageCore.chooseQuotaGroup(unifiedGroups, 'Claude Opus 4.6')?.id, 'claude');
  assert.equal(inlineMod.chooseQuotaGroupFallback(unifiedGroups, 'Gemini 4 Carbon (High)')?.id, 'gemini');
  assert.equal(inlineMod.chooseQuotaGroupFallback(unifiedGroups, 'Gemini 4 Argon (High)')?.id, 'gemini');
  assert.equal(inlineMod.chooseQuotaGroupFallback(unifiedGroups, 'Claude Opus 4.6')?.id, 'claude');

  // 2) Legacy split layout: dedicated Argon + unified/standard Gemini (even if Gemini description mentions Argon) + Claude
  const splitGroups = [DEDICATED_ARGON_POOL, UNIFIED_GEMINI_POOL, CLAUDE_POOL];
  assert.equal(usageCore.chooseQuotaGroup(splitGroups, 'Gemini 4 Carbon (High)')?.id, 'gemini');
  assert.equal(usageCore.chooseQuotaGroup(splitGroups, 'Gemini 4 Argon (High)')?.id, 'gemini-argon-wtu');
  assert.equal(usageCore.chooseQuotaGroup(splitGroups, 'Claude Sonnet 4.6')?.id, 'claude');
  assert.equal(inlineMod.chooseQuotaGroupFallback(splitGroups, 'Gemini 4 Carbon (High)')?.id, 'gemini');
  assert.equal(inlineMod.chooseQuotaGroupFallback(splitGroups, 'Gemini 4 Argon (High)')?.id, 'gemini-argon-wtu');
  assert.equal(inlineMod.chooseQuotaGroupFallback(splitGroups, 'Claude Sonnet 4.6')?.id, 'claude');
});

test('inline-fallback preserves Wave P3-D delta cache markers alongside quota classification fix', () => {
  const src = fs.readFileSync(path.join(ROOT, 'vendor', 'pulse-dashboard', 'inline-fallback.js'), 'utf8');
  assert.ok(src.includes('__agPrismMetricsLast'), 'Wave P3-D __agPrismMetricsLast delta cache must remain intact');
  assert.ok(src.includes('unchanged'), 'Wave P3-D unchanged short-circuit must remain intact');
  assert.equal(/\.\s*innerHTML\s*=/.test(src), false, 'inline-fallback.js must keep 0 innerHTML writes');
  assert.equal(/:has\(/.test(src), false, 'inline-fallback.js must keep 0 :has() selectors');
});

test('usageCore.quotaRemaining & chooseQuotaGroup handle expired resetAt and Neon/Orchestrator models', () => {
  const now = Date.parse('2026-12-06T02:00:00.000Z');
  assert.equal(
    usageCore.quotaRemaining({ available: true, remaining: 0.42, expired: false, resetAt: '2026-12-06T01:55:00.000Z' }, now),
    1,
    'Expired ISO resetAt must resolve remaining quota to 1 even when stale snapshot had expired:false'
  );
  assert.equal(
    usageCore.quotaRemaining({ available: true, remaining: 0.42, expired: false, resetAt: now - 5000 }, now),
    1,
    'Expired epoch resetAt must resolve remaining quota to 1'
  );
  assert.equal(
    usageCore.quotaRemaining({ available: true, remaining: 0.64, expired: false, resetAt: '2026-12-06T05:00:00.000Z' }, now),
    0.64
  );

  const unifiedGroups = [CLAUDE_POOL, UNIFIED_GEMINI_POOL];
  assert.equal(usageCore.chooseQuotaGroup(unifiedGroups, 'Gemini 4 Neon (High)')?.id, 'gemini');
  assert.equal(usageCore.chooseQuotaGroup(unifiedGroups, 'Orchestrator (Neon)')?.id, 'gemini');
  assert.equal(usageCore.chooseQuotaGroup(unifiedGroups, 'Orchestrator (Carbon)')?.id, 'gemini');
  assert.equal(inlineMod.chooseQuotaGroupFallback(unifiedGroups, 'Orchestrator (Neon)')?.id, 'gemini');

  const splitGroups = [CLAUDE_POOL, DEDICATED_ARGON_POOL, UNIFIED_GEMINI_POOL];
  assert.equal(usageCore.chooseQuotaGroup(splitGroups, 'Orchestrator (Argon)')?.id, 'gemini-argon-wtu');
  assert.equal(usageCore.chooseQuotaGroup(splitGroups, 'Orchestrator (Neon)')?.id, 'gemini');
});

test('MetricsStore.refreshQuota passes forceRefresh:true on live/expired fetches, reflects live expiration inside TTL, and enforces 60s resetDue anti-hammering cooldown', async (t) => {
  const { MetricsStore } = await import('../vendor/pulse-dashboard/sidecars/panel/store.mjs');
  const calls = [];
  const realNow = Date.now;
  let clock = Date.parse('2026-12-06T01:00:00.000Z');
  Date.now = () => clock;
  t.after(() => { Date.now = realNow; });

  let phase = 'beforeReset';
  const store = new MetricsStore({
    async discover() { return { pid: 1 }; },
    async call(method, body) {
      if (method === 'GetUserStatus') return { userStatus: { email: 'quota-sync@example.test' } };
      if (method === 'RetrieveUserQuotaSummary') {
        calls.push(body || {});
        if (phase === 'beforeReset') {
          return {
            response: {
              groups: [{
                displayName: 'Gemini Models',
                buckets: [{
                  bucketId: 'gemini-weekly',
                  window: 'weekly',
                  remainingFraction: 0.48,
                  resetTime: '2026-12-06T01:00:30.000Z',
                }],
              }],
            },
          };
        }
        if (phase === 'staleAfterReset') {
          return {
            fetchedAt: Date.parse('2026-12-06T01:00:10.000Z'),
            response: {
              groups: [{
                displayName: 'Gemini Models',
                buckets: [{
                  bucketId: 'gemini-weekly',
                  window: 'weekly',
                  remainingFraction: 0.48,
                  resetTime: '2026-12-06T01:00:30.000Z',
                }],
              }],
            },
          };
        }
        return {
          response: {
            groups: [{
              displayName: 'Gemini Models',
              buckets: [{
                bucketId: 'gemini-weekly',
                window: 'weekly',
                remainingFraction: 1,
                resetTime: '2026-12-13T01:00:30.000Z',
              }],
            }],
          },
        };
      }
      return {};
    },
  }, { background: null, transcripts: null });
  t.after(() => store.dispose());

  // 1) Initial fetch sends { forceRefresh: true }
  await store.refreshQuota(false);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].forceRefresh, true);
  assert.equal(store.quota[0].windows.weekly.remaining, 0.48);
  assert.equal(store.quota[0].windows.weekly.expired, false);

  // 2) Inside 60s TTL & before resetAt -> 0 extra RPCs
  clock += 10_000;
  await store.refreshQuota(false);
  assert.equal(calls.length, 1);

  // 3) Advance past resetAt (within 60s TTL!) -> bypasses TTL once because quotaAt < resetAt
  phase = 'staleAfterReset';
  clock += 25_000; // 01:00:35Z > 01:00:30Z
  await store.refreshQuota(false);
  assert.equal(calls.length, 2);
  assert.equal(calls[1].forceRefresh, true);

  // 4) Even if upstream returned stale fetchedAt < resetAt, subsequent polls inside 60s cooldown must NOT hammer RPCs and must mark expired locally
  clock += 5_000;
  await store.refreshQuota(false);
  assert.equal(calls.length, 2, 'resetDue cooldown must prevent repeated RetrieveUserQuotaSummary hammering inside 60s');
  assert.equal(store.quota[0].windows.weekly.expired, true, 'Live TTL check must mark elapsed resetAt as expired');

  // 5) Once 60s cooldown passes, fresh resetDue succeeds cleanly
  phase = 'afterReset';
  clock += 60_000;
  await store.refreshQuota(false);
  assert.equal(calls.length, 3);
  assert.equal(calls[2].forceRefresh, true);
  assert.equal(store.quota[0].windows.weekly.remaining, 1);
  assert.equal(store.quota[0].windows.weekly.expired, false);

  // 6) Inside 60s TTL when quotaAt >= resetAt -> live expiry flips expired:true without hammering
  store.quota[0].windows.weekly.resetAt = new Date(clock + 5000).toISOString();
  store.quota[0].windows.weekly.remaining = 0.52;
  store.quotaAt = clock + 6000;
  clock += 6000;
  await store.refreshQuota(false);
  assert.equal(calls.length, 3, 'Already-post-reset TTL still prevents hammering');
  assert.equal(store.quota[0].windows.weekly.expired, true, 'Live TTL check must mark elapsed resetAt as expired');
});

test('MetricsStore.refreshQuota backs off on GetUserStatus failures without hammering, while allowing force=true recovery', async (t) => {
  const { MetricsStore } = await import('../vendor/pulse-dashboard/sidecars/panel/store.mjs');
  const realNow = Date.now;
  let clock = Date.parse('2026-12-06T02:00:00.000Z');
  Date.now = () => clock;
  t.after(() => { Date.now = realNow; });

  let statusCalls = 0;
  let shouldFail = true;
  const store = new MetricsStore({
    async discover() { return { pid: 1 }; },
    async call(method) {
      if (method === 'GetUserStatus') {
        statusCalls += 1;
        if (shouldFail) throw new Error('upstream_unavailable');
        return { userStatus: { email: 'backoff@example.test' } };
      }
      if (method === 'RetrieveUserQuotaSummary') {
        return { response: { groups: [] } };
      }
      return {};
    },
  }, { background: null, transcripts: null });
  t.after(() => store.dispose());

  await assert.rejects(() => store.refreshQuota(false), /upstream_unavailable/);
  assert.equal(statusCalls, 1);

  // Inside 5s initial backoff: non-forced calls must not hit GetUserStatus
  clock += 2_000;
  await assert.rejects(() => store.refreshQuota(false), /upstream_unavailable/);
  assert.equal(statusCalls, 1, 'Non-forced refresh inside failure cooldown must not hammer GetUserStatus');

  // After 5s backoff expires: non-forced call retries and recovers cleanly
  shouldFail = false;
  clock += 3_500;
  await store.refreshQuota(false);
  assert.equal(statusCalls, 2, 'After cooldown elapses, GetUserStatus must retry and recover');
});
