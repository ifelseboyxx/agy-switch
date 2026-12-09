<div align="center">

<img src="assets/logo.png" width="84" alt="agy-switch logo">

# agy-switch

**Zero-network, OS-keyring-backed multi-account switcher for Google Antigravity.**<br>
Switch between your own `agy` CLI, Antigravity App 2.0+, and IDE accounts in one keystroke — zero third-party OAuth, zero API proxying, zero plaintext tokens on disk, zero runtime dependencies.

[![CI](https://github.com/ifelseboyxx/agy-switch/actions/workflows/ci.yml/badge.svg)](https://github.com/ifelseboyxx/agy-switch/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
![Zero Network](https://img.shields.io/badge/network-0%20requests-10B981)
![Zero Runtime Deps](https://img.shields.io/badge/runtime%20deps-0-22D3EE)
![OS Keyring](https://img.shields.io/badge/storage-OS%20Keyring%20Only-34D399)
![Platform: macOS · Linux · Windows](https://img.shields.io/badge/platform-macOS%20%C2%B7%20Linux%20%C2%B7%20Windows-lightgrey.svg)
![Node ^22.20 || >=24](https://img.shields.io/badge/node-%5E22.20%20%7C%7C%20%3E%3D24-brightgreen.svg)

[Account Safety](#account-safety) · [Install](#install) · [What you see](#what-you-see) · [Commands](#commands) · [Companion](#companion-tool) · [简体中文](README.zh-CN.md)

<img src="assets/preview.png" width="100%" alt="agy-switch zero-flicker interactive TUI with native terminal logo, running-process notice, per-account quota visibility, and one-keystroke account switching">
<br>
<sub>Zero-flicker interactive TUI (<code>agy-switch</code>) with native terminal logo (Kitty / iTerm2 / TrueColor), offline quota memory, and instant undo</sub>

</div>

## Why

Switching between work and personal Google Antigravity accounts manually means logging out, re-authenticating in the browser, and losing your previous session every time. Yet many third-party account managers introduce serious Google account ban risks: bundling OAuth client secrets, polling private Google quota endpoints, proxying API requests, patching binaries, or dumping plaintext refresh tokens on disk.

`agy-switch` deliberately stays on the **strictest possible local safety boundary**: it never makes a network call, never touches Google OAuth, and never writes a token to disk. All logins happen 100% inside official `agy` CLI or Antigravity App; `agy-switch` simply snapshots and atomically swaps your OS native keyring credential.

## Account Safety

Google enforces strict anti-abuse checks on unofficial clients and automated traffic. `agy-switch` is engineered from day one to leave **zero extra network or client fingerprint**:

<div align="center">
<img src="assets/security-architecture.svg" width="100%" alt="agy-switch zero-network airgap architecture showing official Antigravity client as the only layer talking to Google, OS keyring stdin-only vault isolation, and metadata-only accounts.json">
</div>

### How `agy-switch` compares to typical switchers

| Security Dimension | `agy-switch` | Typical Proxy / OAuth Switchers |
| :--- | :--- | :--- |
| **Network requests** | **Zero in `agy-switch`** (`http`/`https`/`net`/`fetch` statically banned in CI; default switching is 100% offline; manual quota refresh delegates solely to official `agy usage`) | Calls Google OAuth & private `cloudcode-pa` APIs |
| **Google OAuth credentials** | **None** — 100% official `agy` CLI / Antigravity App sign-in | Hardcodes or obfuscates Google `client_id` / `client_secret` |
| **API proxy / background quota polling / auto-rotation** | **None** — pure manual switching only; passive local `agy-hud` cache + explicit single-account `agy usage` | Background polling across accounts, local proxy, 429 auto-rotation |
| **Binary patching / `state.vscdb` / `machineId` spoofing** | **None** — never modifies binaries, SQLite DBs, or device IDs | Patches binaries, injects protobuf into `state.vscdb`, spoofs IDs |
| **Where tokens live** | **OS Native Keyring only** (`agy-switch-vault`); **0 tokens on disk** | Plaintext JSON / `.token` files in `~` or custom SQLite |
| **Secret handling in subprocesses** | **stdin-only** (`security -i`, `secret-tool`, PowerShell P/Invoke) | Passes `-w <token>` in CLI args (visible to `ps aux`) |
| **Running process handling** | Detects `agy` / `Antigravity.app`, confirms, graceful restart only (**never force-killed**) | Hard `pkill -9` / `taskkill /F` risking state corruption |
| **Outgoing refreshed tokens** | **Auto-synced back to vault** before every switch + readback SHA-256 verification + rollback on write error | Overwrites active slot, silently losing refreshed tokens |
| **Supply chain** | **0 third-party runtime dependencies** (single auditable `dist/cli.mjs`) | Dozens of transitive npm/Cargo/Electron packages |

> **Google Terms of Service**: Even a 100% offline keyring switcher does not authorize multi-account quota farming or automated abuse. Use `agy-switch` strictly for normal manual switching between your own legitimate personal and work accounts.

### Verify it yourself

You do not need to take our word for it — every security boundary is locally inspectable:

```bash
# 1. Inspect local disk metadata (contains aliases, emails & SHA-256 digests only — zero tokens)
cat ~/.gemini/agy-switch/accounts.json

# 2. Run read-only environment, keyring health, vault parity & plaintext-file conflict audit
agy-switch doctor

# 3. In a source checkout, run the AST-level zero-network & zero-dependency static fence
pnpm validate
```

## Install

Requires **Node.js `^22.20.0 || >=24.0.0`** on macOS, Linux, or Windows, and Google Antigravity unified auth (`agy` CLI, Antigravity App 2.0+, or modern IDE extensions using OS keyring `service: "gemini"`, `account: "antigravity"`). Linux requires `secret-tool` (`libsecret-tools` on Debian/Ubuntu, `libsecret` on Fedora/Arch).

### 1. Homebrew (Recommended on macOS / Linux)

```bash
brew install ifelseboyxx/tap/agy-switch
```

Upgrade / uninstall:

```bash
brew upgrade agy-switch
brew uninstall agy-switch
```

Migrating from the legacy `ifelseboyxx/agy-switch` tap:

```bash
brew uninstall agy-switch && brew untap ifelseboyxx/agy-switch && brew install ifelseboyxx/tap/agy-switch
```

### 2. One-Line Script (`curl` / PowerShell)

Downloads the single zero-dependency `agy-switch.mjs` release artifact, verifies its SHA-256 checksum, and installs to `~/.local/bin/agy-switch` (macOS / Linux) or `%LOCALAPPDATA%\agy-switch` (Windows):

```bash
# macOS / Linux (latest GitHub Release with SHA-256 verification)
curl -fsSL https://raw.githubusercontent.com/ifelseboyxx/agy-switch/main/scripts/install.sh | sh

# Or install directly from main branch before a release tag exists
curl -fsSL https://raw.githubusercontent.com/ifelseboyxx/agy-switch/main/scripts/install.sh | sh -s -- --from-main

# Uninstall
curl -fsSL https://raw.githubusercontent.com/ifelseboyxx/agy-switch/main/scripts/install.sh | sh -s -- --uninstall
```

```powershell
# Windows (PowerShell)
irm https://raw.githubusercontent.com/ifelseboyxx/agy-switch/main/scripts/install.ps1 | iex
```

### 3. npm / pnpm

```bash
# Global install from npm registry
npm install -g agy-switch
# or
pnpm add -g agy-switch

# Or install directly from GitHub (pre-built dist/ included, zero build step)
npm install -g github:ifelseboyxx/agy-switch
```

## What you see

Run `agy-switch` with no arguments to open the **zero-flicker interactive TUI** (alternate screen buffer + DEC 2026 synchronized frames — never wipes your terminal scrollback, renders the native inline logo via Kitty Graphics Protocol / iTerm2 / TrueColor half-blocks on capable terminals, auto-collapses cleanly on narrow windows, adapts to light/dark themes, and respects `NO_COLOR` / `REDUCED_MOTION=1`):

```text
┌  ◆ agy-switch v0.1.0  ·  Zero-Network · OS Keyring
│
│  Active  ● work <alex.work@acme.example> · vaulted
│  Notice  ! agy CLI running
│  Quota   Gemini 5h 32% (2h42m) · 7d 83% (6d21h)  |  Claude/GPT 100%  · 1m ago
│
│    1 ● work      alex.work@acme.example   G 5h 32% · 7d 83%    4m ago
│ ›  2 ○ personal  alex.dev@example.com     G 5h 98% · 7d 95%    15h ago
│    3 ○ lab       alex.lab@example.org     100% (reset)         3d ago
│
│  ✓ Switched personal -> work <alex.work@acme.example> · synced "personal"
│
└  [↑↓/1-9] Move  [Enter] Switch  [g] Quota  [u] Undo -> personal  [a] Add  [r] Rename  [d] Remove  [q] Quit
```

### Designed to keep complexity hidden

- **Safe progressive quota visibility**: Automatically reads fresh local `agy-hud` snapshots offline (0 ms, timestamp-fenced to prevent cross-account bleed) and remembers per-account remaining ratios + reset timestamps in `accounts.json` (0 tokens) with automatic offline reset calculation (`100% (reset)`). When official `agy` CLI is installed, press `[g]` in the TUI (non-blocking, cancellable via `Esc`) or run `agy-switch quota` to refresh the **currently active** account via official `agy usage --json` — never background-polls or cycles other accounts, and stays cleanly hidden on Desktop-only setups.
- **One-keystroke flip-back**: Run `agy-switch -` from any shell (just like `cd -` / `git checkout -`) or press `u` inside the TUI to undo and switch right back to your previous account.
- **Auto-detecting official sign-in (`add`)**: Automatically protects your current active session (auto-saving if unsaved), clears the active slot, and watches your local OS keyring offline until official `agy` or Antigravity App finishes signing in. Press `Esc` or `Ctrl+C` at any point to cancel and restore your previous account.
- **Smart inline guards**: Switching while `Antigravity.app` is open offers `[Enter] Switch & gracefully restart App` in one step; switching away from an unsaved session offers `[Enter] Save & switch` instead of forcing you to cancel and start over.
- **Hard to mis-hit destructive actions**: Removing an account from the vault requires explicit `y` (never `Enter`), keeps your active login untouched, and retracts cleanly on `Esc`.

### Quick Start

```bash
# 1. Sign in via official agy CLI or Antigravity App, then archive your first account
agy-switch save work

# 2. Add a second account via guided official login (auto-protects & auto-detects)
agy-switch add personal

# 3. Switch interactively, flip back instantly, or target directly
agy-switch
agy-switch -
agy-switch use work --restart-app
```

## Commands

| Command | Aliases | Description |
| :--- | :--- | :--- |
| `agy-switch` | — | Open zero-flicker interactive TUI (falls back to `list` when non-TTY) |
| `agy-switch -` | `use -` | Switch back to the previously active account instantly |
| `agy-switch use <target>` | `switch` | Atomically switch OS keyring to a saved account (with typo suggestions) |
| `agy-switch save [alias]` | — | Snapshot active OS keyring session into OS keyring vault (smart default alias) |
| `agy-switch add [alias]` | — | Guided official login (auto-saves outgoing session, auto-detects new login, restores on cancel) |
| `agy-switch list [--json]` | `ls` | List saved accounts, active session, and remembered quotas (when present) |
| `agy-switch current [--quota] [--json]` | `whoami`, `status` | Show currently active OS keyring session, vault status, and quota |
| `agy-switch quota [--json]` | `usage` | Refresh active account's live quota via official `agy usage --json` (falls back to local cache) |
| `agy-switch rename <target> <new>` | `mv` | Rename an account alias without touching credentials |
| `agy-switch remove <target>` | `rm`, `delete` | Delete an account from OS keyring vault (confirms on TTY; keeps active login intact) |
| `agy-switch logout` | — | Clear active `gemini:antigravity` session from OS keyring |
| `agy-switch doctor [--json]` | — | Read-only audit of Node runtime, OS keyring health, vault parity, and legacy files |

<details>
<summary><strong>Flags, environment variables &amp; development</strong></summary>

### Flags

- `-l, --lang <en|zh>`: UI language for TUI and CLI output (default: `en`; e.g. `agy-switch --lang zh`)
- `-a, --alias <name>`: Explicit alias for `save` / `add`
- `-f, --force`: Bypass running-process guard (or interactive `remove` prompt)
- `--discard-unsaved`: Allow switching or logging out when the current session is unsaved
- `--restart-app`: Gracefully quit and relaunch Antigravity desktop app on macOS/Linux (closes gracefully on Windows; reopen from Start Menu)
- `--quota`: Refresh live quota for the active account via official `agy usage --json` (`current` / `use`)
- `--json`: Machine-readable JSON output (never includes raw tokens)
- `--no-color`: Disable ANSI colors and animations

### Environment Variables

- `AGY_SWITCH_HOME`: Override metadata directory (default: `~/.gemini/agy-switch`, respects `GEMINI_CLI_HOME`)
- `AGY_SWITCH_MACOS_KEYCHAIN`: Override macOS target keychain path (useful for isolated testing)
- `NO_COLOR`: Disable ANSI colors
- `REDUCED_MOTION=1` / `AGY_SWITCH_REDUCED_MOTION=1`: Disable TUI animations and settled highlights

### Development

```bash
pnpm install
pnpm check:fast   # lint + format:check + typecheck + structural/security AST fence
pnpm verify       # full parallel lint, format, typecheck, validate, build, formula check & tests
pnpm dist:check   # verify pre-built dist/ artifacts and Homebrew Formula SHA-256 parity
```

</details>

## Companion Tool

Looking for live model telemetry, remaining quotas, context usage, and `/swarm` visibility while working inside Antigravity CLI? Pair `agy-switch` with **[`agy-hud`](https://github.com/ifelseboyxx/agy-hud)** — built by the same author with the same **zero-network, zero-runtime-dependency** safety standard:

- **What it adds**: A live terminal HUD pinned below your `agy` prompt showing active model & thinking effort, readable `Gemini` / `Claude/GPT` 5h & 7d remaining quotas, context budget bar, throughput (`token/s`, `TTFT`, `Cache%`), offline USD/CNY cost, enhanced Git diff stats, active tools/skills/MCPs, and `/swarm` worker chips.
- **Automatic synergy with `agy-switch`**: With `agy-hud` active, `agy-switch` passively syncs your latest local quota snapshots at 0 ms with zero extra calls, so every account in the switcher automatically displays its up-to-date remaining quota and offline reset status.
- **Zero-build install**:

```bash
agy plugin install https://github.com/ifelseboyxx/agy-hud
```

Then run `/hud setup` inside `agy` to activate it immediately.

## License

[MIT](./LICENSE)

## Star History

<a href="https://star-history.com/#ifelseboyxx/agy-switch&Date">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://api.star-history.com/svg?repos=ifelseboyxx/agy-switch&type=Date&theme=dark" />
    <source media="(prefers-color-scheme: light)" srcset="https://api.star-history.com/svg?repos=ifelseboyxx/agy-switch&type=Date&theme=light" />
    <img alt="Star History Chart" src="https://api.star-history.com/svg?repos=ifelseboyxx/agy-switch&type=Date" />
  </picture>
</a>
