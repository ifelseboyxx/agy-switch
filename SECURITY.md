# Security

## Reporting a security issue

If a bug could expose a session, overwrite another account or bypass a credential check, please keep the details private.

Open the repository's **Security** tab and choose **Report a vulnerability** if available. If that option is missing, open a public issue asking the maintainer for a private contact channel. Leave the technical details out of that issue.

In the private report, include the affected version, OS, Node.js version, expected behavior and observed outcome. A small reproduction using `createMemoryKeyring()` and invented account names is ideal.

Omit real credentials, keyring exports, `accounts.json` and unredacted logs or screenshots. Aliases, email addresses and local paths can identify you.

## Local trust model

`agy-switch` makes no network requests of its own and has no runtime dependencies. Credentials stay in the OS keyring and reach keyring helpers over stdin only. These properties rest on the following trust boundaries.

**Trusted**

- Your user account and every process running under it. Same-user malware can read the keyring and the official client's auth state, and nothing in `agy-switch` prevents that.
- The official Antigravity client. A manual quota refresh runs `agy usage`, and that process contacts Google.
- The maintainer's GitHub account, which publishes releases, `SHA256SUMS.txt`, the Homebrew formula and the npm package. The checksum is published next to the asset, so it detects corruption, not a compromised account.

**Helper programs**

| Helper | Used for | How it is located |
| :--- | :--- | :--- |
| `/usr/bin/security` | macOS keyring | Fixed absolute path |
| `secret-tool` | Linux keyring | System directories, then absolute `PATH` entries |
| `powershell.exe` | Windows keyring | `%SystemRoot%\System32\WindowsPowerShell\v1.0` (`C:\Windows` unless `SystemRoot` is `<drive>:\Windows`), then absolute `PATH` entries |
| `ps`, `tasklist` | Process detection | System directories, then absolute `PATH` entries |
| `osascript`, `open`, `taskkill`, `antigravity` | Desktop app restart | System directories, then absolute `PATH` entries |
| `agy` | Quota refresh | Absolute `PATH` entries in order, then `~/.local/bin` when `HOME` is absolute |

Relative and empty `PATH` entries are skipped. On Windows an entry must start with a drive (`C:\`) or be a UNC path (`\\server\share`); root-relative (`\tools`) and drive-relative (`D:tools`) entries count as relative. As a result, running `agy-switch` from an untrusted working directory cannot substitute a helper. An absolute `PATH` directory that another user can write to is still trusted. `agy-switch doctor` prints the resolved path of each helper and warns when `PATH` contains relative entries.

**macOS keyring write window**

`security add-generic-password -U` updates an item in place but keeps its existing access control list. Antigravity creates the active login entry, and how its access control list treats an in-place update cannot be tested without the real login keychain, which the test suite never touches. `agy-switch` therefore deletes the entry and adds the new one. If the process is killed between the two steps, that one slot is empty. A second copy exists in each case:

- During a switch the outgoing login is already verified in the vault, unless you chose to discard an unsaved login, and the target login is still in the vault. Rerun `agy-switch use <alias>`.
- During `save` the active login is unchanged. Rerun `agy-switch save`.

**What `pnpm validate` proves**

The static fence parses `src/` and the shipped `dist/cli.mjs` and `dist/index.mjs`. It allows a fixed list of Node builtins, rejects `dependencies`, `optionalDependencies` and `peerDependencies` in `package.json`, and bans `fetch`, `WebSocket`, `eval`, the `Function` constructor, native binding loaders and `globalThis`. It catches an accidental network import. It does not prove the absence of deliberately obfuscated code. That assurance comes from the zero-dependency single-file build and from CI rebuilding `dist/` from `src/` and comparing the result. Scripts under `scripts/` are out of scope because installers and release tooling need the network.
