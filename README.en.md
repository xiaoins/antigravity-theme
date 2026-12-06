<div align="center">

<img src="assets/logo.svg" width="96" height="96" alt="Antigravity Theme Logo" />

# Antigravity Theme · Obsidian Prism

**An optical UI theme suite for Google Antigravity**

Dual dark / light themes · spring motion choreography · 512K context vial · reasoning effort slider · custom character layer

<p>
  <img src="https://img.shields.io/badge/Version-1.0.9--beta.5-0f172a?style=flat-square" alt="Version" />
  <img src="https://img.shields.io/badge/License-GPL--3.0-2563eb?style=flat-square" alt="License: GPL-3.0" />
  <img src="https://img.shields.io/badge/Platform-Windows%20%7C%20macOS%20%7C%20Linux-1e293b?style=flat-square" alt="Platform" />
</p>

<p>
  <a href="https://github.com/xiaoins"><img src="https://img.shields.io/badge/Maintainer-xiaoins-181717?style=flat-square&logo=github&logoColor=white" alt="Maintainer: xiaoins" /></a>
  <img src="https://img.shields.io/badge/Co--developer-Claude%20(Anthropic)-D97757?style=flat-square" alt="Co-developer: Claude (Anthropic)" />
</p>

**Developed and maintained by [xiaoins](https://github.com/xiaoins) & Claude (Anthropic)**

> 中文主页 / Chinese home: [./README.md](./README.md) · [./docs/README.zh-CN.md](./docs/README.zh-CN.md)

[Install](#install) · [Preview](#preview) · [Credits](#credits--license)

</div>

---

## Preview

| Dark theme | Light theme |
| :---: | :---: |
| [<img src="assets/screenshots/dark.webp" alt="Dark theme preview" />](assets/screenshots/dark.webp) | [<img src="assets/screenshots/light.webp" alt="Light theme preview" />](assets/screenshots/light.webp) |

> Click an image to open the full resolution. Workspaces and conversations in the screenshots are fictional.

---

## Install

Requirements: [Google Antigravity](https://antigravity.google/) and [Node.js](https://nodejs.org/) `>= 22.0.0`.

```bash
git clone https://github.com/xiaoins/antigravity-theme.git
cd antigravity-theme
node tools/install-plugin.cjs --install
```

Then fully quit and restart Antigravity. The installer syncs the plugin to `~/.gemini/config/plugins/obsidian-prism`, links the plugin directory to this repository (so "Check / Sync Git update" works from the settings panel), and starts the background daemon.

If the plugin is not enabled automatically, enable **Obsidian Prism** on Antigravity's Plugins page.

Runtime configuration is generated as `config.json` in the plugin directory; see [`config.example.json`](./config.example.json) for all options. Custom styles belong in `custom.css` (enabled with `customCss: "on"`).

---

## Credits & License

| Role | Contributor |
| --- | --- |
| Maintainer / customization | [xiaoins](https://github.com/xiaoins) |
| Co-development (AI) | Claude (Anthropic) |

- **Upstream project**: [RMvdesi / Obsidian Prism](https://github.com/RMvdesi/obsidian-prism) · `Copyright (C) 2026 RMvdesi`
- **Third-party components**: full list and MIT license texts in [`THIRD_PARTY_NOTICES.md`](./THIRD_PARTY_NOTICES.md).
- **License**: GNU General Public License v3.0 (`GPL-3.0-only`), see [`LICENSE`](./LICENSE).
- **Disclaimer**: Independent open-source project, not affiliated with or endorsed by Google LLC. "Antigravity" and "Google" are trademarks of Google LLC, referenced for compatibility purposes only.