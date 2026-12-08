# Changelog

All notable changes to `agy-switch` are documented in this file.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [v0.1.1] - 2026-12-08

### Highlights

- First published GitHub Release package for `agy-switch` (zero-network, zero-runtime-dependency, OS-keyring-backed multi-account switcher for Google Antigravity CLI, App 2.0+, and IDE extensions; supersedes the unpublished `v0.1.0` tag).
- Decouples release automation from devDependencies via `scripts/lib/dist-manifest.mts` with an AST import-graph guard, and synchronizes `src/core/constants.ts` `APP_VERSION` with `package.json` and `Formula/agy-switch.rb` during `pnpm release prepare` and `pnpm dist:check`.

### Fixed

- **scripts**: keep release tooling zero-dependency and sync APP_VERSION ([eff353a](https://github.com/ifelseboyxx/agy-switch/commit/eff353aa9ff1d655c0d6a0bd965004faaf1a07a9))

## [v0.1.0] - 2026-12-08

### Highlights

- First official public release of `agy-switch`: a zero-network, zero-runtime-dependency, OS-keyring-backed multi-account switcher for Google Antigravity CLI, App 2.0+, and IDE extensions.
- Keeps all credentials strictly inside the native OS keyring (`agy-switch-vault`) with zero tokens on disk, stdin-only subprocess transport, readback SHA-256 verification, and atomic rollback on failure.

### Added

- **Zero-Network OS Keyring Vault (`src/keyring/`, `src/service/`)**: Native keyring adapters for macOS Keychain (`/usr/bin/security -i` stdin with delete-before-add and slot readback verification), Linux `secret-tool` (`libsecret`), and Windows Credential Manager (PowerShell P/Invoke with strict Win32 error handling and multi-chunk vault storage), paired with atomic outgoing token sync, metadata-only `accounts.json`, and serialized stale-lock reclamation.
- **Zero-Flicker Interactive TUI & CLI (`dist/cli.mjs`)**: Alternate-screen synchronized TUI with native inline terminal logo (Kitty Graphics Protocol / iTerm2 / TrueColor half-blocks), one-keystroke flip-back (`agy-switch -` / `u`), guided official sign-in (`add`) with auto-protect, offline auto-detection, and cancel rollback, smart running-process guards with graceful `--restart-app` (never `SIGKILL` / `pkill -9` / `taskkill /F`), bilingual English/Chinese (`--lang en|zh`), and JSON output (`--json`).
- **Offline Quota Memory & Companion Synergy (`src/quota/`)**: Timestamp-fenced passive reads of local `agy-hud` snapshots (0 ms, offline), per-account remembered remaining ratios with offline reset calculation, and explicit single-account live refresh via official `agy usage --json` (`quota`, `current --quota`, `use --quota`, TUI `[g]`).
- **Diagnostics & Zero-Build Distribution**: Read-only `doctor` audit for Node runtime, OS keyring health, vault parity, and legacy plaintext files; standalone 4-file `dist/` build, Homebrew `Formula/agy-switch.rb`, SHA-256-verified `scripts/install.sh` / `scripts/install.ps1` installers, AST-level zero-network security fence, and `pnpm release` workflow (`prepare` / `tag` / `notes`).

[Unreleased]: https://github.com/ifelseboyxx/agy-switch/compare/v0.1.1...HEAD
[v0.1.1]: https://github.com/ifelseboyxx/agy-switch/compare/v0.1.0...v0.1.1
[v0.1.0]: https://github.com/ifelseboyxx/agy-switch/releases/tag/v0.1.0
