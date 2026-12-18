import { APP_NAME, APP_VERSION } from '../core/constants.ts';
import type { CliLocale, SwitchGuardPrompt } from '../types.ts';
import { GLYPH, padEndVisible } from './ui-tokens.ts';

function formatHelpRows(rows: readonly (readonly [string, string])[], colWidth: number): string[] {
  return rows.map(([left, right]) => `  ${padEndVisible(left, colWidth)}  ${right}`);
}

export interface CliMessages {
  readonly helpText: string;
  readonly noActiveSession: string;
  readonly unknownEmail: string;
  readonly currentSessionFallback: string;
  readonly noneAccount: string;
  readonly tagRefreshedOnSwitch: string;
  readonly tagVaulted: string;
  readonly labelQuota: string;
  readonly tagUnsaved: string;
  readonly saveHint: string;
  readonly emptyNoAccounts: string;
  readonly emptyActiveHint: (email: string) => string;
  readonly emptySignInHint: string;
  readonly colAlias: string;
  readonly colEmail: string;
  readonly colAuth: string;
  readonly colQuota: string;
  readonly colLastSwitched: string;
  readonly listUnsavedWarn: (email: string) => string;
  readonly saveResult: (created: boolean, identity: string) => string;
  readonly switchAlreadyUsing: (targetLabel: string, synced: boolean) => string;
  readonly switchDone: (fromLabel: string, targetLabel: string) => string;
  readonly switchAutoSavedUnsaved: (alias: string) => string;
  readonly switchAutoSyncedPrev: (alias: string) => string;
  readonly switchRestartedApp: string;
  readonly switchRestartedServer: string;
  readonly switchRunningProcs: (kinds: string, hasServer?: boolean) => string;
  readonly switchQuotaRefreshFailed: (detail: string) => string;
  readonly renameResult: (fromAlias: string, toAlias: string) => string;
  readonly removeResult: (label: string) => string;
  readonly removeKeptActive: string;
  readonly logoutNoSession: string;
  readonly logoutCleared: string;
  readonly logoutAutoSynced: (alias: string) => string;
  readonly doctorSwitchHome: (home: string) => string;
  readonly doctorSubtitle: string;
  readonly doctorHealthy: string;
  readonly doctorIssues: string;
  readonly guardPromptMessage: (prompt: SwitchGuardPrompt) => string;
  readonly promptContinueAnyway: string;
  readonly spinnerFetchingQuota: string;
  readonly errNoActiveSessionQuota: string;
  readonly errNoAgyCliQuota: string;
  readonly errMissingTargetUse: string;
  readonly errUsageRename: string;
  readonly errUsageRemove: string;
  readonly errRemoveJsonRequiresForce: string;
  readonly promptSaveUnsavedSwitch: (email: string) => string;
  readonly promptDiscardUnsavedSwitch: string;
  readonly switchCancelled: string;
  readonly promptConfirmRemove: (label: string) => string;
  readonly removalCancelled: string;
  readonly errAddRequiresTty: string;
  readonly addAutoSaved: (alias: string) => string;
  readonly addBackedUp: (alias: string) => string;
  readonly addTitle: string;
  readonly addSubtitle: string;
  readonly addInstruction: string;
  readonly addWaitingSpinner: string;
  readonly addSameAccountSpinner: (email: string) => string;
  readonly addCancelledRestored: string;
  readonly addCancelledUnsaved: string;
  readonly addRestoreUnconfirmed: string;
  readonly addCancelled: string;
  readonly addDetected: (email: string) => string;
  readonly addAliasPrompt: (suggested: string) => string;
}

const EN_USAGE_ROWS: readonly (readonly [string, string])[] = [
  [APP_NAME, 'Open interactive TUI picker (TTY) or list accounts'],
  [`${APP_NAME} -`, 'Switch back to the previous account instantly'],
  [`${APP_NAME} use <target> [flags]`, 'Switch active OS keyring credential to a saved account'],
  [`${APP_NAME} save [alias]`, 'Snapshot active session into OS keyring vault'],
  [`${APP_NAME} add [alias]`, 'Guided official login (auto-protects & auto-detects)'],
  [`${APP_NAME} list [--json]`, 'List saved accounts and active status'],
  [`${APP_NAME} current [--quota]`, 'Show active Antigravity session, vault & quota status'],
  [`${APP_NAME} quota [--json]`, 'Refresh active account quota via official agy usage'],
  [`${APP_NAME} rename <target> <alias>`, 'Rename a saved account alias'],
  [`${APP_NAME} remove <target>`, 'Remove an account from OS keyring vault (keeps login)'],
  [`${APP_NAME} logout [flags]`, 'Clear active Antigravity session from OS keyring'],
  [`${APP_NAME} doctor [--json]`, 'Audit keyring health, vault parity, and disk hygiene'],
];

