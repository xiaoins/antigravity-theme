# AI Contribution Policy / AI 贡献与协作政策

> **Core Principle / 核心原则**
> Obsidian Prism welcomes pragmatic use of AI tools to accelerate development and triage, while keeping ownership, comprehension, and accountability strictly human. Inspired by Ghostty and LLVM policies, this document applies to all community PRs, Issues, and Discussions.
> *Obsidian Prism 欢迎合理使用 AI 工具辅助研发与排障提效，但**代码所有权、可读性理解与责任边界永远归属于提交者本人**。本政策参考 Ghostty 与 LLVM 社区实践制定，适用于所有社区 Pull Request、Issue 与技术讨论。*

---

## 1. Tool-Agnostic & Mandatory Disclosure / 不反对工具提效，但必须如实披露

- **Pragmatic AI use is welcome; secrecy is not**: You may use Claude, Codex, Gemini, Copilot, or local models to search code, draft patches, add localization strings, or write unit tests.
  - *允许辅助，拒绝隐瞒*：可使用各类 AI 工具辅助检索代码、起草补丁、补充多语种翻译或编写单元测试。
- **Mandatory PR disclosure**: Every external Pull Request **MUST check the disclosure box and honestly state** which AI tools were used and their scope in the [PR template](./pull_request_template.md) (e.g. `None`, `tests/locales only`, or `AI-drafted, manually reviewed and rewritten`).
  - *PR 必须披露范围*：所有外部 PR 必须在 [PR 模板](./pull_request_template.md) 中**明确勾选并如实说明**所用 AI 工具及辅助范围。
- **Bug reports & triage**: If AI assisted in summarizing logs or analyzing an Issue, disclose it in the form and personally verify every version number and error excerpt.
  - *Bug 反馈与分析*：若借助 AI 总结日志或分析，请同样如实说明并亲自核对每一条版本号与报错摘要。

---

## 2. Human Accountability & Comprehension / 人类提交者负全责与脱离 AI 解释能力

Regardless of whether a patch involved AI assistance, **the human submitter bears 100% responsibility for every changed line**:

1. **Personal line-by-line review**: You must read, understand, and verify every line of JS, CSS, and config change yourself — never "prompt-and-push".
   - *本人已通读并理解*：亲自通读、理解并审核每一行代码、CSS 规则与配置变更，绝不能“生成即推送”。
2. **Explain without AI**: During review, you **MUST be able to explain in your own words — without relying on AI to generate replies** — the motivation, control flow, edge cases, performance impact, and alignment with [`.github/ARCHITECTURE.md`](./ARCHITECTURE.md).
   - *脱离 AI 独立解释*：评审过程中必须能脱离 AI 用自己的话清晰解释修改动机、控制流、边界条件、性能影响及架构合规性。
3. **Local verification before submission**: Run and verify `npm run test:gates`, `npm run version:check`, and `npm test` locally before opening a PR, complying with the 300Hz UX redlines and 9-locale rules in [`AGENTS.md`](../AGENTS.md).
   - *本地实测先于提交*：提交前必须在本地跑绿 `npm run test:gates`、`npm run version:check` 与 `npm test`，遵守 [`AGENTS.md`](../AGENTS.md) 中的 300Hz 红线与 9 语种规范。

---

## 3. What Will Be Closed Without Merge / 明确拒绝的提交行为

To protect maintainer review bandwidth and long-term repository health, the following submissions will be politely closed or paused without review:

1. **AI-generated debate or low-signal spam**: Copy-pasting lengthy AI-generated arguments, boilerplate filler, or fabricated claims into Issue/PR threads.
   - *AI 对线与低信噪比灌水*：在评论区直接粘贴 AI 生成的长篇辩论、模板化客套话或虚构事实。
2. **Unaligned high-coupling code dumps**: Submitting large AI-generated patches touching `> 3` files or adding `Ch18+` channels without prior Issue/RFC alignment against [`docs/ROADMAP.md`](../docs/ROADMAP.md).
   - *未对齐方向直接倾倒高耦合代码*：未经 [`docs/ROADMAP.md`](../docs/ROADMAP.md) 对齐与领号，直接甩出大段高耦合代码。
3. **Gate tampering or source obfuscation**: Relaxing `test/gates/*` thresholds, deleting safety/architecture assertions, adding allowlist exemptions, or stripping whitespace/obfuscating code to bypass bundle budgets.
   - *绕过门禁或压扁源码*：擅自放宽门禁阈值、删除断言、往白名单塞豁免项或靠删空格/混淆凑预算。
4. **Hallucinated APIs & unverified diffs**: Patches referencing non-existent APIs, never tested locally, or polluted with unrelated formatting churn, secrets, or local machine paths.
   - *幻觉引用与未验证改动*：包含不存在的 API、未在本地实跑验证、或混入无关格式重写与私密路径/密钥。

---

## 4. Maintainer Tooling & Integration Authority / 核心维护者的审计与集成权

- **Independent maintainer tooling**: Core maintainers reserve the right to use automation and AI-assisted tooling for architectural evolution, multi-perspective code audits, regression verification, release engineering, and dual-repo governance.
  - *独立工具使用权*：核心维护者在架构演进、代码审计、回归验证、发版运维与双仓治理中保留独立使用自动化与 AI 工具的权利。
- **Safe cherry-pick & hardening**: To uphold [code signing compliance](../docs/CODE_SIGNING_POLICY.md) and zero gate regressions, maintainers may cherry-pick, harden edge cases, and re-verify community PRs before landing on `main`, while preserving original **`Co-authored-by:`** trailers and crediting contributors in [`docs/CONTRIBUTORS.md`](../docs/CONTRIBUTORS.md).
  - *安全拆拣与加固*：为确保[代码签名合规](../docs/CODE_SIGNING_POLICY.md)与门禁零回归，维护者有权执行安全拆拣、边界加固与全量测试复验后合入主分支，同时严格保留原作者 **`Co-authored-by:`** 署名并在 [`docs/CONTRIBUTORS.md`](../docs/CONTRIBUTORS.md) 致谢。
