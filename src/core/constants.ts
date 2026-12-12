export const APP_NAME = 'agy-switch';
export const APP_VERSION = '0.2.0';

export const ANTIGRAVITY_KEYRING_SERVICE = 'gemini';
export const ANTIGRAVITY_KEYRING_ACCOUNT = 'antigravity';
export const WINDOWS_ANTIGRAVITY_TARGET: string = `${ANTIGRAVITY_KEYRING_SERVICE}:${ANTIGRAVITY_KEYRING_ACCOUNT}`;

export const VAULT_KEYRING_SERVICE = 'agy-switch-vault';
export const GO_KEYRING_BASE64_PREFIX = 'go-keyring-base64:';
export const CHUNK_MANIFEST_PREFIX = 'agy-switch-chunked-v1:';
export const CHUNK_MANIFEST_V2_PREFIX = 'agy-switch-chunked-v2:';

export const MAX_SINGLE_KEYRING_ITEM_BYTES = 3400;
export const MAX_VAULT_CHUNKS = 32;
export const KEYRING_COMMAND_TIMEOUT_MS = 8000;
export const COMMAND_TERMINATION_GRACE_MS = 500;
export const MAX_COMMAND_OUTPUT_BYTES: number = 4 * 1024 * 1024;
export const FILE_LOCK_TIMEOUT_MS = 5000;
export const FILE_LOCK_STALE_MS = 30_000;
export const MAX_LOCK_FILE_BYTES = 512;
export const MAX_INDEX_BYTES: number = 1024 * 1024;
export const MAX_ALIAS_LENGTH = 64;
