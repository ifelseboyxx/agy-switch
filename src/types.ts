export type CredentialFormat = 'go-keyring-base64' | 'raw-json' | 'opaque';

export interface DecodedCredentialSummary {
  readonly format: CredentialFormat;
  readonly email: string | null;
  readonly authMethod: string | null;
  readonly expiryMs: number | null;
  readonly hasRefreshToken: boolean;
  readonly tokenFingerprint: string;
  readonly payloadFingerprint: string;
}

export type QuotaSource = 'agy-hud' | 'agy-usage';

export interface QuotaBucketSnapshot {
  readonly id: string;
  readonly remainingFraction: number;
  readonly resetTimeIso: string | null;
  readonly resetTimeSec: number | null;
}

export interface AccountQuotaSnapshot {
  readonly capturedAt: string;
  readonly source: QuotaSource;
  readonly buckets: readonly QuotaBucketSnapshot[];
}

export interface ResolvedQuotaBucket {
  readonly id: string;
  readonly label: string;
  readonly shortLabel: string;
  readonly remainingPct: number;
  readonly pctText: string;
  readonly resetRemainingSec: number | null;
  readonly windowExpired: boolean;
}

export interface AccountRecord {
  readonly id: string;
  readonly alias: string;
  readonly email: string | null;
  readonly authMethod: string | null;
  readonly tokenFingerprint: string;
  readonly payloadFingerprint: string;
  readonly savedAt: string;
  readonly updatedAt: string;
  readonly lastSwitchedAt: string | null;
  readonly lastQuota?: AccountQuotaSnapshot | null;
}

export interface AccountIndex {
  readonly version: 1;
  readonly previousAccountId?: string | null;
  readonly activeQuotaFloorAt?: string | null;
  readonly activeSessionEpoch?: number;
  readonly accounts: readonly AccountRecord[];
}

export interface KeyringHealth {
  readonly ok: boolean;
  readonly backend: string;
  readonly detail: string;
}

export interface KeyringBackend {
  readonly platform: string;
  get(service: string, account: string): Promise<string | null>;
  set(service: string, account: string, secret: string): Promise<void>;
  delete(service: string, account: string): Promise<boolean>;
  deleteMany?(service: string, accounts: readonly string[]): Promise<void>;
  checkHealth(): Promise<KeyringHealth>;
}

export interface CommandResult {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
}

export interface CommandRunOptions {
  readonly stdin?: string;
  readonly timeoutMs?: number;
  readonly env?: NodeJS.ProcessEnv;
  readonly signal?: AbortSignal;
  readonly windowsVerbatimArguments?: boolean;
}

export type CommandRunner = (
  command: string,
  args: readonly string[],
  options?: CommandRunOptions,
) => Promise<CommandResult>;

export type AntigravityProcessKind = 'agy-cli' | 'agy-server' | 'antigravity-app';

export interface RunningProcessInfo {
  readonly pid: number;
  readonly kind: AntigravityProcessKind;
  readonly command: string;
  readonly startedAt?: string;
  readonly activeTurns?: number;
}

export interface AgyServerStatusSnapshot {
  readonly running: boolean;
  readonly pid: number | null;
  readonly activeTurns: number | null;
}

export interface CurrentStatus {
  readonly signedIn: boolean;
  readonly credential: DecodedCredentialSummary | null;
  readonly matchedAccount: AccountRecord | null;
  readonly unsaved: boolean;
  readonly tokenDrifted: boolean;
}

export interface SaveAccountOptions {
  readonly expectedPayloadFingerprint?: string;
  readonly alias?: string;
  readonly now?: () => Date;
}

export interface SaveAccountResult {
  readonly account: AccountRecord;
  readonly created: boolean;
  readonly updated: boolean;
}

export type SwitchProgressPhase =
  | 'checking'
  | 'saving-unsaved'
  | 'syncing-previous'
  | 'writing-keyring'
  | 'verifying'
  | 'restarting-app'
  | 'restarting-server';

export interface SwitchAccountOptions {
  readonly expectedActiveFingerprint?: string | null;
  readonly force?: boolean;
  readonly discardUnsaved?: boolean;
  readonly autoSaveUnsaved?: boolean;
  readonly restartApp?: boolean;
  readonly restartServer?: boolean;
  readonly now?: () => Date;
  readonly confirmProceed?: (warning: SwitchGuardPrompt) => Promise<boolean>;
  readonly onPhase?: (phase: SwitchProgressPhase, detail?: string) => void;
}

