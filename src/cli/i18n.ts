import type { CliLocale, SwitchProgressPhase } from '../types.ts';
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
  readonly processBoth: string;
  readonly processProbeUnknown: string;
  readonly processRunning: (procLabel: string) => string;
  readonly quotaRefreshing: string;
  readonly emptySignedInReady: (email: string) => string;
  readonly emptySignedInSaveHint: (aliasHint: string) => string;
  readonly emptySignedInAddHint: string;
  readonly emptyNoAccounts: string;
  readonly emptySignInPrefix: string;
  readonly emptySignInSuffix: string;
  readonly settledActive: string;
  readonly confirmRemoveTitle: (label: string) => string;
  readonly confirmRemoveHint: string;
  readonly confirmUnsavedTitle: (email: string) => string;
  readonly confirmUnsavedSaveAction: (alias: string) => string;
  readonly confirmUnsavedOtherActions: string;
  readonly confirmRunningTitle: (procLabel: string) => string;
  readonly confirmRunningHint: string;
  readonly confirmRunningRestartAction: string;
  readonly confirmRunningSwitchOnlyActions: string;
  readonly confirmRunningAnywayAction: string;
  readonly confirmAddRunningTitle: (procLabel: string) => string;
  readonly confirmAddRunningHint: string;
  readonly confirmAddRunningAnywayAction: string;
  readonly confirmCancelAction: string;
  readonly guidedAddTitle: string;
  readonly guidedAddSubtitle: string;
  readonly guidedAddAutoSaved: (alias: string) => string;
  readonly guidedAddBackedUp: (label: string) => string;
  readonly guidedAddReady: string;
  readonly guidedAddStep1Prefix: string;
  readonly guidedAddStep1Mid: string;
  readonly guidedAddStep1Suffix: string;
  readonly guidedAddStep2: string;
  readonly footerInput: string;
  readonly footerRemoveConfirm: string;
  readonly footerRemoveKeep: string;
  readonly footerUnsaved: string;
  readonly footerRunningApp: string;
  readonly footerRunningCli: string;
  readonly footerAddRunning: string;
  readonly footerGuidedCancel: (previousLabel: string | null) => string;
  readonly footerWorking: string;
  readonly footerEmptySave: string;
  readonly footerCancelQuota: string;
  readonly footerQuota: string;
  readonly footerAdd: string;
  readonly footerRefresh: string;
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
  readonly toastRefreshedKeyring: string;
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
  processBoth: 'Antigravity.app & agy CLI',
  processProbeUnknown: 'Antigravity process status unknown',
  processRunning: (procLabel) => `${procLabel} running`,
  quotaRefreshing: 'Refreshing via official agy usage...',
  emptySignedInReady: (email) => `Ready to save <${email}> into OS keyring vault.`,
  emptySignedInSaveHint: (aliasHint) => `Press Enter to save as "${aliasHint}"`,
  emptySignedInAddHint: 'or [a] to add another.',
  emptyNoAccounts: 'No saved accounts in OS keyring vault yet.',
  emptySignInPrefix: 'Sign in via official agy CLI or Antigravity App, then press ',
  emptySignInSuffix: ' to save.',
  settledActive: 'active',
  confirmRemoveTitle: (label) => `Remove "${label}" from OS keyring vault?`,
  confirmRemoveHint: 'Active login session stays intact. Press [y] to delete or [Esc] to keep.',
  confirmUnsavedTitle: (email) => `Active session <${email}> is not saved yet`,
  confirmUnsavedSaveAction: (alias) => `[Enter] Save as "${alias}" & switch`,
  confirmUnsavedOtherActions: '[d] Discard & switch  [Esc] Cancel',
  confirmRunningTitle: (procLabel) => `${procLabel} is running`,
  confirmRunningHint: '(keeps old token until restarted)',
  confirmRunningRestartAction: '[Enter] Switch & gracefully restart App',
  confirmRunningSwitchOnlyActions: '[s] Switch only  [Esc] Cancel',
  confirmRunningAnywayAction: '[Enter] Switch anyway',
  confirmAddRunningTitle: (procLabel) => `${procLabel} is running`,
  confirmAddRunningHint: '(guided add clears the active keyring slot while waiting)',
  confirmAddRunningAnywayAction: '[Enter] Continue guided add',
  confirmCancelAction: '[Esc] Cancel',
  guidedAddTitle: 'Add Account',
  guidedAddSubtitle: '(100% official login · auto-detecting)',
  guidedAddAutoSaved: (alias) => `Auto-saved "${alias}" to OS keyring vault and cleared active slot.`,
  guidedAddBackedUp: (label) => `Previous account "${label}" is safely backed up in OS keyring vault.`,
  guidedAddReady: 'Active OS keyring slot is ready for a new official sign-in.',
  guidedAddStep1Prefix: '1. Sign in via official ',
  guidedAddStep1Mid: ' CLI or ',
  guidedAddStep1Suffix: '.',
  guidedAddStep2: 'Waiting for new OS keyring session...',
  footerInput: '[Enter] Confirm  [Esc] Cancel',
  footerRemoveConfirm: '[y] Remove',
  footerRemoveKeep: '[n / Esc] Keep',
  footerUnsaved: '[Enter] Save & switch  [d] Discard  [Esc] Cancel',
  footerRunningApp: '[Enter] Switch & restart App  [s] Switch only  [Esc] Cancel',
  footerRunningCli: '[Enter] Switch anyway  [Esc] Cancel',
  footerAddRunning: '[Enter] Continue add  [Esc] Cancel',
  footerGuidedCancel: (previousLabel) => `[Esc] Cancel${previousLabel !== null ? ` & restore "${previousLabel}"` : ''}`,
  footerWorking: 'Working safely inside OS keyring...',
  footerEmptySave: '[Enter] Save',
  footerCancelQuota: '[Esc] Cancel quota',
  footerQuota: '[g] Quota',
  footerAdd: '[a] Add',
  footerRefresh: '[r] Refresh',
  footerQuit: '[q] Quit',
  footerMove: '[↑↓/1-9] Move',
  footerMoveCompact: '↑↓',
  footerSwitch: '[Enter] Switch',
  footerSync: '[Enter] Sync',
  footerSave: '[s] Save',
  footerUndo: (alias) => `[u] Undo -> ${alias}`,
  footerUndoCompact: '[u] Undo',
  footerRename: '[r] Rename',
  footerRemove: '[d] Remove',
  renameTitle: (alias) => `Rename "${alias}"`,
  promptNewAlias: 'New alias: ',
  promptAlias: 'Alias: ',
  saveTitle: (email) => `Save <${email}>`,
  detectedTitle: (email) => `Detected <${email}>`,
  toastRefreshedKeyring: 'Refreshed OS keyring status.',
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
  toastNoActiveSessionSave: 'No active session in OS keyring. Sign in via official agy or App first.',
  toastCancelledAddRestored: (alias) => `Cancelled add ${GLYPH.dot} restored "${alias}".`,
  toastCancelledAdd: 'Cancelled add flow.',
  workingPreparingAdd: 'Protecting active session & preparing OS keyring...',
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
  processBoth: 'Antigravity.app 与 agy CLI',
  processProbeUnknown: '无法确认 Antigravity 进程状态',
  processRunning: (procLabel) => `${procLabel} 运行中`,
  quotaRefreshing: '正在通过官方 agy usage 刷新额度...',
  emptySignedInReady: (email) => `已检测到当前会话 <${email}>，可直接存入系统钥匙串 Vault。`,
  emptySignedInSaveHint: (aliasHint) => `按 Enter 保存为 "${aliasHint}"`,
  emptySignedInAddHint: '或按 [a] 添加新账号。',
  emptyNoAccounts: '系统钥匙串 Vault 中暂无已保存账号。',
  emptySignInPrefix: '请先在官方 agy CLI 或 Antigravity App 登录，再按 ',
  emptySignInSuffix: ' 保存。',
  settledActive: '当前活跃',
  confirmRemoveTitle: (label) => `确认从系统钥匙串 Vault 删除 "${label}"？`,
  confirmRemoveHint: '当前活跃登录态不会受影响。按 [y] 确认删除，按 [Esc] 保留。',
  confirmUnsavedTitle: (email) => `当前活跃会话 <${email}> 尚未保存`,
  confirmUnsavedSaveAction: (alias) => `[Enter] 保存为 "${alias}" 并切换`,
  confirmUnsavedOtherActions: '[d] 放弃并切换  [Esc] 取消',
  confirmRunningTitle: (procLabel) => `${procLabel} 正在运行`,
  confirmRunningHint: '（重启前仍沿用旧 Token）',
  confirmRunningRestartAction: '[Enter] 切换并优雅重启 App',
  confirmRunningSwitchOnlyActions: '[s] 仅切换  [Esc] 取消',
  confirmRunningAnywayAction: '[Enter] 仍要切换',
  confirmAddRunningTitle: (procLabel) => `${procLabel} 正在运行`,
  confirmAddRunningHint: '（引导添加期间会暂时清空活跃钥匙串槽）',
  confirmAddRunningAnywayAction: '[Enter] 仍要继续添加',
  confirmCancelAction: '[Esc] 取消',
  guidedAddTitle: '添加账号',
  guidedAddSubtitle: '（100% 官方登录 · 自动侦测）',
  guidedAddAutoSaved: (alias) => `已自动将 "${alias}" 存入系统钥匙串 Vault 并清空活跃槽。`,
  guidedAddBackedUp: (label) => `原账号 "${label}" 已安全备份在系统钥匙串 Vault 中。`,
  guidedAddReady: '当前活跃钥匙串槽已就绪，可直接进行官方登录。',
  guidedAddStep1Prefix: '1. 请在官方 ',
  guidedAddStep1Mid: ' CLI 或 ',
  guidedAddStep1Suffix: ' 中登录新账号。',
  guidedAddStep2: '正在等待系统钥匙串出现新会话...',
  footerInput: '[Enter] 确认  [Esc] 取消',
  footerRemoveConfirm: '[y] 删除',
  footerRemoveKeep: '[n / Esc] 保留',
  footerUnsaved: '[Enter] 保存并切换  [d] 放弃  [Esc] 取消',
  footerRunningApp: '[Enter] 切换并重启 App  [s] 仅切换  [Esc] 取消',
  footerRunningCli: '[Enter] 仍要切换  [Esc] 取消',
  footerAddRunning: '[Enter] 仍要继续  [Esc] 取消',
  footerGuidedCancel: (previousLabel) => `[Esc] 取消${previousLabel !== null ? `并恢复 "${previousLabel}"` : ''}`,
  footerWorking: '正在安全操作系统钥匙串...',
  footerEmptySave: '[Enter] 保存',
  footerCancelQuota: '[Esc] 取消刷新',
  footerQuota: '[g] 额度',
  footerAdd: '[a] 添加',
  footerRefresh: '[r] 刷新',
  footerQuit: '[q] 退出',
  footerMove: '[↑↓/1-9] 移动',
  footerMoveCompact: '↑↓',
  footerSwitch: '[Enter] 切换',
  footerSync: '[Enter] 同步',
  footerSave: '[s] 保存',
  footerUndo: (alias) => `[u] 撤销 -> ${alias}`,
  footerUndoCompact: '[u] 撤销',
  footerRename: '[r] 重命名',
  footerRemove: '[d] 删除',
  renameTitle: (alias) => `重命名 "${alias}"`,
  promptNewAlias: '新别名: ',
  promptAlias: '别名: ',
  saveTitle: (email) => `保存 <${email}>`,
  detectedTitle: (email) => `检测到新账号 <${email}>`,
  toastRefreshedKeyring: '已刷新系统钥匙串状态。',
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
  toastNoActiveSessionSave: '系统钥匙串中暂无活跃会话，请先通过官方 agy 或 App 登录。',
  toastCancelledAddRestored: (alias) => `已取消添加 ${GLYPH.dot} 已恢复 "${alias}"。`,
  toastCancelledAdd: '已取消添加流程。',
  workingPreparingAdd: '正在保护当前会话并准备系统钥匙串...',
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
