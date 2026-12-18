import type { CliLocale, RunningProcessInfo, SwitchProgressPhase } from '../types.ts';
import { GLYPH } from './ui-tokens.ts';

const VALID_EN_TAGS: ReadonlySet<string> = new Set(['en', 'en-us', 'en-gb']);
const VALID_ZH_TAGS: ReadonlySet<string> = new Set(['zh', 'zh-cn', 'zh-hans', 'zh-hant', 'zh-tw', 'zh-hk']);

export function normalizeCliLocale(raw: string | undefined): CliLocale | null {
  if (raw === undefined) return null;
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/\.(utf-?8)$/i, '')
    .replaceAll('_', '-');
  if (VALID_EN_TAGS.has(cleaned)) return 'en';
  if (VALID_ZH_TAGS.has(cleaned)) return 'zh';
  return null;
}

export function resolveCliLocale(flagLang: CliLocale | undefined): CliLocale {
  return flagLang ?? 'en';
}

export function formatAppRestartReason(
  reason: string,
  processes: readonly RunningProcessInfo[],
  locale: CliLocale,
): string {
  if (locale === 'en') return reason;
  if (!processes.some((p) => p.kind === 'antigravity-app')) {
    return '未检测到正在运行的 Antigravity 桌面端，请手动打开。';
  }
  return `请手动重启桌面端。系统提示：${reason}`;
}

export function formatServerRestartReason(
  reason: string,
  processes: readonly RunningProcessInfo[],
  locale: CliLocale,
): string {
  if (locale === 'en') return reason;
  if (reason === 'No running background agy server detected.' || reason === 'Background agy server is not running.') {
    return '未检测到正在运行的后台 agy server。';
  }
  if (reason.startsWith('Could not verify whether background agy server has active turns')) {
    return '无法确认后台 agy server 是否有活跃轮次，已跳过自动重启，请手动执行 "agy server restart --wait"。';
  }
  const activeTurnsMatch = /^Background agy server has (\d+) active turns?/i.exec(reason);
  if (activeTurnsMatch?.[1] !== undefined) {
    return `后台 agy server 当前有 ${activeTurnsMatch[1]} 个活跃轮次，已跳过自动重启以免打断任务，请稍后执行 "agy server restart --wait"。`;
  }
  if (!processes.some((p) => p.kind === 'agy-server')) {
    return '未检测到正在运行的后台 agy server。';
  }
  return `请手动重启后台 agy server（agy server restart）。系统提示：${reason}`;
}

export interface QuotaMessages {
  readonly windowResetSuffix: string;
  readonly compactResetFull: string;
  readonly compactResetShort: string;
  readonly activeSessionFallback: string;
  readonly sourceOfficial: string;
  readonly sourceHudCache: string;
  readonly cachedFallbackNote: string;
  readonly bucketResetOffline: string;
  readonly bucketResetsIn: (duration: string) => string;
  readonly bucketFull: string;
}

const QUOTA_MESSAGES: Readonly<Record<CliLocale, QuotaMessages>> = {
  en: {
    windowResetSuffix: ' (reset)',
    compactResetFull: '100% (reset)',
    compactResetShort: '100% rst',
    activeSessionFallback: 'active session',
    sourceOfficial: 'official agy usage',
    sourceHudCache: 'agy-hud local cache',
    cachedFallbackNote: '  Official "agy" CLI not found on PATH; showing last locally cached quota snapshot.',
    bucketResetOffline: 'window reset (calculated offline)',
    bucketResetsIn: (duration) => `resets in ${duration}`,
    bucketFull: 'full',
  },
  zh: {
    windowResetSuffix: ' (已重置)',
    compactResetFull: '100% (已重置)',
    compactResetShort: '100% 重置',
    activeSessionFallback: '当前会话',
    sourceOfficial: '官方 agy usage',
    sourceHudCache: 'agy-hud 本地缓存',
    cachedFallbackNote: '  PATH 中未找到官方 "agy" CLI，当前展示最近一次本地缓存额度快照。',
    bucketResetOffline: '窗口已重置（离线推算）',
    bucketResetsIn: (duration) => `${duration} 后重置`,
    bucketFull: '满额',
  },
};