const EN_FLAG_ROWS: readonly (readonly [string, string])[] = [
  ['-l, --lang <en|zh>', 'UI language (default: en)'],
  ['-a, --alias <name>', 'Alias for save/add'],
  ['-f, --force', 'Bypass running-process guard (or remove prompt)'],
  ['    --discard-unsaved', 'Allow switching/logging out without saving an unsaved session'],
  ['    --restart-app', 'Gracefully quit & relaunch Antigravity desktop app (macOS/Linux; close-only on Windows)'],
  ['    --restart-server', 'Gracefully restart idle background agy server via official "agy server restart"'],
  ['    --quota', 'Refresh live active-account quota via official agy usage (current/use)'],
  ['    --json', 'Emit machine-readable JSON (never includes secrets)'],
  ['    --no-color', 'Disable ANSI colors and animations'],
  ['-h, --help', 'Show this help message'],
  ['-v, --version', 'Print version'],
];

const ZH_USAGE_ROWS: readonly (readonly [string, string])[] = [
  [APP_NAME, '打开交互式 TUI 面板（非 TTY 自动回退为 list）'],
  [`${APP_NAME} -`, '一键切回上一个活跃账号'],
  [`${APP_NAME} use <目标> [参数]`, '切换至已保存账号并回读校验'],
  [`${APP_NAME} save [别名]`, '将当前活跃会话快照存入系统钥匙串 Vault'],
  [`${APP_NAME} add [别名]`, '引导式官方登录（自动保护旧号并自动侦测）'],
  [`${APP_NAME} list [--json]`, '列出已保存账号与当前活跃状态'],
  [`${APP_NAME} current [--quota]`, '查看当前活跃会话、Vault 状态与额度'],
  [`${APP_NAME} quota [--json]`, '通过官方 agy usage 刷新当前账号实时额度'],
  [`${APP_NAME} rename <目标> <新别名>`, '重命名已保存账号别名'],
  [`${APP_NAME} remove <目标>`, '从系统钥匙串 Vault 删除账号（保留当前登录态）'],
  [`${APP_NAME} logout [参数]`, '清空系统钥匙串中的当前活跃会话'],
  [`${APP_NAME} doctor [--json]`, '只读体检系统钥匙串健康度、Vault 一致性与磁盘卫生'],
];

const ZH_FLAG_ROWS: readonly (readonly [string, string])[] = [
  ['-l, --lang <en|zh>', '界面语言（默认 en；传入 zh 开启中文界面）'],
  ['-a, --alias <名称>', '为 save/add 指定别名'],
  ['-f, --force', '忽略运行中进程提醒（或跳过 remove 交互确认）'],
  ['    --discard-unsaved', '允许在当前会话未保存时直接切换或登出'],
  ['    --restart-app', '切换后优雅重启 Antigravity 桌面端（macOS/Linux 自动重启，Windows 仅优雅关闭）'],
  ['    --restart-server', '切换后通过官方 "agy server restart" 优雅重启空闲的后台 agy server'],
  ['    --quota', '在 current/use 时通过官方 agy usage 刷新实时额度'],
  ['    --json', '输出结构化 JSON（永不含敏感凭据）'],
  ['    --no-color', '关闭 ANSI 颜色与动效'],
  ['-h, --help', '显示帮助信息'],
  ['-v, --version', '显示版本号'],
];

