# Architecture

`agy-switch` is a zero-runtime-dependency TypeScript CLI built around strict unidirectional layers and a static zero-network security fence.

## Layer Boundaries

```text
src/types.ts                  (pure type contracts, zero runtime imports)
    ^
src/core/                     (constants, guards, atomic fs + lock, paths, trusted executable & official agy lookup, offline token codec, command runner)
    ^
    +--- src/keyring/         (OS keyring adapters: macOS security -i, Linux secret-tool, Windows advapi32, chunked vault, memory mock)
    +--- src/quota/           (offline quota reset math, passive agy-hud snapshot reader, on-demand official agy usage runner)
    +--- src/store/           (sanitized accounts.json persistence, quota memory & secret-leak guard)
    +--- src/process/         (running agy CLI / agy server / Antigravity.app detector, cli-server.json PID correlation, optional agy server status probe & graceful desktop/server restart)
    ^
src/service/                  (account switcher orchestration, guided add flow, quota sync guards, doctor diagnostics)
    ^
src/cli/                      (argv parser, UI tokens, quota formatters, synchronized motion engine, zero-flicker TUI, CLI runner)
    ^
src/cli-entry.ts, src/index.ts
```

Every layer edge is statically verified by `scripts/validate-security.mts` using `oxc-parser`.

## Host Keyring Contract

Antigravity App 2.0+, Antigravity CLI (`agy`), and modern IDE extensions share one OS keyring slot:

- **macOS**: Keychain generic password `service = "gemini"`, `account = "antigravity"`, payload formatted as `go-keyring-base64:<base64(json)>`. Because official `agy` (`go-keyring`) writes via `/usr/bin/security` with `apple-tool:` partition and empty `ChangeACL`, `agy-switch` deletes before adding via `/usr/bin/security -i` over stdin (no `-U`, no argv secret exposure).
- **Linux**: FreeDesktop Secret Service via `secret-tool` (`service=gemini`, `username=antigravity`), writing to `--collection=login` over stdin with fallback to the default collection.
- **Windows**: Windows Credential Manager generic credential `TargetName = "gemini:antigravity"`, `UserName = "antigravity"`, raw UTF-8 JSON bytes accessed via PowerShell `advapi32.dll` P/Invoke over stdin.

Antigravity CLI 1.6.0+ can also run a shared background `agy server` daemon whose PID is recorded in `~/.gemini/antigravity-cli/daemon/cli-server.json` and which syncs `~/.gemini/antigravity-cli/antigravity-oauth-token` from OS keyring on startup/restart. `agy-switch` classifies `agy server` separately from foreground `agy` CLI invocations, optionally queries `agy server status` for active turn counts when a server is detected, supports graceful idle-only restarts via official `agy server restart` (`--restart-server` and TUI confirmation, skipping fail-closed when active turns are running or unverified), and audits `~/.gemini/antigravity-cli/antigravity-oauth-token` offline in `doctor` without mutating it.

## Vault Storage Contract

- Vault items live in the same OS keyring under `service = "agy-switch-vault"` keyed by stable `AccountRecord.id` (`email:<normalized>` or `fp:<sha256-16>`).
- Payloads larger than `3400` bytes are transparently base64-chunked across two-generation keys `<id>#g.<gen>.0..N` (with legacy `<id>#chunk.0..N` read compatibility) and a SHA-256 verified manifest at `<id>`.
- Local disk (`~/.gemini/agy-switch/accounts.json`) stores only sanitized metadata (aliases, offline-decoded emails, SHA-256 fingerprints, optional non-sensitive `lastQuota` ratios/reset timestamps, and `activeQuotaFloorAt` attribution boundary) under exclusive `.lock` coordination and atomic `0600` rename, guarded by a regex assertion preventing accidental secret serialization.

## Session changes

The CLI and TUI resolve confirmed accounts to stable IDs. Guided sign-in and unsaved-session prompts carry the fingerprint of the credential shown to the user. A changed fingerprint invalidates that decision.

The service checks the stored identity and both fingerprints before activating a backup or replacing it with a refreshed session. It reads back a new backup before updating the index. Before replacing or clearing a saved login, it compares the outgoing credential with its backup. It then rereads the active slot. The file lock coordinates switchers using the same home. Official clients write independently, so the final read and the OS write are separate operations. A switch verifies the new credential by reading it back and attempts to restore the old slot on failure. Rollback checks for a different login before restoring the old slot.

A chunked write stages the inactive generation before publishing its manifest. If publishing reports an error, the writer discards the staged generation only when a read confirms that the previous manifest is still in place. Removal checks both generations and the legacy keys, including sparse chunks left after a failed cleanup. Windows batches obsolete chunk deletion into one PowerShell invocation.
