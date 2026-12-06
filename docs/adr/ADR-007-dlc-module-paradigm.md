# ADR-007: DLC Module Paradigm
- **Status**: Accepted (Immutable)
- **Protected rule**: [`install-manifest.cjs`](../../src/platform/install-manifest.cjs) keeps `dlc/` protected

## Context
DLC packs contain independently installed assets and executable engine files. They need isolated storage, integrity checks, lifecycle control, and an uninstall receipt that reflects the actual filesystem state.

## Decision
1. Store packs under `~/.gemini/antigravity/sidecar_data/obsidian-prism/dlc/<id>/`, separate from the plugin directory. Migrate legacy `<pluginDir>/dlc/<id>/` packs without deleting their source, and protect `dlc/` in each installer manifest.
2. Prefer `dlc.manifest.json` and accept legacy `manifest.json`. Require a registered `kind`, `integrity.algorithm: "sha256"`, and a non-empty plain `integrity.files` map of lowercase SHA-256 values. Validate `compat.minPrismVersion`, `compat.maxPrismVersion`, `compat.platforms`, and `compat.arch` before installation.
3. Keep `DLC_PARADIGM_REGISTRY` as the sole three-kind source for `ui-addon`, `engine-dlc`, and `theme`. File extensions use each kind's positive allowlist. `ui-addon` and `theme` content also passes its static security scan. `theme` packages remain declarative and cannot contain scripts or native binaries.
4. Enforce a closed 1:1 file set before staging and again during installed-directory verification. Ignore only root manifest files and, for installed directories, `.dlc-meta.json`. Missing, mismatched, or undeclared files produce a structured `corrupted` state. ZIP imports reject `.dlc-meta.json`, symlinks, traversal paths, and unsupported extensions before formal-directory replacement.
5. Require engine pack IDs in the official registry or `trustedEngineReleases`. A configured ZIP SHA-256 allowlist must match the imported archive, every `.exe`, `.dll`, or `.node` must match its signed release hash, and `compat.platforms` plus `compat.arch` must match the current host.
6. Manage packs through `discover` -> `install` -> `verify` -> `activate` -> `deactivate` -> `uninstall`. Uninstall in order: `await stopRuntime()`, `await cleanupSceneWindows()`, confirm directory removal with `fs.existsSync`, then apply the kind fallback. `theme` returns `themeId` to `classic`; `ui-addon` returns `periodicModelPicker` from `keyboard3d` to `standard`; `engine-dlc` returns both wallpaper slots to `obsidian-caustics`. Preserve `obsidian-prism-we-props.json` unless `purgePrefs: true`. Locked files return `dlc_files_locked` and a nine-locale `humanError` with `what`, `why`, `action`, and `message`.
7. Keep `config.json` free of DLC installation lists, local paths, and hash metadata.

## Why Never Revert
Mixing packs with plugin installation files risks data loss during upgrades. Without content verification, lifecycle controls, and a filesystem-confirmed uninstall, the reported pack state can diverge from disk and runtime state.

## Consequences
All package status and removal receipts derive from verified files and the final on-disk state.