const EN_CLI: CliMessages = {
  helpText: [
    `${GLYPH.brand} ${APP_NAME} v${APP_VERSION} - Zero-network OS-keyring account switcher for Google Antigravity`,
    'Press [g] in the picker to refresh quota online via official agy usage. No automatic checks.',
    '',
    'Usage:',
    ...formatHelpRows(EN_USAGE_ROWS, 33),
    '',
    'Flags:',
    ...formatHelpRows(EN_FLAG_ROWS, 21),
    '',
  ].join('\n'),
  noActiveSession: 'No active Antigravity session in OS keyring.',
  unknownEmail: '(unknown email)',
  currentSessionFallback: 'current session',
  noneAccount: 'none',
  tagRefreshedOnSwitch: ` ${GLYPH.dot} refreshed (auto-syncs on switch)`,
  tagVaulted: ` ${GLYPH.dot} vaulted`,
  labelQuota: 'Quota',
  tagUnsaved: 'Unsaved',
  saveHint: `  Run "${APP_NAME} save" to archive this session in OS keyring vault.`,
  emptyNoAccounts: 'No saved accounts in OS keyring vault yet.',
  emptyActiveHint: (email) => `Active session detected (${email}). Run "${APP_NAME} save" to archive it.`,
  emptySignInHint: `Sign in via official agy or Antigravity first, then run "${APP_NAME} save".`,
  colAlias: 'ALIAS',
  colEmail: 'EMAIL',
  colAuth: 'AUTH',
  colQuota: 'QUOTA',
  colLastSwitched: 'LAST SWITCHED',
  listUnsavedWarn: (email) => `Active session (${email}) is not saved yet. Run "${APP_NAME} save".`,
  saveResult: (created, identity) => `${created ? 'Saved' : 'Updated'} ${identity} in OS keyring vault.`,
  switchAlreadyUsing: (targetLabel, synced) =>
    `Already using ${targetLabel}${synced ? ' (synced refreshed token to vault)' : ''}.`,
  switchDone: (fromLabel, targetLabel) => `Switched ${fromLabel} ${GLYPH.arrow} ${targetLabel}`,
  switchAutoSavedUnsaved: (alias) => `  Auto-saved previous unsaved session as "${alias}" in OS keyring vault.`,
  switchAutoSyncedPrev: (alias) => `  Auto-synced refreshed token for "${alias}" before switching.`,
  switchRestartedApp: '  Gracefully restarted Antigravity desktop app.',
  switchRestartedServer: '  Gracefully restarted background agy server.',
  switchRunningProcs: (kinds, hasServer = false) =>
    hasServer
      ? `Running processes detected (${kinds}); restart active sessions and stop or restart background "agy server" ("agy server stop" / "agy server restart") to pick up the new account.`
      : `Running processes detected (${kinds}); restart active sessions to pick up the new account.`,
  switchQuotaRefreshFailed: (detail) => `Switch succeeded, but live quota refresh failed: ${detail}`,
  renameResult: (fromAlias, toAlias) => `Renamed "${fromAlias}" ${GLYPH.arrow} "${toAlias}".`,
  removeResult: (label) => `Removed ${label} from OS keyring vault.`,
  removeKeptActive: `  Active OS keyring session was left intact; run "${APP_NAME} logout" to sign out too.`,
  logoutNoSession: 'No active session to clear.',
  logoutCleared: 'Cleared active Antigravity session from OS keyring.',
  logoutAutoSynced: (alias) => `  Auto-synced refreshed token for "${alias}" before clearing.`,
  doctorSwitchHome: (home) => `Switch home: ${home}`,
  doctorSubtitle: `Zero-Network ${GLYPH.dot} OS Keyring Security Audit`,
  doctorHealthy: 'Status: healthy',
  doctorIssues: 'Status: issues detected',
  guardPromptMessage: (prompt) => prompt.message,
  promptContinueAnyway: 'Continue anyway?',
  spinnerFetchingQuota: 'Fetching active account quota via official agy usage...',
  errNoActiveSessionQuota: 'No active Antigravity session in OS keyring. Sign in first before checking quota.',
  errNoAgyCliQuota:
    'Official "agy" CLI was not found on PATH and no cached quota is available. Install agy CLI for live quota checks, or view quota in Antigravity App.',
  errMissingTargetUse: `Missing target account. Usage: ${APP_NAME} use <alias|email|->`,
  errUsageRename: `Usage: ${APP_NAME} rename <target> <new-alias>`,
  errUsageRemove: `Usage: ${APP_NAME} remove <alias|email>`,
  errRemoveJsonRequiresForce: `Refusing non-interactive JSON removal on TTY without --force. Re-run with "${APP_NAME} remove <target> --json --force".`,
  promptSaveUnsavedSwitch: (email) =>
    `Active session <${email}> is not saved yet. Save it to OS keyring vault and switch?`,
  promptDiscardUnsavedSwitch: 'Discard unsaved session and continue switching?',
  switchCancelled: 'Switch cancelled.',
  promptConfirmRemove: (label) => `Remove "${label}" from OS keyring vault? (active login stays intact)`,
  removalCancelled: 'Removal cancelled.',
  errAddRequiresTty: `The "add" command requires an interactive terminal. Use "${APP_NAME} logout" + official sign-in + "${APP_NAME} save" in scripts.`,
  addAutoSaved: (alias) => `Auto-saved current session as "${alias}" before clearing active slot.`,
  addBackedUp: (alias) => `Backed up "${alias}" safely in OS keyring vault.`,
  addTitle: 'Guided Add',
  addSubtitle: '(100% official login · auto-detecting)',
  addInstruction: '  Run "agy login" in another terminal or sign in via the Antigravity App.',
  addWaitingSpinner: 'Waiting for official sign-in in OS keyring (Esc / Ctrl+C to cancel)...',
  addSameAccountSpinner: (email) =>
    `Detected same account (${email}) — sign in with a different Google account (Esc / Ctrl+C to cancel)...`,
  addCancelledRestored: 'Cancelled. Restored previous active account.',
  addCancelledUnsaved: `Cancelled. Kept the new login. It is not saved yet. Run "${APP_NAME} save" to save it.`,
  addRestoreUnconfirmed: `Cancelled. Could not confirm whether the previous account was restored. Run "${APP_NAME} current" to check.`,
  addCancelled: 'Cancelled.',
  addDetected: (email) => `Detected ${email} in OS keyring.`,
  addAliasPrompt: (suggested) => `Alias [${suggested}]: `,
};