export function getQuotaMessages(locale: CliLocale = 'en'): QuotaMessages {
  return QUOTA_MESSAGES[locale];
}

export function formatSwitchPhaseText(phase: SwitchProgressPhase, detail?: string, locale: CliLocale = 'en'): string {
  return TUI_MESSAGES[locale].switchPhase(phase, detail);
}

export interface TuiMessages {
  readonly headerSubtitle: string;
  readonly headerBadgeWide: string;
  readonly headerBadgeNarrow: string;
  readonly vaultSummary: (count: number) => string;
  readonly labelActive: string;
  readonly labelNotice: string;
  readonly labelQuota: string;
  readonly unknownEmail: string;
  readonly activeSessionFallback: string;
  readonly currentSessionFallback: string;
  readonly newAccountFallback: string;
  readonly activeAccountFallback: string;
  readonly previousAccountFallback: string;
  readonly noneAccount: string;
  readonly tagRefreshedAutoSync: string;
  readonly tagVaulted: string;
  readonly tagUnsaved: string;
  readonly notSignedIn: string;
  readonly processAnd: string;
  readonly processComma: string;
  readonly processServerActive: (turns: number) => string;
  readonly processProbeUnknown: string;
  readonly processRunning: (procLabel: string) => string;
  readonly quotaRefreshing: string;
  readonly emptySignedInReady: (email: string) => string;
  readonly emptySignedInSaveHint: (aliasHint: string) => string;
  readonly emptyNoAccounts: string;
  readonly emptySignIn: string;
  readonly settledActive: string;
  readonly confirmRemoveTitle: (label: string) => string;
  readonly confirmRemoveHint: string;
  readonly confirmUnsavedTitle: string;
  readonly footerUnsaved: (alias: string) => string;
  readonly confirmRunningTitle: (procLabel: string) => string;
  readonly confirmRunningHint: string;
  readonly confirmRunningServerHint: string;
  readonly confirmAddRunningHint: string;
  readonly guidedAddTitle: string;
  readonly guidedAddAutoSaved: (alias: string) => string;
  readonly guidedAddBackedUp: (label: string) => string;
  readonly guidedAddInstructions: string;
  readonly waitingForLogin: string;
  readonly resize: string;
  readonly toastKeptUnsaved: string;
  readonly toastKeptLogin: string;
  readonly footerInput: string;
  readonly footerRemoveConfirm: string;
  readonly footerRemoveKeep: string;
  readonly footerRunningApp: string;
  readonly footerRunningServer: string;
  readonly footerRunningBoth: string;
  readonly footerRunningCli: string;
  readonly footerAddRunning: string;
  readonly footerGuidedCancel: (previousLabel: string | null) => string;
  readonly footerWorking: string;
  readonly footerEmptySave: string;
  readonly footerCancelQuota: string;
  readonly footerQuota: string;
  readonly footerAdd: string;
  readonly footerRefresh: string;
  readonly footerDetails: string;
  readonly footerHide: string;
  readonly footerCheck: string;
  readonly footerQuit: string;
  readonly footerMove: string;
  readonly footerMoveCompact: string;
  readonly footerSwitch: string;
  readonly footerSync: string;
  readonly footerSave: string;
  readonly footerUndo: (alias: string) => string;
  readonly footerUndoCompact: string;
  readonly footerRename: string;
  readonly footerRemove: string;
  readonly renameTitle: (alias: string) => string;
  readonly promptNewAlias: string;
  readonly promptAlias: string;
  readonly saveTitle: (email: string) => string;
  readonly detectedTitle: (email: string) => string;
  readonly toastRefreshedStatus: string;
  readonly toastCancelledQuota: string;
  readonly toastNoActiveSessionQuota: string;
  readonly toastNoAgyCliQuota: string;
  readonly toastUpdatedQuota: (label: string) => string;
  readonly workingSwitching: (alias: string) => string;
  readonly toastSyncedRefreshed: (alias: string) => string;
  readonly toastAlreadyActive: (alias: string) => string;
  readonly toastSwitched: (fromAlias: string, targetIdentity: string) => string;
  readonly toastAutoSaved: (alias: string) => string;
  readonly toastSynced: (alias: string) => string;
  readonly toastRestartedApp: string;
  readonly toastAppRestartReason: (reason: string) => string;
  readonly toastRestartedServer: string;
  readonly toastServerRestartReason: (reason: string) => string;
  readonly toastQuotaAccountChanged: string;
  readonly toastNoActiveSessionSave: string;
  readonly toastCancelledAddRestored: (alias: string) => string;
  readonly toastCancelledAdd: string;
  readonly workingPreparingAdd: string;
  readonly guidedAddSameAccountHint: (email: string) => string;
  readonly workingSaving: string;
  readonly toastSaved: (created: boolean, identity: string) => string;
  readonly toastRenameCancelled: string;
  readonly toastRenamed: (fromAlias: string, toAlias: string) => string;
  readonly toastAdded: (identity: string) => string;
  readonly workingRemoving: (alias: string) => string;
  readonly toastRemovedActive: (alias: string) => string;
  readonly toastRemoved: (alias: string) => string;
  readonly switchPhase: (phase: SwitchProgressPhase, detail?: string) => string;
}

