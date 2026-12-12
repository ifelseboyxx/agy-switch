# Contributing to agy-switch

For a security issue, follow [the private reporting guide](SECURITY.md). For a bug report, include the OS, Node.js version, CLI version and a minimal example with invented account names.

## Local development

Use Node.js `^22.20.0 || >=24.0.0` and the pnpm version pinned in `package.json`. From the repository root, run the following commands.

```sh
pnpm install --frozen-lockfile
pnpm check:fast
node --test src/service/__tests__/outgoing-session.test.ts
```

Read [the architecture](docs/architecture.md) and [coding standards](CODING_STANDARDS.md) before changing credential handling. Keep runtime dependencies at zero. Use `createMemoryKeyring()` with a temporary switch home and synthetic data. A macOS integration test must target a disposable keychain through `AGY_SWITCH_MACOS_KEYCHAIN`. Never run tests against a personal login keychain.

## Before a pull request

- Reproduce the bug with a test. Put unit tests in the module's `__tests__/` directory and cross-module tests in `tests/`.
- Update both READMEs and both locales for user-facing changes.
- If build output changes, run `pnpm build` and `pnpm formula:sync`. Include the generated `dist/` files and Formula checksum in the same change.
- Run `pnpm verify` and `pnpm dist:check`. Summarize the observable change and any platform checks that used a simulated backend.
