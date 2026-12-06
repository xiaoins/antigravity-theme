<div align="center">

<img src="../assets/logo.svg" width="96" height="96" alt="Obsidian Prism Logo" />

# Obsidian Prism · 黑曜棱镜

**为 Google Antigravity 打造的原生光学界面套件**

[English](../README.md) | **简体中文 (当前)**

四套深浅配色 · 默认 2D 扁平周期表（可选 3D 键盘模式）· 会呼吸的 512K 上下文试管 · 推理等级滑块 · 像素伙伴 · 自定义动静态壁纸（Beta）· Chat 对话模式（Beta）

[**路线图与通道预约 (Roadmap)**](./ROADMAP.md) · [**宿主兼容矩阵 (Host Matrix)**](./host-compat/matrix.md) · [**更新日志 (CHANGELOG)**](../CHANGELOG.md) · [**下载安装包 (Releases)**](https://github.com/RMvdesi/obsidian-prism/releases) · [**社区讨论 (Discussions)**](https://github.com/RMvdesi/obsidian-prism/discussions) · [**问题反馈 (Issues)**](https://github.com/RMvdesi/obsidian-prism/issues)

<p>
  <a href="https://github.com/RMvdesi/obsidian-prism/releases"><img src="https://img.shields.io/github/v/release/RMvdesi/obsidian-prism?style=flat-square&color=3186ff&label=Release" alt="Latest Release" /></a>
  <img src="https://img.shields.io/badge/Version-1.0.9--beta.5-0f172a?style=flat-square" alt="Version 1.0.9-beta.5" />
  <img src="https://img.shields.io/badge/Platform-Windows%20%7C%20macOS%20Universal%20%7C%20Linux-1e293b?style=flat-square" alt="Platform" />
  <a href="https://github.com/RMvdesi/obsidian-prism/actions"><img src="https://img.shields.io/github/actions/workflow/status/RMvdesi/obsidian-prism/ci.yml?branch=main&style=flat-square&label=CI" alt="CI Status" /></a>
  <a href="../LICENSE"><img src="https://img.shields.io/badge/License-GPL--3.0-2563eb?style=flat-square" alt="License: GPL-3.0" /></a>
  <a href="../NOTICE"><img src="https://img.shields.io/badge/Attribution-Required%20(NOTICE)-8b5cf6?style=flat-square" alt="Attribution Required" /></a>
</p>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../assets/screenshots/hero-dark.webp" />
  <source media="(prefers-color-scheme: light)" srcset="../assets/screenshots/hero-light.webp" />
  <img src="../assets/screenshots/hero-dark.webp" width="100%" alt="Obsidian Prism v1.0.9-beta.5 界面演示" />
</picture>

<sub>以上画面由离线渲染舞台直接运行本仓库前端源码逐帧录制，示例工作区与对话内容均为虚构。</sub>

</div>

> **非官方社区项目与商标免责声明 (Non-Affiliation Disclaimer)**
>
> **Obsidian Prism is an independent open-source project and is not affiliated with or endorsed by Google LLC.**
> 本项目为独立的开源社区工程，与 Google LLC 无任何隶属、赞助或官方背书关系；文中提及的 “Antigravity” 与 “Google” 仅作兼容性说明用途。

---

## 亮点

- **四套配色，一键换装**：深空黑曜、暖炭玄岩两套深色，白昼冷晶、暖白画册两套浅色，可跟随系统亮暗自动切换，统一 Smoked Obsidian 烟熏切面质感。
- **默认 2D 扁平元素周期表（-80%+ 体积载荷，0 WebGL 常驻）+ 可选 3D 键盘模式**：`Ch8` 默认启用纯 DOM **2D Flat Periodic Model Picker**（相比 3D 版体积降低 **80%+**，`~160 KB vs ~831 KB`，**0 个常驻 WebGL2 上下文**、0 AudioContext、0 持续 `rAF` 轮询）；喜欢立体按键光效的用户仍可在设置中一键切回 **3D 键盘模式**（`periodicModelPicker: "keyboard3d"`）。
- **看得见的上下文与双窗口配额**：输入框旁的小试管实时显示 512K 上下文用量，点开即可查看用量切片、5 小时 + 周度（Weekly）双窗口配额剩余预测、Cache 命中率与主/子代理拆分。
- **推理等级，一拨就换**：模型菜单里内置星空滑块；选中 Orchestrator 时滑块变为会折射光线的切工水晶，周期表键帽实时同步当前实际调用的子模型。
- **读得懂的思考过程与标题**：模型思考内容支持实时转译（沉浸 / 双语对照）与**一键诊断**，支持 OS 系统代理自动检测与手动 HTTP/SOCKS5 代理、可选工具摘要与会话标题自动翻译。
- **Wave P3 300Hz 零降质性能优化**：坚持 A 类真减负、零砍画质——完整保留默认档毛玻璃质感与丝滑 GPU 动画，同时运行时零通用 `:is()` 规则（`230 → 0`）、消除交互回流抖动（鼠标扫过 `92.7 → 300.0 fps`）、空闲自动 `0fps` 休眠，并提供首页底部光晕独立开关 `homeGlow`。
- **侧栏项目三级分区（`Ch17 projectPartitions`，默认关闭 0 B）**：按需加载模块，开启后支持自定义项目分区增删改、原生菜单分配及跨重启的 `project-partitions.json` 原子持久化。
- **自定义动静态背景壁纸（Beta）**：位于设置「Beta 内容」分类，默认关闭零占用，纯本机只读加载图片与 MP4/WebM 动态视频，支持透明度/模糊/遮罩及**对话页蒙版透明度滑块 `convOverlay`（`0%..100%`）**。
- **9 语种一等公民**：完整覆盖 `en` / `zh-CN` / `zh-TW` / `ja` / `ko` / `es` / `fr` / `de` / `tr`（非 CJK 语种 0 汉字）。
- **像素伙伴、Chat 模式（Beta）与 Omni 工作台**：11 款昼夜像素摆件与三层纯 GPU 氛围光感、独立 Chat 对话空间（`sidebarStudio`）、侧栏内置浏览器 + `127.0.0.1` 流式检视台 + 行内 Diff 预览、右键 `/btw` 与原生斜杠指令。

---

## 界面预览

### 1. 四套配色

<p align="center">
  <img src="../assets/screenshots/palettes.webp" width="100%" alt="四套深浅配色方案" />
</p>

| 主题预设 | 配置键值 | 侧栏底色 | 主画布 | 说明 |
| :--- | :--- | :--- | :--- | :--- |
| **深空黑曜** | `palette: "obsidian"` | `#09090B` | `#0E0E11` | 冷调深灰底色，高对比度代码阅读配色 |
| **暖炭玄岩** | `palette: "warm"` | `#10100F` | `#141413` | 暖炭褐底色，低蓝光夜间配色 |
| **白昼冷晶** | `lightPreset: "crystal"` | `#E8EEF6` | `#F4F7FB` | 冷调浅灰蓝侧栏与高明度工作区 |
| **暖白画册** | `lightPreset: "alabaster"` | `#EBE6DC` | `#F6F4EE` | 暖白纸色背景，柔和对比度浅色配色 |

### 2. 光学细节：上下文试管 · 推理滑块 · 切工水晶

点击底部试管可展开用量浮窗，查看上下文切片、5 小时与周度配额余量；模型菜单里的推理等级滑块随档位点亮星辰，Orchestrator 则显示为切工水晶条。

<p align="center">
  <img src="../assets/screenshots/optics.webp" width="100%" alt="512K 上下文试管、推理等级滑块与 Orchestrator 切工水晶" />
</p>

### 3. 像素伙伴

输入框上方的像素伙伴可以拖拽、叠成 5 层高塔；满足特定条件时小紫猫会披上彩虹极光，身旁还有 11 款昼夜像素摆件（无操作时自动休眠，可在设置中关闭）。

<p align="center">
  <img src="../assets/screenshots/companions.webp" width="100%" alt="像素伙伴叠叠乐与彩虹彩蛋" />
</p>

### 4. Chat 对话模式（Beta）

默认关闭，可在 **设置 → 外观 → Beta 内容** 中开启。开启后侧栏顶部可在 Code 与 Chat 之间切换，用文件夹整理日常对话，权限按项目隔离，不改动全局工程设置。

<p align="center">
  <img src="../assets/screenshots/chat-mode.webp" width="100%" alt="Chat 对话模式（Beta）" />
</p>

### 5. 更多能力

- **外观设置中心（设置 → 外观）**：双栏布局，支持 **9 种界面语言**（`en` / `zh-CN` / `zh-TW` / `ja` / `ko` / `es` / `fr` / `de` / `tr`）、主题配色与字体调节、场景预设、更新通道切换（正式版 / Beta）、脱敏配置备份恢复与一键更新。
- **2D 扁平周期表模型选择器（默认）& 3D 键盘模式（`Ch8`）**：默认启用纯 DOM 2D 扁平模式（载荷 `-80%+`，`~160 KB vs ~831 KB`，0 WebGL 常驻），同时保留基于原作者独立设计稿仓库 [`RMvdesi/prism-periodic-console`](https://github.com/RMvdesi/prism-periodic-console) 集成并以 `GPL-3.0` 开源的 **3D 键盘模式**随时切回体验。
- **侧栏项目三级分区（`Ch17 projectPartitions`，默认关闭 0 B）**：按需加载模块（关闭态零编译、零注入、零常驻内存），开启后支持自定义项目分区创建/重命名/删除、原生项目菜单移动归类及跨端口重启的 `project-partitions.json` 原子持久化。
- **思考转译与标题翻译（`Ch5`）**：按需加载模块，关闭态默认零注入；内置免配置机器翻译与本地/兼容模型流式转译，支持 OS 系统代理自动检测与手动 HTTP/SOCKS5 代理、可选工具摘要与会话标题自动翻译、卡片顶部「一键诊断」及源码路径/行号跳转。
- **自定义静态 / 动态视频壁纸（Beta · `Ch7`）**：实验性按需加载模块，默认关闭零占用；纯本机只读加载图片（JPG/PNG/WebP/GIF/AVIF）与动态视频（MP4/WebM），支持透明度/模糊/护眼遮罩及**对话页蒙版透明度滑块 `convOverlay`（`0%..100%`）** 调节、Browser Hole 自动避让及失焦/隐藏自动 `0fps` 暂停。
- **Omni 检视台与行内 Diff 预览（`Ch2` / `Ch6`）**：裸链接、本地路径一键在侧栏打开，文件变更支持行内 Diff 预览；超大视频、音频、PDF、表格、字体流式预览，右键菜单复制路径、定位文件、插入引用。
- **Smoked Obsidian 切面与工作台增强（`Ch15` / `Ch16`）**：统一烟熏黑曜消息气泡、变更条、Artifact 卡片与石墨键帽；代码块顶栏吸顶、长代码块手动折叠、左侧会话导轨独立大纲入口与悬停大纲、`Alt+↑` / `Alt+↓` 上下轮跳转，以及右键 `/btw` 侧边提问与 `/compact`、`/plan`、`/learn`、`/grill-me` 原生斜杠快捷指令。

<details>
<summary><strong>技术细节：性能、安全边界、遥测与配置（点击展开）</strong></summary>

**Obsidian Prism (`v1.0.9-beta.5`)** 在不改动宿主业务逻辑、不触碰外部插件锁文件的前提下，通过模块化按需加载插件架构为 Antigravity 桌面端提供 Smoked Obsidian 视觉界面、工作台交互与行内 Diff 增强、侧边栏内置浏览器与多格式流式检视台、模型配额遥测、思考过程转译及实验性动静态壁纸（Beta）：

- **四套深浅配色与细节微调**：内置深色（`obsidian` 深空黑曜、`warm` 暖炭玄岩）与浅色（`crystal` 白昼冷晶、`alabaster` 暖白画册）共四套主题，支持跟随系统/宿主亮暗切换；统一 Smoked Obsidian 烟熏黑曜切面；提供 5 档工业强调色（跟随模型 / 钴蓝 `cobalt` / 鸢尾紫 `iris` / 琥珀金 `amber` / 纯银钛单色 `mono`）、3 档全局圆角、4 档代码等宽字体与连字开关、环境光浓度调节。
- **Wave P3 300Hz 零降质性能优化、五级水墨流式淡入与 `0fps` 语义余晖**：坚持零砍画质——保留核心浮层毛玻璃质感与丝滑 GPU 合成动画，通过作用域 `WeakMap` 可见性缓存与 `ResizeObserver` 消除交互回流（鼠标连续扫过 `92.7 → 300.0 fps`），加载期展开顶层 `:is()`（Blink `universal-via-:is` `230 → 0`、总通用规则 `-85.93%`），将 `overview-panel` 毛玻璃解耦至独立静态 `::before` 层，采用线性光 `lmix()` + 3 通道 TPDF 抖动消除暗部色带；流式吐字基于 `CSS.highlights` 五级水墨淡入（零 DOM 包裹、零回流），推理稳态背景极光限频 `~30fps` 并在空闲 `1.2s` 后进入 `0fps` 休眠。
- **工作台与扩展面板集成**：通过宿主原生 `preload` 协议向 `plugin://*` 扩展面板同步 24 项主题色彩变量消除浅色闪白；Markdown 与 Artifacts 代码块顶栏支持 Sticky 吸顶，已完成且 `>= 48` 行的长代码块支持手动折叠/展开；左侧原生会话导轨支持章节刻度、悬停提问大纲与关键词过滤、`Alt+↑` / `Alt+↓` 上下轮跳转；统一底部终端与后台任务 Console Well 样式。
- **Omni 宿主原生内置浏览器联动、右键菜单与流式检视台**：支持开关控制（`omniModule`）与链接打开位置（`linkTarget`），100% 礼让官方原生链接、页内搜索与 `<= 200MB` 预览；通过 `CSS.highlights` 零 DOM 篡改激活裸 URL 与本地路径，宿主报超限或无预览时原位升级为基于 `127.0.0.1` HTTP `206 Range` 的流式检视台（大视频逐帧、音频波形、SVG 缩放导出 PNG、HTML 沙盒、PDF、CSV/TSV/JSONL 与字体瀑布流）。
- **纵深安全边界与本地隔离**：CDP 特权绑定强制校验顶层主 Frame 上下文；本地流式网关与守护服务实施 Fail-Closed `Host` 与跨站校验、UNC/NT 设备路径拦截、`realpath` 敏感凭据防护与更新包 SHA-256 内存校验；行内 Diff 强制校验 Git 仓边界；本地 HTML 预览采用单目录 `HMAC-SHA256` 只读子令牌与受限 `sandbox` 隔离；思考转译防跨源 `apiKey` 复用并阻断内网/云元数据 SSRF。
- **双窗口配额遥测与 512K 上下文指示**：对齐上游 [`ATtacK030130/antigrative-dashboard`](https://github.com/ATtacK030130/antigrative-dashboard) `v0.9.1`，支持 **5 小时 + 周度双窗口配额监控与线性耗尽预测**、**主会话与 Swarm/子代理 Token 消耗拆分**、**Cache 命中率**及多实例识别，并在外部插件启用时自动礼貌避让。
- **双模思考转译工作台**：独立按需加载模块（关闭态 `0 B`），支持免配置机器翻译与 OpenAI 兼容流式转译、异步 OS 代理检测与免密本地端点（Ollama/LM Studio/vLLM），`file://` 白名单还原源码跳转，`0600` 权限保存配置。
- **按需模块化微内核、零-`eval` LZSS 与毫秒级热刷新**：前端拆解为 `ui-runtime.js` 微内核与按需控制器模块，结合零-`eval` UTF-16 LZSS 压缩与统一磁盘缓存（`.bundle-cache.json`）加快冷启动，配置变更通过单飞增量广播在 `< 10 ms` 内生效，并支持 API 密钥脱敏的 JSON 导出/导入。

</details>

---

## 快速安装指南 (Quick Start)

Obsidian Prism 提供 **「免环境图形安装包」** 与 **「Node CLI / 源码部署」** 两种安装方式，原生兼容 **`Antigravity v2.33.0+`**（自动维护启动入口 `--remote-debugging-port=0` 并在客户端在线更新后支持一键带参重开恢复），随时可无痕卸载还原：

> [!IMPORTANT]
> **请自行运行安装器或终端命令，切勿让 Antigravity 宿主内的 AI 代理替你安装或重启它自己！**
> 让正在对话中的宿主 AI 代理自行执行安装脚本或结束/重启 Antigravity 宿主进程，容易导致当前会话中断、丢失 `--remote-debugging-port=0` 或误把单次 `npm run inject` 当作完整安装。请由你本人直接运行 GUI 安装器或在外部终端粘贴执行 CLI 命令。

### 方式一：图形化 / 便携安装包（推荐普通用户）
点击下方直链下载对应系统安装包（或前往 [**GitHub Releases**](https://github.com/RMvdesi/obsidian-prism/releases) 查看历史版本与 Beta 预发布版）：
1. **Windows (`x64`)**：下载 [**`obsidian-prism-installer.exe`**](https://github.com/RMvdesi/obsidian-prism/releases/latest/download/obsidian-prism-installer.exe) 并双击运行，点击安装即可一键部署完整本地插件至 `~/.gemini/config/plugins/obsidian-prism`，自动复用 Antigravity 内置运行时无窗拉起后台守护服务并注册开机自启；再次运行同一程序可一键干净卸载还原。
   - *卡巴斯基等严格杀软误报提示*：未签名开源 `.exe` 可能触发启发式误报——建议直接改用下方 **方式二（免 `.exe` 纯 Node CLI 安装）**！
2. **macOS (`Apple Silicon & Intel Universal`)**：下载 [**`Obsidian-Prism-macOS-universal.dmg`**](https://github.com/RMvdesi/obsidian-prism/releases/latest/download/Obsidian-Prism-macOS-universal.dmg)，挂载镜像并将 `Obsidian Prism.app` 拖入 `/Applications`，随后**双击运行一次 `Obsidian Prism.app`** 即可完成本地插件部署与 `LaunchAgent` 自启配置（同一应用亦提供一键卸载还原）。
3. **Linux (`Portable Archive`)**：下载 [**`obsidian-prism-linux-portable.tar.gz`**](https://github.com/RMvdesi/obsidian-prism/releases/latest/download/obsidian-prism-linux-portable.tar.gz)，解压后在目录内执行 `./install.sh` 即可无损部署本地插件并拉起后台守护（需系统已安装 Node.js >= 22，随包附带 `./uninstall.sh` 一键卸载还原）。

> **首次打开系统安全提示（未签名开源构建说明）**
> - **Windows SmartScreen**：首次运行安装器若弹出「Windows 已保护你的电脑」，请点击 **「更多信息」→「仍要运行」**。Windows 官方发版产物计划由 [SignPath Foundation](https://signpath.org/)（[SignPath.io](https://signpath.io/)）提供免费开源代码签名，待公开 CI 签名管道启用后于官方公开标签发版生效，详见 [**代码签名策略 (`CODE_SIGNING_POLICY.md`)**](./CODE_SIGNING_POLICY.md)。
> - **macOS 15+ Gatekeeper**：由于安装包采用开源 Ad-hoc 签名，首次打开若提示「未打开 / 无法验证开发者」，请打开 **「系统设置 → 隐私与安全性」** 滑至底部点击 **「仍要打开」**，或在终端执行：
>   ```bash
>   xattr -cr "/Applications/Obsidian Prism.app"
>   ```

### 方式二：Node CLI / 源码部署（免 `.exe` · 推荐开发者与严格杀软环境）
需 **Node.js >= 22.0.0**（零第三方 `npm install` 外部依赖）：
```bash
git clone https://github.com/RMvdesi/obsidian-prism.git
cd obsidian-prism

# 1. 执行完整本地插件部署（同步全部模块并启动后台常驻守护进程）
npm run install:plugin

# 2. 执行安装状态自检，确认后台守护与按需模块均已就绪
node tools/install-plugin.cjs --status
```
安装完成后打开 **设置 (Settings) → 外观 (Appearance)**，展开 **「Obsidian Prism · 黑曜棱镜」** 区域即可调整各项参数。

### 标准部署规范 & 思考翻译排查清单
- **严禁仅执行 `npm run inject` 替代安装**：`npm run inject` 仅做单次临时前端注入，**不会**将插件部署至 `~/.gemini/config/plugins/obsidian-prism`，也**不会**启动常驻后台守护进程——这会导致思考翻译、本地遥测与动态壁纸等后台服务功能离线，且在窗口刷新、重启或更新后立即失效。
- **核对 `--status` 自检项**：确认返回 JSON 中 `installed: true`、`daemonAlive: true`、`hasThoughtTranslator: true`、`hasWallpaperChannel: true`；若 `bareAntigravityRunning: true`（常见于客户端在线更新后裸启），请关闭 Antigravity 并通过已自动补齐 `--remote-debugging-port=0` 的桌面/开始菜单快捷方式重开一次即可激活。
- **思考过程翻译排查清单**：
  1. **出厂默认关闭**：思考过程翻译默认关闭（`thoughtTranslate: "off"`，零注入），安装后需打开 **设置 (Settings) → 外观 (Appearance) → Obsidian Prism**，手动切换为 **机器翻译（免配置）** 或 **AI 模型流式转译**（按需可同时开启「会话标题自动翻译」）。
  2. **开启后无反应**：点击思考翻译设置卡片顶部的 **「一键诊断」** 按钮，即可一键核验守护桥接在线态、当前模式/模型配置、系统代理与上游网络连通性；也可重新执行 `node tools/install-plugin.cjs --status` 确认 `daemonAlive: true`。
  3. **更新或裸启后样式暂时回退**：若客户端刚完成在线自动更新且当次裸启无调试端口，接受守护进程弹出的温和重开恢复提示，或直接通过桌面/开始菜单快捷方式重启一次 Antigravity 即可恢复。

---

## 常见问题与 `Antigravity v2.33.0+` 兼容说明 (FAQ)

- **当前已验证兼容哪些 Antigravity 宿主版本？**
  支持自 **`Antigravity v2.33.0+`**（含 `v2.36.0` / `Chrome/152`）起的客户端版本；各版本 DOM / CSS / RPC 已知变更与实测适配状态见 [**宿主版本兼容矩阵 (`docs/host-compat/matrix.md`)**](./host-compat/matrix.md)。
- **为什么卡巴斯基（Kaspersky）或其他杀毒软件会误报 `obsidian-prism-installer.exe`？**
  未商业 EV 签名的 C# 自解压安装包在拉起后台 Node/Antigravity 进程时，容易触发卡巴斯基等严格安全软件的启发式误报（正式开源代码签名待 SignPath 管道启用后生效，见 [`CODE_SIGNING_POLICY.md`](./CODE_SIGNING_POLICY.md)）。**遇到误报无需冒险加白 `.exe`**：直接采用上方 **方式二（免 `.exe` 纯 Node CLI 安装：`git clone` + `npm run install:plugin`）**，全仓 100% 开源 JS/ESM 可审计，零二进制可执行文件、零外部 npm 依赖、零隐藏 PowerShell/WMI 调用。
- **可以让 Antigravity 里面的 AI 助手直接帮我安装 Obsidian Prism 吗？**
  **请务必自行运行安装包或终端命令，不要让宿主内的 AI 代理替你安装或重启它自己！** 让宿主内的 AI 代理中途操作自身插件目录或结束/重启 Antigravity 宿主，极易造成会话突然断开、丢失 `--remote-debugging-port=0` 参数，或误运行临时 `npm run inject` 而未启动后台守护。
- **为什么客户端在线自动更新到 `v2.33.0+` 当次重启后界面暂时回到原生状态？**
  自 `Antigravity v2.33.0` 起，宿主将本地调试桥接改为显式按需启用（`--remote-debugging-port=0`），且客户端内置在线更新器（`quitAndInstall`）当次拉起进程时不携带命令行参数。Obsidian Prism 内置双层自动恢复机制：
  1. **日常启动零感生效**：安装器、插件脚本与后台守护会自动为桌面、开始菜单及任务栏固定栏的 `Antigravity` 快捷方式维护 `--remote-debugging-port=0` 参数（卸载插件时精准剥离还原）。
  2. **在线更新裸启一键恢复**：当守护进程检测到运行中的客户端未开启本地桥接端口时，会弹出**单次确认提示框**（同一客户端进程生命周期最多提示 1 次），确认后自动带 `--remote-debugging-port=0` 重新打开恢复全套界面；macOS 用户亦可执行 `open -a "/Applications/Antigravity.app" --args --remote-debugging-port=0`。
- **想法建议、壁纸展示或提交大功能 PR 该去哪里？**
  - **日常提问、早期想法、壁纸与样式展示**：欢迎前往 [**GitHub Discussions**](https://github.com/RMvdesi/obsidian-prism/discussions)；
  - **大功能或新按需通道（`Ch18+`）**：动工前请先阅读 [**路线图与通道预约 (`docs/ROADMAP.md`)**](./ROADMAP.md) 并通过 Issue / RFC 领号对齐。

<details>
<summary><strong>命令行维护工具与仓库目录结构（点击展开）</strong></summary>

#### 常用开发与维护命令
```bash
npm run inject                 # 单次实时注入当前已打开的 Antigravity 窗口
npm run remove                 # 移除全部注入样式与组件，立即恢复宿主原生界面
npm run archive:conversations  # 检查本地对话库体积并离线安全归档历史子代理会话（支持无损还原）
npm run test:gates             # 运行 6 套自动化架构、安全、预算、9 语种与版本门禁
npm run version:check          # 校验静态版本锚点与 CHANGELOG 格式
npm test                       # 运行完整零依赖安全、性能与回归测试套件
npm run build:installer        # 编译 Windows 独立安装器 (.exe)
npm run build:macos            # 编译 macOS Universal 安装包 (.dmg)
```

#### 仓库核心目录结构
```text
obsidian-prism/
├── plugin.json                         # Antigravity 原生插件清单 (obsidian-prism@1.0.9-beta.5)
├── LICENSE / NOTICE / CITATION.cff     # GPL-3.0 许可证、附加署名声明与仓库引用元数据
├── THIRD_PARTY_NOTICES.md              # 吸收整合的上游 MIT 项目完整版权与许可声明
├── assets/                             # 插件矢量图标与说明文档截图资源
├── docs/                               # README.zh-CN.md, ROADMAP.md, host-compat/matrix.md, CODE_SIGNING_POLICY.md, CONTRIBUTORS.md, adr/
├── .github/                            # ARCHITECTURE.md, CONTRIBUTING.md, AI_POLICY.md, SECURITY.md, 工作流与模板
├── cdp.js / inject.js / remove.js      # 零-eval LZSS 打包器、按需分块磁盘缓存与注入卸载协议
├── style.css                           # 四套深浅主题、Smoked Obsidian 切面与宿主表面样式表
├── i18n-locales.js / i18n-core.js      # 9 语种多语言词条模块（简中/繁中/英/日/韩/西/法/德/土）
├── motion-engine.js / animated-icons.js# 4 档二阶阻尼弹簧动画与微动态图标模块
├── ripple-core.js / conv-aura.js       # 300Hz 分频 WebGL2 地平线着色器与三态 0fps 语义余晖
├── smooth-caret.js / dual-mascot-rig.js# 读写分离编辑器光标跟随与桌面像素双宠模块
├── usage-core.js / vial-core.js        # 用量统计/双窗口配额预测纯函数与 512K 浅水波胶囊
├── pulse-vial-bridge.js                # 上下文切片拆分与 5h/周配额浮窗桥接器
├── settings-panel.js                   # 外观设置中心（主题、场景预设、脱敏备份）
├── home-studio-panel.js                # 控制器 1：Studio 新建会话看板（概览/趋势/配额三视图）
├── home-ripple-host.js                 # 控制器 2：首页字符波纹矩阵宿主控制器
├── model-glyph-crystal.js              # 控制器 3：模型星标与 WebGL2 棱镜状态栏控制器
├── stream-choreography.js              # 控制器 4：CSS.highlights 五级水墨流式淡入与表格行级防抖控制器
├── prism-rim-canvas.js                 # 控制器 5：近场指针边框高光控制器
├── host-workbench-enhancer.js          # 控制器 6：扩展面板主题同步桥、代码折叠与导轨大纲控制器
├── ui-runtime.js                       # 前端微内核：配置热同步、DOM 观察器与生命周期编排
├── src/                                # 分层核心库 (L0–L3)：config / utils / cdp / compat / compiler / channels (17 条按需通道) / security / runtime / platform / daemon
├── sidecars/daemon/                    # 本地常驻守护服务 (设置/遥测/用量/Git/归档/思考/Omni/行内Diff/壁纸Beta/项目分区)
├── vendor/                             # 17 条按需通道实现：pulse-dashboard (v0.9.1)、effort-slider、thought-translator、inline-diff、wallpaper、omni-viewer、sidebar-studio、host-i18n、periodic-picker、clawd-mascot、prompt-suggester 与 project-partitions (Ch17)
└── installer/ & tools/                 # Windows (C#) / macOS (Swift) / Linux 原生插件安装器与工具链
```
</details>

---

## 开源协议、二次开发规范与引用格式

### 1. 二次开发与分发协议 (`GPL-3.0-only` + `NOTICE`)
**Obsidian Prism**（`Copyright (C) 2026 RMvdesi`）采用 **[GNU General Public License v3.0 (`GPL-3.0-only`)](../LICENSE)** 开源发布，并附带基于 GPL-3.0 第 7 条的法定附加归属声明 **[`NOTICE`](../NOTICE)**。

- **元素周期表设计归属声明**：Channel 8 元素周期表模型选择器（含默认 2D 扁平模式与可选 3D 键盘模式）源于原作者另一设计稿仓库 **[`RMvdesi/prism-periodic-console`](https://github.com/RMvdesi/prism-periodic-console)**（`All Rights Reserved`），由原作者在本仓库独立集成实现并以 **`GPL-3.0-only`** 开源发布。

基于本项目进行修改、二次开发、移植或打包再分发时，须遵守以下三项要求：
1. **同源开源义务（Copyleft）**：任何包含或修改自本项目代码的衍生插件、主题包或安装程序，整体须同样以 **`GPL-3.0`** 免费开放完整对应源代码，禁止闭源打包、代码混淆锁死或商业闭源售卖。
2. **保留署名与致谢链（Attribution Required）**：须在衍生仓库根目录完整保留 [`LICENSE`](../LICENSE)、[`NOTICE`](../NOTICE) 与 [`THIRD_PARTY_NOTICES.md`](../THIRD_PARTY_NOTICES.md)，并在 README 或设置界面保留对原作者 `RMvdesi` 及原仓库 `RMvdesi/obsidian-prism` 的来源链接。
3. **标注修改记录与非官方背书（Mark Modifications）**：修改过的文件须注明修改日期与变更摘要；未经书面许可不得以未修改的 `Obsidian Prism` 官方原版名义发布衍生版本。

#### 下游二次开发 README 署名模板
```markdown
> Built upon [Obsidian Prism](https://github.com/RMvdesi/obsidian-prism) by [@RMvdesi](https://github.com/RMvdesi), licensed under [GPL-3.0](https://www.gnu.org/licenses/gpl-3.0.html). Upstream component notices are preserved in `NOTICE` and `THIRD_PARTY_NOTICES.md`.
```

#### 引用格式 (`CITATION.cff` / BibTeX)
```bibtex
@software{rmvdesi_obsidian_prism_2026,
  author       = {RMvdesi},
  title        = {{Obsidian Prism: Modular Optical UI, Workbench Enhancements, Omni File Viewer, Quota Telemetry & Thought Translator for Antigravity}},
  year         = {2026},
  version      = {1.0.9-beta.5},
  license      = {GPL-3.0-only},
  url          = {https://github.com/RMvdesi/obsidian-prism}
}
```

---

### 2. 上游开源项目与致谢 (Upstream Credits)

本项目吸收适配的第三方组件原采用 **MIT License**（与 `GPL-3.0-only` 兼容），完整原始版权声明与许可全文保留于 [`THIRD_PARTY_NOTICES.md`](../THIRD_PARTY_NOTICES.md)：

1. **[0DNANCY/agy-claude-style](https://github.com/0DNANCY/agy-claude-style)** — `MIT License`, `Copyright (c) 2026 0DNANCY`（基础配色框架、弹簧动画底座、WebGL2 地平线/字符波纹矩阵、像素宠物底座与打包器雏形）。
2. **[ATtacK030130/antigrative-dashboard](https://github.com/ATtacK030130/antigrative-dashboard)** (`v0.9.1`) — `MIT License`, `Copyright (c) 2026 AG Pulse contributors`（吸收适配于 `vendor/pulse-dashboard/`，用于实时吞吐速率、Cache 命中率、5h/周双窗口模型配额预测、主/子代理消耗拆分与多实例进程血缘归属）。
3. **[LLYSH-HANNARI/antigravity-Codex-Claude-effort-slider](https://github.com/LLYSH-HANNARI/antigravity-Codex-Claude-effort-slider)** — `MIT License`, `Copyright (c) 2026 月上寒 (LLYSH-HANNARI)`（吸收适配于 `vendor/effort-slider/`，用于模型菜单推理等级滑块与智能共存让位）。
4. **[yiheng8023/antigravity-chinese](https://github.com/yiheng8023/antigravity-chinese)** (`v3.3.63`) — `MIT License`, `Copyright (c) 2026 Antigravity Chinese Localization Contributors`（参考其 `zh-CN` 词库与前端界面翻译匹配思路；本项目已在 `vendor/host-i18n/` 重构为不修改宿主安装包的按需加载本地化模块，并新增四层未知插件通用自动礼让、防死循环熔断与 `WeakMap` 100% 无损还原）。
5. **[Nwflower/dsh-claude-style](https://github.com/Nwflower/dsh-claude-style)** — Studio 极简排版、输入框边框结构与暖白浅色配色参考致谢。
6. **[Microqian2th/dsh-codex-effort-slider](https://github.com/Microqian2th/dsh-codex-effort-slider)** — 轨道刻度分档、迟滞吸附与阻尼运动曲线参考致谢。
7. **[mobius/dsh-performance-slider](https://github.com/mobius/dsh-performance-slider)** — 性能档位滑块交互与实时反馈设计参考致谢。
8. **[claudenoshujin/claude-web](https://github.com/claudenoshujin/claude-web)** (by `lulu`) — 桌面宠物堆叠交互设计参考致谢（本项目物理逻辑为净室独立实现）。
9. **[wp3171216237/dsh-TUI](https://github.com/wp3171216237/dsh-TUI)** — `MIT License`, `Copyright (c) 2026 chimney (@wp3171216237)`（**Deepy** DeepSeek 蓝鲸桌宠轮廓配色与喷水动画设计参考致谢，本项目以 `16×10` 零描边像素语法独立适配于 `dual-mascot-rig.js`）。

---

### 3. 社区贡献者 (Community Contributors)

衷心感谢所有通过 Pull Request、安全加固、性能剖析与一线缺陷定位推动 Obsidian Prism 持续演进的社区伙伴！

- **完整社区贡献者荣誉名录与贡献详情**：请见 [**`docs/CONTRIBUTORS.md`**](./CONTRIBUTORS.md)（永久收录全部 PR 贡献者与核心 Issue 定位反馈者，并同步留档于 [`CHANGELOG.md`](../CHANGELOG.md)）。
- 日常交流、功能想法与壁纸展示欢迎前往 [**Discussions**](https://github.com/RMvdesi/obsidian-prism/discussions)；缺陷反馈与代码贡献欢迎通过 [Issues](https://github.com/RMvdesi/obsidian-prism/issues) 与 [Pull Requests](https://github.com/RMvdesi/obsidian-prism/pulls) 一起参与打磨！

---

### 4. 代码签名策略与发版验真 (Code Signing Policy)

- **代码签名计划与策略**：完整签名范围、公开 CI 双步签名流程与团队审签治理请见 [**`docs/CODE_SIGNING_POLICY.md`**](./CODE_SIGNING_POLICY.md)。Windows 官方发版产物（`obsidian-prism-watcher.exe` 与 `obsidian-prism-installer.exe`）计划采用 [SignPath.io](https://signpath.io/) 提供的免费开源代码签名服务，并由 [SignPath Foundation](https://signpath.org/) 颁发证书，**待公开仓库 CI 签名管道启用后于官方公开标签发版生效**（在签名管道正式启用前，未签名构建仍可能触发系统初次运行提示）。
- **开源协议、项目成员与安全政策**：本项目采用 **[`GPL-3.0-only`](../LICENSE)** 开源许可（附 [`NOTICE`](../NOTICE) 归属声明），全部源码公开可审计且零运行期外部 npm 依赖；项目维护者与社区贡献者名单见 [`docs/CONTRIBUTORS.md`](./CONTRIBUTORS.md)，安全漏洞披露与证书撤销机制见 [`.github/SECURITY.md`](../.github/SECURITY.md)。
- **发版产物验真**：每次 GitHub Release 均附带由公开 CI 生成的 `SHA256SUMS.txt` 校验清单；用户可随时核对文件 SHA-256 哈希，并在签名管道启用后通过 PowerShell `Get-AuthenticodeSignature` 核验 Authenticode 数字签名。