const EN_TUI: TuiMessages = {
  headerSubtitle: `Zero-Network ${GLYPH.dot} OS Keyring`,
  headerBadgeWide: `${GLYPH.dot} Zero-Network ${GLYPH.dot} OS Keyring`,
  headerBadgeNarrow: `${GLYPH.dot} OS Keyring`,
  vaultSummary: (count) => {
    if (count === 0) return `OS Keyring Vault ${GLYPH.dot} No saved accounts`;
    return `${count} vaulted ${count === 1 ? 'account' : 'accounts'} ${GLYPH.dot} Local airgap`;
  },
  labelActive: 'Active  ',
  labelNotice: 'Notice  ',
  labelQuota: 'Quota   ',
  unknownEmail: '(unknown email)',
  activeSessionFallback: 'active session',
  currentSessionFallback: 'current session',
  newAccountFallback: 'new account',
  activeAccountFallback: 'active account',
  previousAccountFallback: 'previous account',
  noneAccount: 'none',
  tagRefreshedAutoSync: ` ${GLYPH.dot} refreshed (auto-syncs)`,
  tagVaulted: ` ${GLYPH.dot} vaulted`,
  tagUnsaved: 'Unsaved',
  notSignedIn: 'Not signed in',
  processAnd: ' & ',
  processComma: ', ',
  processServerActive: (turns) => `agy server (${turns} active ${turns === 1 ? 'turn' : 'turns'})`,
  processProbeUnknown: 'Antigravity process status unknown',
  processRunning: (procLabel) => `${procLabel} running`,
  quotaRefreshing: 'Refreshing via official agy usage...',
  emptySignedInReady: (email) => `Ready to save <${email}> into OS keyring vault.`,
  emptySignedInSaveHint: (aliasHint) => `Press [s] or Enter, then confirm "${aliasHint}"`,
  emptyNoAccounts: 'No saved accounts yet.',
  emptySignIn: 'Sign in via agy or Antigravity App, then press [s] to save.',
  settledActive: 'active',
  confirmRemoveTitle: (label) => `Remove "${label}" from OS keyring vault?`,
  confirmRemoveHint: 'Your active login will stay signed in.',
  confirmUnsavedTitle: 'Current login is unsaved.',
  footerUnsaved: (alias) => `[Enter] Save as "${alias}" & switch  [Esc] Cancel`,
  confirmRunningTitle: (procLabel) => `${procLabel} is running`,
  confirmRunningHint: '(keeps old token until restarted)',
  confirmRunningServerHint: '(background agy server keeps old token until stopped/restarted)',
  confirmAddRunningHint: '(guided add clears the active keyring slot while waiting)',
  guidedAddTitle: '2/3  Waiting for a new login',
  guidedAddAutoSaved: (alias) => `Auto-saved "${alias}" before signing out.`,
  guidedAddBackedUp: (label) => `Backed up "${label}" before signing out.`,
  guidedAddInstructions: 'Run "agy login" in another terminal or sign in via the Antigravity App.',
  waitingForLogin: 'Waiting for login',
  resize: 'Enlarge terminal',
  toastKeptUnsaved: 'Cancelled add. Kept the new login unsaved. Press [s] to save.',
  toastKeptLogin: 'Cancelled add. Kept the current login.',
  footerInput: '[Enter] Confirm  [Esc] Cancel',
  footerRemoveConfirm: '[y] Remove',
  footerRemoveKeep: '[n / Esc] Keep',
  footerRunningApp: '[Enter] Switch & restart App  [s] Switch only  [Esc] Cancel',
  footerRunningServer: '[Enter] Switch & restart server  [s] Switch only  [Esc] Cancel',
  footerRunningBoth: '[Enter] Switch & restart App/server  [s] Switch only  [Esc] Cancel',
  footerRunningCli: '[Enter] Switch only  [Esc] Cancel',
  footerAddRunning: '[Enter] Continue add  [Esc] Cancel',
  footerGuidedCancel: (previousLabel) =>
    `[Esc] Cancel${previousLabel !== null ? ` & try to restore "${previousLabel}"` : ''}`,
  footerWorking: 'Working...',
  footerEmptySave: '[Enter] Save',
  footerCancelQuota: '[Esc] Cancel quota',
  footerQuota: '[g] Quota',
  footerAdd: '[a] Add',
  footerRefresh: '[r] Refresh',
  footerDetails: '[i] Details',
  footerHide: '[i/Esc] Hide',
  footerCheck: '[Enter] Refresh',
  footerQuit: '[q] Quit',
  footerMove: '[↑↓/1-9] Move',
  footerMoveCompact: '↑↓',
  footerSwitch: '[Enter] Switch',
  footerSync: '[Enter] Sync',
  footerSave: '[s] Save',
  footerUndo: (alias) => `[u] Switch back to ${alias}`,
  footerUndoCompact: '[u] Switch back',
  footerRename: '[r] Rename',
  footerRemove: '[d] Remove',
  renameTitle: (alias) => `Rename "${alias}"`,
  promptNewAlias: 'New alias: ',
  promptAlias: 'Alias: ',
  saveTitle: (email) => `Save <${email}>`,
  detectedTitle: (email) => `3/3  Detected <${email}>`,
  toastRefreshedStatus: 'Refreshed Antigravity credential status.',
  toastCancelledQuota: 'Cancelled quota refresh.',
  toastNoActiveSessionQuota: 'No active session in OS keyring. Sign in first before refreshing quota.',
  toastNoAgyCliQuota: 'Official "agy" CLI not found on PATH; live quota refresh requires agy CLI.',
  toastUpdatedQuota: (label) => `Updated quota for "${label}" via official agy usage.`,
  workingSwitching: (alias) => `Switching to "${alias}"...`,
  toastSyncedRefreshed: (alias) => `Synced refreshed token for "${alias}".`,
  toastAlreadyActive: (alias) => `"${alias}" is already active.`,
  toastSwitched: (fromAlias, targetIdentity) => `Switched ${fromAlias} ${GLYPH.arrow} ${targetIdentity}`,
  toastAutoSaved: (alias) => `auto-saved "${alias}"`,
  toastSynced: (alias) => `synced "${alias}"`,
  toastRestartedApp: 'restarted App',
  toastAppRestartReason: (reason) => `App restart · ${reason}`,
  toastRestartedServer: 'restarted server',
  toastServerRestartReason: (reason) => `Server restart · ${reason}`,
  toastQuotaAccountChanged: 'Active account changed. Refresh quota again.',
  toastNoActiveSessionSave: 'No active session in OS keyring. Sign in via official agy or App first.',
  toastCancelledAddRestored: (alias) => `Cancelled add ${GLYPH.dot} restored "${alias}".`,
  toastCancelledAdd: 'Cancelled add flow.',
  workingPreparingAdd: '1/3  Backing up the current login...',
  guidedAddSameAccountHint: (email) => `Detected same account (${email}). Sign in with a different Google account.`,
  workingSaving: 'Saving to OS keyring vault...',
  toastSaved: (created, identity) => `${created ? 'Saved' : 'Updated'} ${identity}.`,
  toastRenameCancelled: 'Rename cancelled.',
  toastRenamed: (fromAlias, toAlias) => `Renamed "${fromAlias}" ${GLYPH.arrow} "${toAlias}".`,
  toastAdded: (identity) => `Added ${identity}.`,
  workingRemoving: (alias) => `Removing "${alias}" from OS keyring vault...`,
  toastRemovedActive: (alias) => `Removed "${alias}" from vault (active session kept intact).`,
  toastRemoved: (alias) => `Removed "${alias}" from OS keyring vault.`,
  switchPhase: (phase, detail) => {
    switch (phase) {
      case 'checking':
        return 'Checking OS keyring & active sessions...';
      case 'saving-unsaved':
        return detail !== undefined ? `Saving "${detail}" to OS keyring vault...` : 'Saving active session to vault...';
      case 'syncing-previous':
        return detail !== undefined ? `Syncing refreshed token for "${detail}"...` : 'Syncing refreshed token...';
      case 'writing-keyring':
        return detail !== undefined ? `Writing "${detail}" to OS keyring...` : 'Writing credential to OS keyring...';
      case 'verifying':
        return 'Verifying readback digest...';
      case 'restarting-app':
        return 'Gracefully restarting Antigravity desktop app...';
      case 'restarting-server':
        return 'Gracefully restarting background agy server...';
    }
  },
};