const ZH_CLI: CliMessages = {
  helpText: [
    `${GLYPH.brand} ${APP_NAME} v${APP_VERSION} - 零网络请求、基于系统原生钥匙串的 Google Antigravity 多账号切换工具`,
    '在交互界面按 [g] 由官方 agy usage 联网查询当前账号额度。不会自动查询。',
    '',
    '用法:',
    ...formatHelpRows(ZH_USAGE_ROWS, 33),
    '',
    '参数:',
    ...formatHelpRows(ZH_FLAG_ROWS, 21),
    '',
  ].join('\n'),
  noActiveSession: '系统钥匙串中暂无活跃 Antigravity 会话。',
  unknownEmail: '(未知邮箱)',
  currentSessionFallback: '当前会话',
  noneAccount: '无',
  tagRefreshedOnSwitch: ` ${GLYPH.dot} 已刷新（切号自动同步）`,
  tagVaulted: ` ${GLYPH.dot} 已保存`,
  labelQuota: '额度',
  tagUnsaved: '未保存',
  saveHint: `  运行 "${APP_NAME} save" 将当前会话归档至系统钥匙串 Vault。`,
  emptyNoAccounts: '系统钥匙串 Vault 中暂无已保存账号。',
  emptyActiveHint: (email) => `检测到活跃会话（${email}），运行 "${APP_NAME} save" 即可归档保存。`,
  emptySignInHint: `请先在官方 agy 或 Antigravity 登录，再运行 "${APP_NAME} save"。`,
  colAlias: '别名',
  colEmail: '邮箱',
  colAuth: '认证方式',
  colQuota: '额度',
  colLastSwitched: '上次切换',
  listUnsavedWarn: (email) => `当前活跃会话（${email}）尚未保存，请运行 "${APP_NAME} save"。`,
  saveResult: (created, identity) => `${created ? '已保存' : '已更新'} ${identity} 至系统钥匙串 Vault。`,
  switchAlreadyUsing: (targetLabel, synced) =>
    `当前已在使用 ${targetLabel}${synced ? '（已同步刷新后的 Token 至 Vault）' : ''}。`,
  switchDone: (fromLabel, targetLabel) => `已切换 ${fromLabel} ${GLYPH.arrow} ${targetLabel}`,
  switchAutoSavedUnsaved: (alias) => `  切换前已自动将未保存会话归档为 "${alias}"。`,
  switchAutoSyncedPrev: (alias) => `  切换前已自动同步 "${alias}" 刷新后的 Token。`,
  switchRestartedApp: '  已优雅重启 Antigravity 桌面端。',
  switchRestartedServer: '  已优雅重启后台 agy server。',
  switchRunningProcs: (kinds, hasServer = false) =>
    hasServer
      ? `检测到正在运行的进程（${kinds}），请重启对应会话并执行 "agy server stop" 或 "agy server restart" 以加载新账号。`
      : `检测到正在运行的进程（${kinds}），请重启对应会话以加载新账号。`,
  switchQuotaRefreshFailed: (detail) => `账号切换已生效，但实时额度刷新失败：${detail}`,
  renameResult: (fromAlias, toAlias) => `已重命名 "${fromAlias}" ${GLYPH.arrow} "${toAlias}"。`,
  removeResult: (label) => `已从系统钥匙串 Vault 删除 ${label}。`,
  removeKeptActive: `  当前系统钥匙串登录态保持不变；如需登出请运行 "${APP_NAME} logout"。`,
  logoutNoSession: '当前没有可清空的活跃会话。',
  logoutCleared: '已清空系统钥匙串中的活跃 Antigravity 会话。',
  logoutAutoSynced: (alias) => `  清空前已自动同步 "${alias}" 刷新后的 Token。`,
  doctorSwitchHome: (home) => `配置目录: ${home}`,
  doctorSubtitle: `零网络请求 ${GLYPH.dot} 系统原生钥匙串安全体检`,
  doctorHealthy: '状态: 健康',
  doctorIssues: '状态: 发现异常',
  guardPromptMessage: (prompt) => {
    if (prompt.reason === 'unsaved-active') {
      const email = prompt.activeEmail ?? '当前会话';
      return `当前活跃会话 <${email}> 尚未保存到系统钥匙串 Vault。`;
    }
    if (prompt.reason === 'process-probe-failed') {
      return '无法探测当前是否有正在运行的 Antigravity 进程，继续操作可能影响活跃会话。';
    }
    const procs = prompt.processes ?? [];
    const kinds = [...new Set(procs.map((p) => p.kind))];
    const label = kinds.length > 0 ? kinds.join(', ') : 'Antigravity';
    if (procs.some((p) => p.kind === 'agy-server')) {
      const activeTurns = procs.reduce(
        (sum, p) =>
          sum + (p.kind === 'agy-server' && p.activeTurns !== undefined && p.activeTurns > 0 ? p.activeTurns : 0),
        0,
      );
      const turnsNote = activeTurns > 0 ? `（当前有 ${activeTurns} 个活跃轮次）` : '';
      return `检测到正在运行的进程（${label}，含后台 agy server）${turnsNote}，切号后需执行 "agy server stop" / "agy server restart" 并重启活跃会话才能生效。`;
    }
    return `检测到正在运行的进程（${label}），切号后需重启对应会话才能生效。`;
  },
  promptContinueAnyway: '仍要继续吗？',
  spinnerFetchingQuota: '正在通过官方 agy usage 查询当前账号额度...',
  errNoActiveSessionQuota: '系统钥匙串中暂无活跃 Antigravity 会话，请先登录后再查询额度。',
  errNoAgyCliQuota:
    'PATH 中未找到官方 "agy" CLI 且无本地缓存额度。请安装 agy CLI 实时查询，或在 Antigravity App 中查看。',
  errMissingTargetUse: `缺少目标账号。用法: ${APP_NAME} use <别名|邮箱|->`,
  errUsageRename: `用法: ${APP_NAME} rename <目标> <新别名>`,
  errUsageRemove: `用法: ${APP_NAME} remove <别名|邮箱>`,
  errRemoveJsonRequiresForce: `在交互终端使用 remove --json 时必须显式传入 --force，请执行 "${APP_NAME} remove <目标> --json --force"。`,
  promptSaveUnsavedSwitch: (email) => `当前活跃会话 <${email}> 尚未保存，是否存入系统钥匙串 Vault 并切换？`,
  promptDiscardUnsavedSwitch: '放弃未保存会话并继续切换？',
  switchCancelled: '已取消切换。',
  promptConfirmRemove: (label) => `确认从系统钥匙串 Vault 删除 "${label}"？（当前活跃登录态保持不变）`,
  removalCancelled: '已取消删除。',
  errAddRequiresTty: `"add" 命令需要交互式终端；脚本场景请使用 "${APP_NAME} logout" + 官方登录 + "${APP_NAME} save"。`,
  addAutoSaved: (alias) => `清空活跃槽前已自动将当前会话保存为 "${alias}"。`,
  addBackedUp: (alias) => `已将 "${alias}" 安全备份在系统钥匙串 Vault 中。`,
  addTitle: '引导式添加账号',
  addSubtitle: '（100% 官方登录 · 自动侦测）',
  addInstruction: '  请在另一个终端运行 "agy login"，或在 Antigravity App 登录。',
  addWaitingSpinner: '正在等待系统钥匙串出现官方登录会话（Esc / Ctrl+C 取消）...',
  addSameAccountSpinner: (email) => `检测到同一账号（${email}）— 请改用其他 Google 账号登录（Esc / Ctrl+C 取消）...`,
  addCancelledRestored: '已取消，已恢复原活跃账号。',
  addCancelledUnsaved: `已取消添加。新登录的会话已保留，尚未保存。请运行 "${APP_NAME} save" 保存。`,
  addRestoreUnconfirmed: `已取消添加。无法确认原账号是否恢复，请运行 "${APP_NAME} current" 核对。`,
  addCancelled: '已取消。',
  addDetected: (email) => `已在系统钥匙串中检测到 ${email}。`,
  addAliasPrompt: (suggested) => `别名 [${suggested}]: `,
};

const CLI_MESSAGES: Readonly<Record<CliLocale, CliMessages>> = {
  en: EN_CLI,
  zh: ZH_CLI,
};

export function getCliMessages(locale: CliLocale = 'en'): CliMessages {
  return CLI_MESSAGES[locale];
}
