# ADR-009: Ch25 (composerDrafts) 与 Ch26 (hostPerf) 正式纳管预算门禁

- **状态 / Status**: Accepted（经人类维护者于 `2026-12-06` 明确批准）
- **守护铁律**: [`.github/ARCHITECTURE.md`](../../.github/ARCHITECTURE.md) 铁律 ③ ④ · **门禁**: [`bundle-budget.test.mjs`](../../test/gates/bundle-budget.test.mjs) / [`repo-hygiene.test.mjs`](../../test/gates/repo-hygiene.test.mjs)

## 背景 / Context
`Ch25 composerDrafts`（输入框纯文本草稿跨重启保存）与 `Ch26 hostPerf`（宿主安全加速引擎）已在 [`registry.cjs`](../../src/channels/registry.cjs) 注册为独立按需通道，此前 `bundle-budget.test.mjs` 的 `allEnabledCfg` 与 `offloadedDisabledCfg` 尚未显式锁定其开态与关态契约。

## 决策 / Decision
1. 人类维护者批准将 `composerDrafts`（`Ch25`，`budgetBytes = 32,768 B`）与 `hostPerf`（`Ch26`，`budgetBytes = 32,768 B`）正式纳管至 [`bundle-budget.test.mjs`](../../test/gates/bundle-budget.test.mjs)：
   - `allEnabledCfg` 显式开启 `composerDrafts: 'on'` 与 `hostPerf: 'on'`，逐通道校验开态非空且不超过各自 `budgetBytes`；
   - `offloadedDisabledCfg` 显式关闭 `composerDrafts: 'off'` 与 `hostPerf: 'off'`，并纳入关态数组强断言 `shouldEnable === false`、`build === ''`、`row.enabled === false`、`row.bytes === 0`。
2. 本次仅补齐新增通道门禁覆盖，**严禁放宽任何既有字节/行数阈值，严禁删除任何既有断言**。

## 为什么绝不能改回去 / Why Never Revert
若未在门禁全开/全关夹具中显式覆盖新增按需通道，配置开关失效或关闭态残留注入将逃逸 CI 门禁并重新制造包体与常驻内存回归。
