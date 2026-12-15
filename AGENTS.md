# AGENTS.md

Repository guidance for automated agents working in `agy-switch`.

## Commands

- `pnpm check:fast` — run `oxlint`, `oxfmt --check`, `tsc --noEmit`, and `scripts/validate-all.mts`
- `pnpm verify` — full release-grade check (lint, format, typecheck, validate, build, test; warnings fail)
- `pnpm verify:fix` — format and run `pnpm verify`
- `pnpm build` — bundle standalone `dist/cli.mjs`, `dist/index.mjs`, and `.d.mts` declarations
- `pnpm formula:sync` — sync `Formula/agy-switch.rb` version and SHA-256 with `package.json` and `dist/cli.mjs`
- `pnpm dist:check` — verify `dist/` freshness, `.d.mts` compilation, executable bits, and `Formula/agy-switch.rb` parity
- `pnpm release <prepare|tag|notes>` — prepare a release branch, run tag gates, or extract validated GitHub Release notes from `CHANGELOG.md`

## Non-Negotiable Invariants

1. Zero runtime dependencies (`dependencies`, `optionalDependencies`, and `peerDependencies` must remain empty in `package.json`).
2. Zero network modules, zero `fetch()`, zero OAuth client secrets, zero `SIGKILL` in `src/`.
3. Never write raw credentials to disk or stdout; never pass secrets in subprocess `argv`.
4. Keep every source file `<= 500` lines and free of pictographic emoji.
5. Never touch the host user's real OS login keychain in tests; use `MemoryKeyring` or an isolated temporary keychain via `AGY_SWITCH_MACOS_KEYCHAIN`.
