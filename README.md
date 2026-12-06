<div align="center">

<img src="assets/logo.svg" width="96" height="96" alt="Antigravity Theme Logo" />

# Antigravity Theme · Obsidian Prism

**为 Google Antigravity 打造的光学 UI 主题套件**

暗黑 / 明亮双主题 · 弹簧动效编排 · 512K 上下文胶囊 · 推理强度滑杆 · 娘化形象自定义

<p>
  <img src="https://img.shields.io/badge/Version-1.0.9--beta.5-0f172a?style=flat-square" alt="Version 1.0.9-beta.5" />
  <img src="https://img.shields.io/badge/License-GPL--3.0-2563eb?style=flat-square" alt="License: GPL-3.0" />
  <img src="https://img.shields.io/badge/Platform-Windows%20%7C%20macOS%20%7C%20Linux-1e293b?style=flat-square" alt="Platform" />
  <img src="https://img.shields.io/badge/Antigravity-Plugin-3186ff?style=flat-square" alt="Antigravity Plugin" />
</p>

<p>
  <a href="https://github.com/xiaoins"><img src="https://img.shields.io/badge/Maintainer-xiaoins-181717?style=flat-square&logo=github&logoColor=white" alt="Maintainer: xiaoins" /></a>
  <img src="https://img.shields.io/badge/Co--developer-Claude%20(Anthropic)-D97757?style=flat-square" alt="Co-developer: Claude (Anthropic)" />
</p>

