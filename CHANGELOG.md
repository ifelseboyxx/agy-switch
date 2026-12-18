# Changelog

All notable changes to `agy-switch` are documented in this file.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [v0.4.0] - 2026-12-18

### Highlights

- Detects the Antigravity CLI 1.6.0 background shared server (`agy server`) across macOS, Linux, and Windows by combining command-line tokenization, `cli-server.json` PID and start-time correlation, and best-effort `agy server status` active-turn probing.
- Adds `--restart-server` to `use`, `-`, and `next` (plus `restartServer` in the programmatic API) to gracefully restart an idle background `agy server` after switching. Automatic restart fails closed whenever active turns are in progress or cannot be verified, guiding you to run `agy server restart --wait`.
- Adds one-key idle server restart in the TUI confirmation drawer (`[Enter] Switch & restart server` or `[Enter] Switch & restart App/server`), bilingual server restart diagnostics (`serverRestarted` / `serverRestartReason` in `--json`), and `agy login` sign-in guidance.
- Extends `agy-switch doctor` to inspect `~/.gemini/antigravity-cli/antigravity-oauth-token` offline against the active OS keyring session and flag running background `agy server` processes.

### Added

- **process**: detect background agy server and add --restart-server ([50b82a8](https://github.com/ifelseboyxx/agy-switch/commit/50b82a8a85d0d28e26fbb9d6ad7a188564e72847))

### Fixed

- **tests**: use host platform in agy server status probe test ([25208ff](https://github.com/ifelseboyxx/agy-switch/commit/25208ffaa9b7e63eb2560b04c2a286efa32d80e1))

## [v0.3.0] - 2026-12-15

### Highlights

- The TUI hides email addresses by default. Press `i` to see the selected account's full address, and Esc to hide it again.
- Helper programs that handle credentials are taken only from system directories and fully qualified `PATH` entries, so a hostile working directory cannot plant a fake one. `agy-switch doctor` shows where each helper was found.
- Alias mistakes are reported as you type instead of being cut off, and the unsaved-login prompt no longer discards a login with a single key.
- Installers refuse to overwrite or remove a file that is not an agy-switch install.

### Security

- Helper programs (`security`, `secret-tool`, `powershell.exe`, `ps`, `osascript`, `antigravity`, `agy`) resolve from system directories first and then from absolute `PATH` entries only. Relative and empty `PATH` entries, such as `.`, are ignored, as are Windows entries that depend on the current drive (`\tools`, `D:tools`). A `SystemRoot` other than `<drive>:\Windows` falls back to `C:\Windows`, and `~/.local/bin` is searched for `agy` only when `HOME` is absolute.
- `agy-switch doctor` lists the resolved helper paths and warns when `PATH` contains relative or empty entries.
- `install.sh` and `install.ps1` refuse to overwrite or remove a file at the target path that is not an agy-switch install.
- `pnpm validate` allows only reviewed Node.js built-in modules, rejects `eval`, `Function`, `WebSocket`, `process.binding` and `globalThis` access, fails on `dependencies`, `optionalDependencies`, `peerDependencies` or unparsable sources, and scans the built `dist/` files.
- README and SECURITY.md describe what agy-switch protects against and what it does not, the trust level of each install channel, and the brief window during a macOS keychain write when the active login slot is empty.

### Changed

- The TUI masks email addresses (`al***@example.com`). Press `i` to show the selected account's full address, and `i` or Esc to hide it. Esc closes details first, then cancels a quota refresh, then quits. Messages after switching, saving or adding show only the alias. `list` and `current` still print full addresses.
- The unsaved-login switch prompt no longer has a `d` key to discard the login and switch. To switch without saving, run `agy-switch use <alias> --discard-unsaved`.
- An alias that is too long or contains unsupported characters shows an error in the prompt instead of being cut off or ignored. Enter stays disabled until the alias is valid.
- Pressing Enter on the active account re-reads its credential status. The footer shows `[Enter] Refresh`.
- TUI labels match gpt-switch: `[u] Switch back to <alias>`, `[Enter] Switch only` while the agy CLI is running, and `Working...`. Help mentions that `[g]` refreshes quota online, and `--json` never includes secrets.

### Added

- **cli**: align TUI interaction and copy with gpt-switch ([e9e5bbe](https://github.com/ifelseboyxx/agy-switch/commit/e9e5bbe86e8a82d3ce5d39e99ee77e75e1f9ee2f))

### Fixed

- **tests**: skip the relative PATH case when no relative path exists ([71f2777](https://github.com/ifelseboyxx/agy-switch/commit/71f2777a8869633fd9025fad0e5914173b93320e))
- **core**: harden helper binary trust, security fence, and installers ([da0ba7c](https://github.com/ifelseboyxx/agy-switch/commit/da0ba7c8eeb57534d1c727b88447fe6cc73b4e15))

## [v0.2.0] - 2026-12-12

### Highlights

- Switching now checks the saved fingerprints and the outgoing backup before replacing the active login. If a login changes during confirmation, the operation stops. Run `agy-switch doctor` to identify missing or inconsistent backups by alias.
- The TUI remembers the previous account across sessions and renames. Press `u` to switch back. Guided sign-in preserves a new login on cancellation, and quota results for an earlier login are discarded.
- In small terminals the account list follows the selection. Switch prompts show both accounts, and confirmation keys pause if the prompt cannot fit. Common account errors include recovery steps in English and Chinese.
- The CLI and TUI explain when a requested desktop restart was skipped or failed. JSON consumers can read the optional `appRestartReason` field.
- Homebrew users can install from the shared tap with `brew install ifelseboyxx/tap/agy-switch`.

### Added

- **scripts**: migrate Homebrew tap sync to ifelseboyxx/homebrew-tap ([23ff51d](https://github.com/ifelseboyxx/agy-switch/commit/23ff51d63caadd495afa9a8244e06e8e3ae10499))

### Fixed

- Pressing `s` reads the latest login, even if you signed in after opening the TUI. Guided add shows the detected account and reports whether cancellation restored the previous login or kept a new one.
- A confirmation stays bound to the selected account if its alias changes in another terminal.
- A timed-out vault write preserves chunks referenced by the current manifest. Removing an account also clears leftover chunks from interrupted writes. Windows batches cleanup in one PowerShell invocation.
- **tests**: use relative future reset timestamps in cli-e2e quota test ([9af012c](https://github.com/ifelseboyxx/agy-switch/commit/9af012c6ef18d16b1d09d423ddd7c989717e7f16))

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

[Unreleased]: https://github.com/ifelseboyxx/agy-switch/compare/v0.4.0...HEAD
[v0.4.0]: https://github.com/ifelseboyxx/agy-switch/compare/v0.3.0...v0.4.0
[v0.3.0]: https://github.com/ifelseboyxx/agy-switch/compare/v0.2.0...v0.3.0
[v0.2.0]: https://github.com/ifelseboyxx/agy-switch/compare/v0.1.1...v0.2.0
[v0.1.1]: https://github.com/ifelseboyxx/agy-switch/compare/v0.1.0...v0.1.1
[v0.1.0]: https://github.com/ifelseboyxx/agy-switch/releases/tag/v0.1.0