const ZH_TUI: TuiMessages = {
  headerSubtitle: `零网络请求 ${GLYPH.dot} 系统原生钥匙串`,
  headerBadgeWide: `${GLYPH.dot} 零网络请求 ${GLYPH.dot} 系统原生钥匙串`,
  headerBadgeNarrow: `${GLYPH.dot} 系统钥匙串`,
  vaultSummary: (count) => {
    if (count === 0) return `系统钥匙串 Vault ${GLYPH.dot} 暂无已保存账号`;
    return `${count} 个已保存账号 ${GLYPH.dot} 本地隔离`;
  },
  labelActive: '当前  ',
  labelNotice: '提示  ',
  labelQuota: '额度  ',
  unknownEmail: '(未知邮箱)',
  activeSessionFallback: '当前会话',
  currentSessionFallback: '当前会话',
  newAccountFallback: '新账号',
  activeAccountFallback: '当前账号',
  previousAccountFallback: '原账号',
  noneAccount: '无',
  tagRefreshedAutoSync: ` ${GLYPH.dot} 已刷新（切号自动同步）`,
  tagVaulted: ` ${GLYPH.dot} 已保存`,
  tagUnsaved: '未保存',
  notSignedIn: '未登录',
  processAnd: ' 与 ',
  processComma: '、',
  processServerActive: (turns) => `agy server (${turns} 个活跃轮次)`,
  processProbeUnknown: '无法确认 Antigravity 进程状态',
  processRunning: (procLabel) => `${procLabel} 运行中`,
  quotaRefreshing: '正在通过官方 agy usage 刷新额度...',
  emptySignedInReady: (email) => `已检测到当前会话 <${email}>，可直接存入系统钥匙串 Vault。`,
  emptySignedInSaveHint: (aliasHint) => `按 [s] 或 Enter，再确认别名 "${aliasHint}"`,
  emptyNoAccounts: '暂无已保存账号。',
  emptySignIn: '请先在 agy 或 Antigravity App 登录，再按 [s] 保存。',
  settledActive: '当前活跃',
  confirmRemoveTitle: (label) => `确认从系统钥匙串 Vault 删除 "${label}"？`,
  confirmRemoveHint: '只删除备份，当前登录不受影响。',
  confirmUnsavedTitle: '当前登录尚未保存。',
  footerUnsaved: (alias) => `[Enter] 保存为 "${alias}" 并切换  [Esc] 取消`,
  confirmRunningTitle: (procLabel) => `${procLabel} 正在运行`,
  confirmRunningHint: '（重启前仍沿用旧 Token）',
  confirmRunningServerHint: '（后台 agy server 需停止或重启才会加载新 Token）',
  confirmAddRunningHint: '（引导添加期间会暂时清空活跃钥匙串槽）',
  guidedAddTitle: '2/3  等待新账号登录',
  guidedAddAutoSaved: (alias) => `已自动保存原账号 "${alias}"。`,
  guidedAddBackedUp: (label) => `已备份原账号 "${label}"。`,
  guidedAddInstructions: '请在另一个终端运行 "agy login"，或在 Antigravity App 登录。',
  waitingForLogin: '等待登录',
  resize: '请放大终端',
  toastKeptUnsaved: '已取消添加。新登录已保留，尚未保存，按 [s] 保存。',
  toastKeptLogin: '已取消添加，保留当前登录。',
  footerInput: '[Enter] 确认  [Esc] 取消',
  footerRemoveConfirm: '[y] 删除',
  footerRemoveKeep: '[n / Esc] 保留',
  footerRunningApp: '[Enter] 切换并重启 App  [s] 仅切换  [Esc] 取消',
  footerRunningServer: '[Enter] 切换并重启服务  [s] 仅切换  [Esc] 取消',
  footerRunningBoth: '[Enter] 切换并重启 App 与服务  [s] 仅切换  [Esc] 取消',
  footerRunningCli: '[Enter] 仅切换  [Esc] 取消',
  footerAddRunning: '[Enter] 仍要继续  [Esc] 取消',
  footerGuidedCancel: (previousLabel) => `[Esc] 取消${previousLabel !== null ? `并尝试恢复 "${previousLabel}"` : ''}`,
  footerWorking: '处理中...',
  footerEmptySave: '[Enter] 保存',
  footerCancelQuota: '[Esc] 取消刷新',
  footerQuota: '[g] 额度',
  footerAdd: '[a] 添加',
  footerRefresh: '[r] 刷新',
  footerDetails: '[i] 详情',
  footerHide: '[i/Esc] 收起',
  footerCheck: '[Enter] 刷新',
  footerQuit: '[q] 退出',
  footerMove: '[↑↓/1-9] 移动',
  footerMoveCompact: '↑↓',
  footerSwitch: '[Enter] 切换',
  footerSync: '[Enter] 同步',
  footerSave: '[s] 保存',
  footerUndo: (alias) => `[u] 切回 ${alias}`,
  footerUndoCompact: '[u] 切回',
  footerRename: '[r] 重命名',
  footerRemove: '[d] 删除',
  renameTitle: (alias) => `重命名 "${alias}"`,
  promptNewAlias: '新别名: ',
  promptAlias: '别名: ',
  saveTitle: (email) => `保存 <${email}>`,
  detectedTitle: (email) => `3/3  检测到新账号 <${email}>`,
  toastRefreshedStatus: '已刷新 Antigravity 凭据状态。',
  toastCancelledQuota: '已取消额度刷新。',
  toastNoActiveSessionQuota: '系统钥匙串中暂无活跃会话，请先登录后再查询额度。',
  toastNoAgyCliQuota: 'PATH 中未找到官方 "agy" CLI，实时刷新额度需要 agy CLI。',
  toastUpdatedQuota: (label) => `已通过官方 agy usage 更新 "${label}" 的额度。`,
  workingSwitching: (alias) => `正在切换到 "${alias}"...`,
  toastSyncedRefreshed: (alias) => `已同步 "${alias}" 刷新后的 Token。`,
  toastAlreadyActive: (alias) => `"${alias}" 已是当前活跃账号。`,
  toastSwitched: (fromAlias, targetIdentity) => `已切换 ${fromAlias} ${GLYPH.arrow} ${targetIdentity}`,
  toastAutoSaved: (alias) => `已自动保存 "${alias}"`,
  toastSynced: (alias) => `已同步 "${alias}"`,
  toastRestartedApp: '已重启 App',
  toastAppRestartReason: (reason) => `App 重启 · ${reason}`,
  toastRestartedServer: '已重启服务',
  toastServerRestartReason: (reason) => `服务重启 · ${reason}`,
  toastQuotaAccountChanged: '当前账号已变更，请重新刷新额度。',
  toastNoActiveSessionSave: '系统钥匙串中暂无活跃会话，请先通过官方 agy 或 App 登录。',
  toastCancelledAddRestored: (alias) => `已取消添加 ${GLYPH.dot} 已恢复 "${alias}"。`,
  toastCancelledAdd: '已取消添加流程。',
  workingPreparingAdd: '1/3  正在备份当前登录...',
  guidedAddSameAccountHint: (email) => `检测到同一账号 (${email})，请改用另一个 Google 账号登录。`,
  workingSaving: '正在写入系统钥匙串 Vault...',
  toastSaved: (created, identity) => `${created ? '已保存' : '已更新'} ${identity}。`,
  toastRenameCancelled: '已取消重命名。',
  toastRenamed: (fromAlias, toAlias) => `已重命名 "${fromAlias}" ${GLYPH.arrow} "${toAlias}"。`,
  toastAdded: (identity) => `已添加 ${identity}。`,
  workingRemoving: (alias) => `正在从系统钥匙串 Vault 删除 "${alias}"...`,
  toastRemovedActive: (alias) => `已从 Vault 删除 "${alias}"（当前活跃登录态保持不变）。`,
  toastRemoved: (alias) => `已从系统钥匙串 Vault 删除 "${alias}"。`,
  switchPhase: (phase, detail) => {
    switch (phase) {
      case 'checking':
        return '正在检查系统钥匙串与运行中会话...';
      case 'saving-unsaved':
        return detail !== undefined ? `正在将 "${detail}" 存入系统钥匙串 Vault...` : '正在保存当前会话至 Vault...';
      case 'syncing-previous':
        return detail !== undefined ? `正在同步 "${detail}" 刷新后的 Token...` : '正在同步刷新后的 Token...';
      case 'writing-keyring':
        return detail !== undefined ? `正在将 "${detail}" 写入系统钥匙串...` : '正在写入凭据至系统钥匙串...';
      case 'verifying':
        return '正在回读校验摘要...';
      case 'restarting-app':
        return '正在优雅重启 Antigravity 桌面端...';
      case 'restarting-server':
        return '正在优雅重启后台 agy server...';
    }
  },
};

const TUI_MESSAGES: Readonly<Record<CliLocale, TuiMessages>> = {
  en: EN_TUI,
  zh: ZH_TUI,
};

export function getTuiMessages(locale: CliLocale = 'en'): TuiMessages {
  return TUI_MESSAGES[locale];
}