**由 [xiaoins](https://github.com/xiaoins) 与 Claude (Anthropic) 联合开发维护**

[安装](#安装) · [效果预览](#效果预览) · [功能特性](#功能特性) · [署名与许可](#署名与许可)

</div>

---

## 效果预览

| 暗黑主题 | 明亮主题 |
| :---: | :---: |
| [<img src="assets/screenshots/dark.webp" alt="暗黑主题预览" />](assets/screenshots/dark.webp) | [<img src="assets/screenshots/light.webp" alt="明亮主题预览" />](assets/screenshots/light.webp) |

> 点击图片可查看原图。截图中的工作区与对话均为示例数据。

<details>
<summary>更多截图</summary>

<img src="assets/screenshots/hero-dark.webp" width="100%" alt="Obsidian Prism v1.0.9-beta.5 showcase" />

</details>

---

## 版本与技术信息

**Obsidian Prism (`v1.0.9-beta.5`)** · 插件目录：`obsidian-prism@1.0.9-beta.5`

```bibtex
@software{obsidian_prism,
  title   = {Obsidian Prism},
  author  = {RMvdesi and xiaoins and Claude},
  version = {1.0.9-beta.5},
  license = {GPL-3.0-only},
  url     = {https://github.com/xiaoins/antigravity-theme}
}
```

---

## 功能特性

- **双主题体系**：`Obsidian Dark`、`Warm Charcoal` 暗色主题，`Daylight Crystal`、`Warm Alabaster` 明亮主题，支持跟随系统自动切换。
- **娘化形象自定义层**：通过 `custom.css` 在右下角注入角色立绘，不影响宿主布局（可自行替换或关闭）。
- **光学 UI**：烟熏黑曜石质感面板、磨砂玻璃、结晶棱镜高光、涟漪与光晕动效。
- **弹簧动效编排**：统一 4 级弹簧编舞，高频交互零布局抖动（零降级性能模式）。
- **512K 上下文胶囊**：输入框旁实时显示上下文占用，展开可查看 5 小时 / 每周配额预测与缓存命中率。
- **推理强度滑杆**：模型菜单内置星空滑杆，Orchestrator 模式下切换为折射水晶样式。
- **思考链翻译与一键诊断**：实时翻译思考过程（沉浸式 / 双语堆叠），内置 1-Click Diagnose 一键诊断。
- **模型选择器**：默认 2D 平面周期表（低开销、零常驻 WebGL），可切换 3D 键盘模式。
- **多语言界面**：内置 `zh-CN`、`zh-TW`、`en`、`ja`、`ko`、`es`、`fr`、`de`、`tr` 共 9 种界面语言。
- **壁纸 / 聊天工作区（Beta）**：静态图片与 MP4/WebM 视频壁纸、独立聊天工作区、侧栏浏览器与内联 Diff 预览。
- **像素伙伴与 Omni 工作台**：昼夜两套栖息地像素道具、GPU 环境光、右键 `/btw` 与斜杠快捷操作。

---

## 安装

### 环境要求

- [Google Antigravity](https://antigravity.google/)
- [Node.js](https://nodejs.org/) `>= 22.0.0`

### 步骤

```bash
# 1. 克隆本仓库
git clone https://github.com/xiaoins/antigravity-theme.git
cd antigravity-theme

# 2. 一键安装 / 同步到 Antigravity 插件目录
node tools/install-plugin.cjs --install

# 3. 完全退出并重新启动 Antigravity
```

安装后可用 `node tools/install-plugin.cjs --status` 查看插件同步状态。

> **Do NOT use `npm run inject`** 作为安装方式——注入脚本只负责调试时的单次注入，正式安装请始终使用上面的安装器命令。

安装器会执行以下操作：

1. 将插件完整同步到 `~/.gemini/config/plugins/obsidian-prism`（Windows 为 `%USERPROFILE%\.gemini\config\plugins\obsidian-prism`）；
2. 写入 `repo-meta.json`，把插件目录与本仓库关联，设置面板中可直接「检查 / 同步 Git 更新」；
3. 启动后台守护进程并接管当前 CDP 窗口。

> 若插件未自动启用，请在 Antigravity 的「插件」页面中启用 **Obsidian Prism**。

### 配置

- 运行时配置位于插件目录下的 `config.json`（首次运行自动生成）。
- 可参考 [`config.example.json`](./config.example.json) 了解全部可配置项。
- 自定义样式写在 `custom.css` 中，`config.json` 里 `customCss: "on"` 时生效。

---

## 目录结构

```text
antigravity-theme/
├─ plugin.json              # Antigravity 插件清单
├─ package.json             # 版本、脚本与仓库信息
├─ inject.js                # 注入入口
├─ style.css / custom.css   # 主题样式与自定义层
├─ assets/                  # Logo 与效果截图
├─ src/                     # 核心运行时（通道、编译、平台适配）
├─ sidecars/                # 后台守护进程与遥测/更新服务
├─ vendor/                  # 上游第三方组件（见 THIRD_PARTY_NOTICES.md）
├─ tools/                   # 安装与构建脚本
├─ test/                    # 自动化测试
├─ scripts/                 # 版本检查、构建与测试运行脚本
└─ docs/                    # 上游设计文档（ADR、路线图、兼容矩阵）
```

常用脚本：

```bash
npm test                    # 运行测试
npm run inject              # 手动注入
npm run daemon -- --no-watch# 启动后台守护进程
npm run install:plugin      # 同步安装到 Antigravity
```

---

## 维护说明

- 本仓库是 **RMvdesi / Obsidian Prism** 的定制维护版，日常维护由 [xiaoins](https://github.com/xiaoins) 负责。
- 版本更新记录见 [`CHANGELOG.md`](./CHANGELOG.md)。
- 同步上游时请保留 `LICENSE`、`THIRD_PARTY_NOTICES.md` 与本文档中的原始署名。
- 基于 GPL-3.0，任何修改后的分发版本必须继续开源并保留完整署名。

---

## 署名与许可

### 联合开发

| 角色 | 贡献者 |
| --- | --- |
| 项目维护 / 定制 | [xiaoins](https://github.com/xiaoins) |
| 联合开发（AI） | Claude（Anthropic） |

### 上游项目

- **原始项目**：[RMvdesi / Obsidian Prism](https://github.com/RMvdesi/obsidian-prism) · `Copyright (C) 2026 RMvdesi`
- **上游开源组件**（完整清单与 MIT 许可证原文见 [`THIRD_PARTY_NOTICES.md`](./THIRD_PARTY_NOTICES.md)）：
  - [0DNANCY/agy-claude-style](https://github.com/0DNANCY/agy-claude-style)
  - [ATtacK030130/antigrative-dashboard](https://github.com/ATtacK030130/antigrative-dashboard)
  - [LLYSH-HANNARI/antigravity-Codex-Claude-effort-slider](https://github.com/LLYSH-HANNARI/antigravity-Codex-Claude-effort-slider)
  - [yiheng8023/antigravity-chinese](https://github.com/yiheng8023/antigravity-chinese)
  - [Nwflower/dsh-claude-style](https://github.com/Nwflower/dsh-claude-style)
  - [Microqian2th/dsh-codex-effort-slider](https://github.com/Microqian2th/dsh-codex-effort-slider)
  - [mobius/dsh-performance-slider](https://github.com/mobius/dsh-performance-slider)
  - [claudenoshujin/claude-web](https://github.com/claudenoshujin/claude-web)
  - [wp3171216237/dsh-TUI](https://github.com/wp3171216237/dsh-TUI)

### 许可证

本项目以 **GNU General Public License v3.0 (`GPL-3.0-only`)** 发布，详见 [`LICENSE`](./LICENSE)。

### 免责声明

本项目为独立开源项目，与 Google LLC 无隶属或背书关系。「Antigravity」与「Google」为 Google LLC 的商标或产品名称，仅作兼容性描述之用。

> Obsidian Prism is an independent open-source project and is not affiliated with or endorsed by Google LLC.