export type SwitchGuardReason = 'running-processes' | 'process-probe-failed' | 'unsaved-active';

export interface SwitchGuardPrompt {
  readonly reason: SwitchGuardReason;
  readonly message: string;
  readonly processes?: readonly RunningProcessInfo[];
  readonly activeEmail?: string | null;
}

export interface SwitchAccountResult {
  readonly target: AccountRecord;
  readonly previousAccount: AccountRecord | null;
  readonly changed: boolean;
  readonly autoSavedPrevious: boolean;
  readonly autoSavedUnsavedAccount?: AccountRecord | null;
  readonly runningProcesses: readonly RunningProcessInfo[];
  readonly appRestarted: boolean;
  readonly appRestartReason?: string;
  readonly serverRestarted: boolean;
  readonly serverRestartReason?: string;
}

export interface RenameAccountResult {
  readonly account: AccountRecord;
  readonly previousAlias: string;
}

export interface RemoveAccountResult {
  readonly removed: AccountRecord;
  readonly wasActive: boolean;
  readonly vaultDeleted: boolean;
}

export interface LogoutResult {
  readonly cleared: boolean;
  readonly autoSavedAccount: AccountRecord | null;
}

export type DoctorSeverity = 'ok' | 'warn' | 'fail';

export interface DoctorCheck {
  readonly id: string;
  readonly severity: DoctorSeverity;
  readonly summary: string;
  readonly detail?: string;
}

export interface DoctorReport {
  readonly ok: boolean;
  readonly platform: NodeJS.Platform;
  readonly nodeVersion: string;
  readonly switchHome: string;
  readonly checks: readonly DoctorCheck[];
}

export interface MacosKeyringOptions {
  readonly runCommand?: CommandRunner;
  readonly keychainPath?: string;
}

export interface LinuxKeyringOptions {
  readonly runCommand?: CommandRunner;
}

export interface WindowsKeyringOptions {
  readonly runCommand?: CommandRunner;
}

export interface PlatformKeyringOptions {
  readonly platform?: NodeJS.Platform;
  readonly runCommand?: CommandRunner;
  readonly env?: NodeJS.ProcessEnv;
}

export interface ProcessDetectorOptions {
  readonly platform?: NodeJS.Platform;
  readonly runCommand?: CommandRunner;
  readonly selfPid?: number;
  readonly timeoutMs?: number;
  readonly env?: NodeJS.ProcessEnv;
  readonly probeServerStatus?: boolean;
}

export interface RestartDesktopResult {
  readonly restarted: boolean;
  readonly reason: string;
}

export interface LinuxRelaunchResult {
  readonly ok: boolean;
  readonly error?: string;
}

export interface RestartDesktopOptions {
  readonly platform?: NodeJS.Platform;
  readonly runCommand?: CommandRunner;
  readonly waitMs?: number;
  readonly detectProcesses?: (options?: { readonly timeoutMs?: number }) => Promise<readonly RunningProcessInfo[]>;
  readonly relaunchLinuxApp?: () => Promise<LinuxRelaunchResult>;
}

export interface RestartServerResult {
  readonly restarted: boolean;
  readonly reason: string;
}

export interface RestartServerOptions {
  readonly env?: NodeJS.ProcessEnv;
  readonly platform?: NodeJS.Platform;
  readonly runCommand?: CommandRunner;
  readonly timeoutMs?: number;
}

export interface SwitcherServiceDeps {
  readonly keyring: KeyringBackend;
  readonly switchHome?: string;
  readonly vaultService?: string;
  readonly env?: NodeJS.ProcessEnv;
  readonly detectProcesses?: () => Promise<readonly RunningProcessInfo[]>;
  readonly restartDesktopApp?: (
    processes: readonly RunningProcessInfo[],
  ) => Promise<{ restarted: boolean; reason?: string }>;
  readonly restartAgyServer?: (
    processes: readonly RunningProcessInfo[],
  ) => Promise<{ restarted: boolean; reason?: string }>;
  readonly readPassiveQuota?: (minUpdatedAtMs: number | null) => AccountQuotaSnapshot | null;
  readonly fetchOfficialUsage?: (options?: { readonly signal?: AbortSignal }) => Promise<AccountQuotaSnapshot>;
  readonly isOfficialCliAvailable?: () => boolean;
}

