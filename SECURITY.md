# Reporting a security issue

If a bug could expose a session, overwrite another account or bypass a credential check, please keep the details private.

Open the repository's **Security** tab and choose **Report a vulnerability** if available. If that option is missing, open a public issue asking the maintainer for a private contact channel. Leave the technical details out of that issue.

In the private report, include the affected version, OS, Node.js version, expected behavior and observed outcome. A small reproduction using `createMemoryKeyring()` and invented account names is ideal.

Omit real credentials, keyring exports, `accounts.json` and unredacted logs or screenshots. Aliases, email addresses and local paths can identify you.
