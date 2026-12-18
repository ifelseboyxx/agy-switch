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

[Security Boundaries](#security-boundaries) · [Install](#install) · [What you see](#what-you-see) · [Commands](#commands) · [Companion](#companion-tool) · [简体中文](README.zh-CN.md)

<img src="assets/preview.png" width="100%" alt="agy-switch zero-flicker interactive TUI with native terminal logo, running-process notice, per-account quota visibility, and one-keystroke account switching">
<br>
<sub>Zero-flicker interactive TUI (<code>agy-switch</code>) with native terminal logo (Kitty / iTerm2 / TrueColor), offline quota memory, masked emails, and one-key switch back</sub>

</div>

## Why

Work and personal accounts share a single OS keyring entry. Signing out and opening a browser to sign in again interrupts your work.

Sign in through the official `agy` CLI or Antigravity App. `agy-switch` saves each session in your OS keyring. When you switch, it checks the outgoing backup, writes the selected credential, and reads it back to verify the result.

## Security Boundaries

Account switching happens locally. Manual quota refresh runs `agy usage`, which lets the official client contact the service.

<div align="center">
<img src="assets/security-architecture.svg" width="100%" alt="agy-switch credential storage and network boundaries showing official Antigravity client as the only layer talking to Google, OS keyring stdin-only vault isolation, and metadata-only accounts.json">
</div>

### How `agy-switch` compares to typical switchers

| Security Dimension | `agy-switch` | Typical Proxy / OAuth Switchers |
| :--- | :--- | :--- |
| **Network requests** | **Zero in `agy-switch`** (CI parses `src/` and the shipped `dist/` and allows only reviewed Node builtins; `fetch`, `WebSocket` and `eval` are banned; default switching is 100% offline; manual quota refresh delegates solely to official `agy usage`) | Calls Google OAuth & private `cloudcode-pa` APIs |
| **Google OAuth credentials** | **None** — 100% official `agy` CLI / Antigravity App sign-in | Hardcodes or obfuscates Google `client_id` / `client_secret` |
| **API proxy / background quota polling / auto-rotation** | **None** — pure manual switching only; passive local `agy-hud` cache + explicit single-account `agy usage` | Background polling across accounts, local proxy, 429 auto-rotation |
| **Binary patching / `state.vscdb` / `machineId` spoofing** | **None** — never modifies binaries, SQLite DBs, or device IDs | Patches binaries, injects protobuf into `state.vscdb`, spoofs IDs |
| **Where tokens live** | **OS Native Keyring only** (`agy-switch-vault`); **0 tokens on disk** | Plaintext JSON / `.token` files in `~` or custom SQLite |
| **Secret handling in subprocesses** | **stdin-only** (`security -i`, `secret-tool`, PowerShell P/Invoke) | Passes `-w <token>` in CLI args (visible to `ps aux`) |
| **Running process handling** | Detects `agy` CLI / `agy server` / `Antigravity.app`, confirms, graceful restart only (**never force-killed**) | Hard `pkill -9` / `taskkill /F` risking state corruption |
| **Outgoing refreshed tokens** | **Auto-synced back to vault** before every switch + readback SHA-256 verification + attempted rollback on write or verification failure | Overwrites active slot, silently losing refreshed tokens |
| **Supply chain** | **0 third-party runtime dependencies** (single auditable `dist/cli.mjs`) | Dozens of transitive npm/Cargo/Electron packages |

Use the switcher for your own work and personal accounts. Avoid automated quota rotation or other abuse.

### What it does not protect against

- **Malware running as you.** Any process under your user account can read the OS keyring and the official client's auth state. Zero network keeps `agy-switch` from sending your session anywhere. It does not stop a local attacker.
- **Account policy.** Whether Google flags an account for frequent switching is Google's decision. Zero network does not change it.
- **Helper programs.** On macOS, keyring access uses `/usr/bin/security`. Other helpers (`secret-tool`, `powershell.exe`, `ps`, `osascript`) are looked up in system directories first, then in absolute `PATH` entries. Relative and empty `PATH` entries are ignored, and so are Windows entries like `\tools` or `D:tools` that depend on the current drive. The official `agy` CLI is taken from `PATH` order, so a directory you do not control early in `PATH` can still supply a fake `agy`. `agy-switch doctor` prints the resolved path of each helper.
- **Metadata on disk.** `accounts.json` (mode `0600`) holds aliases, email addresses, account IDs, token fingerprints and quota snapshots. On Windows the mode bits have no effect, and the file is protected by your user profile ACL. Redact it before you share diagnostics.

[SECURITY.md](SECURITY.md#local-trust-model) lists the trust model in full.

> If the active login changes or a saved backup is missing or inconsistent, the operation stops. Use `agy-switch current` to check the active identity and `agy-switch doctor` to find affected aliases. Once you confirm the correct account is active, run `agy-switch save` to update its backup.

### Verify it yourself

Check your local metadata, keyring health and source constraints.

```bash
# 1. Inspect aliases, emails, fingerprints, timestamps and optional quota snapshots
cat ~/.gemini/agy-switch/accounts.json

# 2. Run read-only environment, keyring health, vault parity & plaintext-file conflict audit
agy-switch doctor

# 3. In a source checkout, run the AST-level zero-network & zero-dependency static fence
pnpm validate
```

## Install

Every channel trusts the maintainer's GitHub account. Homebrew pins the release SHA-256 in its formula. The install scripts check the release asset against `SHA256SUMS.txt`, which is published next to it, so the check catches a corrupted download but not a compromised account. npm releases carry a provenance attestation from the release workflow. The `curl ... | sh` one-liner downloads the installer script itself from `main`. `--from-main` skips checksum verification. To pin a version, pass `--version vX.Y.Z` to `install.sh` or `-Version vX.Y.Z` to `install.ps1`.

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
┌  ◆ agy-switch v0.3.0  ·  Zero-Network · OS Keyring
│
│  Active  ● work <al***@acme.example> · vaulted
│  Notice  ! agy CLI running
│  Quota   Gemini 5h 32% (2h42m) · 7d 83% (6d21h)  |  Claude/GPT 100%  · 1m ago
│
│    1 ● work      al***@acme.example       G 5h 32% · 7d 83%    4m ago
│ ›  2 ○ personal  al***@example.com        G 5h 98% · 7d 95%    15h ago
│    3 ○ lab       al***@example.org        100% (reset)         3d ago
│
│  ✓ Switched personal -> work · synced "personal"
│
│  [↑↓/1-9] Move  [Enter] Switch  [g] Quota  [u] Switch back to personal  [a] Add  [i] Details
└  [r] Rename  [d] Remove  [q] Quit
```

### Designed to keep complexity hidden

- **Safe progressive quota visibility**: Automatically reads fresh local `agy-hud` snapshots offline (filtered by session timestamps) and remembers per-account remaining ratios + reset timestamps in `accounts.json` (0 tokens) with automatic offline reset calculation (`100% (reset)`). When official `agy` CLI is installed, press `[g]` in the TUI (non-blocking, cancellable via `Esc`) or run `agy-switch quota` to refresh the **currently active** account via official `agy usage --json` — never background-polls or cycles other accounts, and stays cleanly hidden on Desktop-only setups.
- **One-keystroke flip-back**: Run `agy-switch -` from any shell (just like `cd -` / `git checkout -`) or press `u` in the TUI to return to the previous saved account, even after reopening the TUI or renaming the account.
- **Masked by default**. The TUI shows email addresses as `al***@example.com`. Press `i` to show the selected account's full address, and `i` or Esc to hide it. Esc closes details first, then cancels a quota refresh, then quits. `list` and `current` print full addresses.
- **First sign-in**. After signing in through the official agy CLI or Antigravity App, press `s` in the open TUI. Check the suggested alias and press Enter to save. No manual refresh is needed.
- **Guided sign-in**. Press `a` to back up the current login and clear the active slot. Run `agy login` in another terminal or sign in via the App, then confirm the detected account and alias. Press Esc to cancel. If the slot is empty, the tool tries to restore the previous account. If you already signed in, it keeps that login and tells you whether to save it.
- **Switch confirmation**. Check the source and destination, for example `personal -> work`. Enter saves an unsaved login before switching. To switch without saving it, run `agy-switch use <alias> --discard-unsaved`. If the App or an idle background `agy server` is running, Enter requests a graceful restart and `s` switches without restarting; busy `agy server` sessions with active turns are never interrupted. Enter on the active account re-reads its status.
- **Alias input**. An alias that is too long or contains unsupported characters shows an error under the prompt, and Enter stays disabled until you fix it.
- **Small terminals**. The list scrolls to the selected account. Removing a backup requires `y` and leaves the active login intact. If the confirmation cannot fit, enlarge the terminal to continue or press Esc to cancel.

### Quick Start

```bash
# 1. Sign in via official "agy login" or Antigravity App, then archive your first account
agy-switch save work

# 2. Add a second account via guided official login (auto-protects & auto-detects)
agy-switch add personal

# 3. Switch interactively, flip back instantly, or target directly
agy-switch
agy-switch -
agy-switch use work --restart-app
agy-switch use work --restart-server
```

## Commands

| Command | Aliases | Description |
| :--- | :--- | :--- |
| `agy-switch` | — | Open zero-flicker interactive TUI (falls back to `list` when non-TTY) |
| `agy-switch -` | `use -` | Switch back to the previously active account instantly |
| `agy-switch use <target>` | `switch` | Switch to a saved account and verify the write (with typo suggestions) |
| `agy-switch save [alias]` | — | Snapshot active OS keyring session into OS keyring vault (smart default alias) |
| `agy-switch add [alias]` | — | Guided official login (auto-saves outgoing session, auto-detects new login, preserves new logins on cancel) |
| `agy-switch list [--json]` | `ls` | List saved accounts, active session, and remembered quotas (when present) |
| `agy-switch current [--quota] [--json]` | `whoami`, `status` | Show currently active OS keyring session, vault status, and quota |
| `agy-switch quota [--json]` | `usage` | Refresh active account's live quota via official `agy usage --json` (falls back to local cache) |
| `agy-switch rename <target> <new>` | `mv` | Rename an account alias without touching credentials |
| `agy-switch remove <target>` | `rm`, `delete` | Delete an account from OS keyring vault (confirms on TTY; keeps active login intact) |
| `agy-switch logout` | — | Clear active `gemini:antigravity` session from OS keyring |
| `agy-switch doctor [--json]` | — | Read-only audit of Node runtime, OS keyring health, vault parity, running processes (including `agy server`), and plaintext token files |

<details>
<summary><strong>Flags, environment variables &amp; development</strong></summary>

### Flags

- `-l, --lang <en|zh>`: UI language for TUI and CLI output (default: `en`; e.g. `agy-switch --lang zh`)
- `-a, --alias <name>`: Explicit alias for `save` / `add`
- `-f, --force`: Bypass running-process guard (`agy` CLI / `agy server` / `Antigravity.app`) or interactive `remove` prompt
- `--discard-unsaved`: Allow switching or logging out when the current session is unsaved
- `--restart-app`: Gracefully quit and relaunch Antigravity desktop app on macOS/Linux (closes gracefully on Windows; reopen from Start Menu)
- `--restart-server`: Gracefully restart an idle background `agy server` via official `agy server restart` (skips when active turns are running or cannot be verified)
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
- **Quota history** shows the most recent local `agy-hud` snapshot recorded for each account and the time until reset.
- **Zero-build install**:

```bash
agy plugin install https://github.com/ifelseboyxx/agy-hud
```

Then run `/hud setup` inside `agy` to activate it immediately.

## Participate

[Contributing](CONTRIBUTING.md) · [Reporting security issues](SECURITY.md)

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