export interface RefreshQuotaOptions {
  readonly signal?: AbortSignal;
  readonly now?: () => Date;
}

export interface ReadHudQuotaOptions {
  readonly cacheDir?: string;
  readonly env?: NodeJS.ProcessEnv;
  readonly minUpdatedAtMs?: number | null;
  readonly nowMs?: number;
}

export interface OfficialUsageOptions {
  readonly env?: NodeJS.ProcessEnv;
  readonly platform?: NodeJS.Platform;
  readonly runCommand?: CommandRunner;
  readonly timeoutMs?: number;
  readonly signal?: AbortSignal;
  readonly now?: () => Date;
}

export interface RefreshQuotaResult {
  readonly account: AccountRecord | null;
  readonly email: string | null;
  readonly tokenFingerprint?: string;
  readonly quota: AccountQuotaSnapshot;
  readonly persisted: boolean;
}

export interface ListAccountsResult {
  readonly accounts: readonly AccountRecord[];
  readonly status: CurrentStatus;
  readonly previousAccountId: string | null;
}

export interface PreparedAddSession {
  readonly previousRawSecret: string | null;
  readonly previousSummary: DecodedCredentialSummary | null;
  readonly previousAccount: AccountRecord | null;
  readonly autoSavedAccount?: AccountRecord | null;
}

export interface AccountSwitcherService {
  readonly switchHome: string;
  getCurrentStatus(): Promise<CurrentStatus>;
  listAccounts(): Promise<ListAccountsResult>;
  detectRunningProcesses(): Promise<readonly RunningProcessInfo[]>;
  probeActiveCredential(): Promise<DecodedCredentialSummary | null>;
  isOfficialQuotaCliAvailable(): boolean;
  refreshActiveQuota(options?: RefreshQuotaOptions): Promise<RefreshQuotaResult>;
  saveCurrentAccount(options?: SaveAccountOptions): Promise<SaveAccountResult>;
  switchAccount(query: string, options?: SwitchAccountOptions): Promise<SwitchAccountResult>;
  renameAccount(query: string, newAlias: string): Promise<RenameAccountResult>;
  removeAccount(query: string): Promise<RemoveAccountResult>;
  logoutActiveAccount(options?: SwitchAccountOptions): Promise<LogoutResult>;
  prepareAddAccount(options?: SwitchAccountOptions): Promise<PreparedAddSession>;
  completeAddAccount(prepared: PreparedAddSession, options?: SaveAccountOptions): Promise<SaveAccountResult>;
  rollbackAddAccount(prepared: PreparedAddSession): Promise<boolean>;
}

export interface DoctorDeps {
  readonly keyring: KeyringBackend;
  readonly switchHome?: string;
  readonly vaultService?: string;
  readonly env?: NodeJS.ProcessEnv;
  readonly platform?: NodeJS.Platform;
  readonly nodeVersion?: string;
  readonly detectProcesses?: () => Promise<readonly RunningProcessInfo[]>;
}

export type CliCommand =
  | 'tui'
  | 'list'
  | 'current'
  | 'quota'
  | 'save'
  | 'add'
  | 'use'
  | 'rename'
  | 'remove'
  | 'logout'
  | 'doctor'
  | 'help'
  | 'version';

export type CliLocale = 'en' | 'zh';

export interface ParsedCliArgs {
  readonly command: CliCommand;
  readonly positionals: readonly string[];
  readonly json: boolean;
  readonly force: boolean;
  readonly discardUnsaved: boolean;
  readonly restartApp: boolean;
  readonly restartServer: boolean;
  readonly quota: boolean;
  readonly noColor: boolean;
  readonly alias?: string;
  readonly lang?: CliLocale;
}

export interface CliRuntimeDeps {
  readonly stdin?: NodeJS.ReadableStream;
  readonly stdout?: NodeJS.WritableStream;
  readonly stderr?: NodeJS.WritableStream;
  readonly isTTY?: boolean;
  readonly env?: NodeJS.ProcessEnv;
  readonly keyring?: KeyringBackend;
  readonly service?: AccountSwitcherService;
  readonly runDoctorFn?: () => Promise<DoctorReport>;
}
