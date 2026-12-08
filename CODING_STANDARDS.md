# Coding Standards

Review-stage judgement standards for `agy-switch` (complementing `pnpm verify`).

## Security & Privacy Boundaries

- **Zero-network invariant**: Production code under `src/` must never import network modules (`node:http`, `node:https`, `node:net`, `node:tls`, `node:dns`), invoke `fetch()`, embed OAuth client secrets, or call remote APIs. Enforced statically by `scripts/validate-security.mts`.
- **Zero-secret disk & stdout invariant**: Never write raw OAuth tokens, refresh tokens, or `go-keyring-base64:` strings to `accounts.json`, logs, stdout, or stderr. Only pass secrets to OS credential tools over `stdin`, never in process `argv`.
- **Positive controls on blocking tests**: Every test asserting a security refusal (symlink rejection, unsaved-session block, process guard block, identity mismatch, chunk tampering, static security fence) must verify a passing baseline control before exercising the attack or failure vector.
- **Symlink-refusing filesystem boundaries**: Use `lstatIfPresentSync` and `O_NOFOLLOW` for `~/.gemini/agy-switch`, `accounts.json`, and `.lock` files. Never follow symlinks on write or lock acquisition.

## Process & Keyring Safety

- **No force kills**: Never invoke `SIGKILL`, `pkill -9`, or `taskkill /F`. Desktop restarts (`--restart-app`) must use graceful quit + bounded wait only.
- **macOS Keychain contract**: Always delete existing generic password entries before adding via `/usr/bin/security -i` stdin; never pass `-U` or put secrets in CLI arguments.
- **Outgoing token preservation**: Switching away from a matched account must verify identity and sync any refreshed token back to its vault slot before modifying the active keyring entry, and attempt rollback if write verification fails.

## Test Hygiene & Portability

- **One behavior per `it`**: Keep unit tests (`src/**/__tests__/*.test.ts`) focused and hermetic with `MemoryKeyring` and temporary directories cleaned in `try/finally`.
- **No host keyring mutation in tests**: Tests must never read or mutate the developer's login keychain. Live macOS Keychain integration tests must create a disposable temporary keychain via `AGY_SWITCH_MACOS_KEYCHAIN` and remove it in `finally`.
- **Zero pictographic emoji**: Enforced across all source, script, test, and documentation files by `scripts/validate-no-emoji.mts`.
