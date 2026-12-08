import { APP_NAME, APP_VERSION } from '../core/constants.ts';
import { sanitizeDiagnosticText } from '../core/guards.ts';
import { resolveSwitchHome } from '../core/paths.ts';
import { createPlatformKeyring } from '../keyring/index.ts';
import { runDoctor } from '../service/doctor.ts';
import { createAccountSwitcherService } from '../service/switcher.ts';
import type {
  AccountSwitcherService,
  CliLocale,
  CliRuntimeDeps,
  CurrentStatus,
  RefreshQuotaResult,
  SwitchGuardPrompt,
} from '../types.ts';
import { parseCliArgs } from './args.ts';
import {
  formatAccountList,
  formatCurrentStatus,
  formatDoctorReport,
  formatHelpText,
  formatLogoutResult,
  formatRemoveResult,
  formatRenameResult,
  formatSaveResult,
  formatSwitchResult,
} from './format.ts';
import { runCliGuidedAdd } from './guided-add.ts';
import { getCliMessages } from './i18n-cli.ts';
import { formatSwitchPhaseText, resolveCliLocale } from './i18n.ts';
import { detectTerminalLogoMode } from './logo.ts';
import { createInlineSpinner, isReducedMotion } from './motion.ts';
import { askYesNo } from './prompts.ts';
import { formatQuotaCommandReport, formatQuotaDetailLine } from './quota-format.ts';
import { runInteractiveTui } from './tui.ts';
import { GLYPH, danger, formatIdentity, muted, warning } from './ui-tokens.ts';

function writeJson(stream: NodeJS.WritableStream, payload: unknown): void {
  stream.write(`${JSON.stringify(payload, null, 2)}\n`);
}

function shouldUseColor(noColorFlag: boolean, isTTY: boolean, env: NodeJS.ProcessEnv): boolean {
  if (noColorFlag) return false;
  if (env.NO_COLOR !== undefined && env.NO_COLOR.length > 0) return false;
  return isTTY;
}

function doesQuotaMatchStatus(status: CurrentStatus, refreshed: RefreshQuotaResult): boolean {
  if (!status.signedIn) return false;
  if (refreshed.account !== null) {
    return status.matchedAccount?.id === refreshed.account.id;
  }
  if (status.matchedAccount !== null) return false;
  if (refreshed.tokenFingerprint !== undefined && status.credential?.tokenFingerprint !== refreshed.tokenFingerprint) {
    return false;
  }
  if (refreshed.email !== null) {
    return status.credential?.email === refreshed.email;
  }
  return status.credential?.email === null;
}

async function fetchLiveQuotaWithSpinner(
  service: AccountSwitcherService,
  stdout: NodeJS.WritableStream,
  options: {
    readonly color: boolean;
    readonly reducedMotion: boolean;
    readonly showSpinner: boolean;
    readonly locale: CliLocale;
  },
): Promise<RefreshQuotaResult> {
  const controller = new AbortController();
  const onSigint = (): void => {
    controller.abort();
  };
  process.once('SIGINT', onSigint);
  const spinner = createInlineSpinner(stdout, {
    color: options.color,
    reducedMotion: options.reducedMotion,
    isTTY: options.showSpinner,
  });
  spinner.update(getCliMessages(options.locale).spinnerFetchingQuota);
  try {
    return await service.refreshActiveQuota({ signal: controller.signal });
  } finally {
    spinner.stop();
    process.removeListener('SIGINT', onSigint);
  }
}

export async function runCli(argv: readonly string[], deps: CliRuntimeDeps = {}): Promise<number> {
  const stdin = deps.stdin ?? process.stdin;
  const stdout = deps.stdout ?? process.stdout;
  const stderr = deps.stderr ?? process.stderr;
  const env = deps.env ?? process.env;
  const isTTY =
    deps.isTTY ?? (Boolean((stdout as NodeJS.WriteStream).isTTY) && Boolean((stdin as NodeJS.ReadStream).isTTY));

  let color = false;
  try {
    const parsed = parseCliArgs(argv);
    const locale = resolveCliLocale(parsed.lang);
    const c = getCliMessages(locale);
    color = shouldUseColor(parsed.noColor, isTTY, env);
    const reducedMotion = isReducedMotion(env, color);

    if (parsed.command === 'help') {
      stdout.write(formatHelpText(locale));
      return 0;
    }
    if (parsed.command === 'version') {
      stdout.write(`${APP_NAME} ${APP_VERSION}\n`);
      return 0;
    }

    const switchHome = resolveSwitchHome(env);
    const keyring = deps.keyring ?? createPlatformKeyring({ env });
    const service = deps.service ?? createAccountSwitcherService({ keyring, switchHome, env });
    const confirmProceed =
      isTTY && !parsed.json
        ? async (prompt: SwitchGuardPrompt): Promise<boolean> => {
            stdout.write(`${warning(GLYPH.warn, color)} ${c.guardPromptMessage(prompt)}\n`);
            return askYesNo({ input: stdin, output: stdout }, c.promptContinueAnyway, false);
          }
        : undefined;

    if (parsed.command === 'tui') {
      if (isTTY && !parsed.json && typeof (stdin as NodeJS.ReadStream).setRawMode === 'function') {
        return await runInteractiveTui(service, {
          stdin: stdin as NodeJS.ReadStream,
          stdout: stdout as NodeJS.WriteStream,
          color,
          env,
          locale,
        });
      }
      const list = await service.listAccounts();
      if (parsed.json) {
        writeJson(stdout, list);
      } else {
        stdout.write(formatAccountList(list.accounts, list.status, { color, locale }));
      }
      return 0;
    }

    if (parsed.command === 'list') {
      const list = await service.listAccounts();
      if (parsed.json) {
        writeJson(stdout, list);
      } else {
        stdout.write(formatAccountList(list.accounts, list.status, { color, locale }));
      }
      return 0;
    }

    if (parsed.command === 'current') {
      let refreshedQuota: RefreshQuotaResult | null = null;
      if (parsed.quota) {
        refreshedQuota = await fetchLiveQuotaWithSpinner(service, stdout, {
          color,
          reducedMotion,
          showSpinner: isTTY && !parsed.json,
          locale,
        });
      }
      const status = await service.getCurrentStatus();
      if (refreshedQuota !== null && !doesQuotaMatchStatus(status, refreshedQuota)) {
        throw new Error('Active account changed while refreshing quota; discarded stale result.');
      }
      if (parsed.json) {
        writeJson(stdout, refreshedQuota !== null ? { ...status, quota: refreshedQuota.quota } : status);
      } else {
        stdout.write(formatCurrentStatus(status, { color, locale }));
        if (refreshedQuota !== null && status.matchedAccount === null) {
          const detail = formatQuotaDetailLine(refreshedQuota.quota, color, Date.now(), { includeAge: true, locale });
          if (detail.length > 0) {
            stdout.write(`  ${muted(c.labelQuota, color)}  ${detail}\n`);
          }
        }
      }
      return 0;
    }

    if (parsed.command === 'quota') {
      const status = await service.getCurrentStatus();
      if (!status.signedIn || status.credential === null) {
        throw new Error(c.errNoActiveSessionQuota);
      }
      if (service.isOfficialQuotaCliAvailable()) {
        const refreshed = await fetchLiveQuotaWithSpinner(service, stdout, {
          color,
          reducedMotion,
          showSpinner: isTTY && !parsed.json,
          locale,
        });
        if (parsed.json) {
          writeJson(stdout, refreshed);
        } else {
          stdout.write(
            formatQuotaCommandReport(
              {
                alias: refreshed.account?.alias ?? null,
                email: refreshed.email,
                quota: refreshed.quota,
              },
              color,
              Date.now(),
              locale,
            ),
          );
        }
        return 0;
      }
      const cached = status.matchedAccount?.lastQuota ?? null;
      if (cached !== null) {
        if (parsed.json) {
          writeJson(stdout, {
            account: status.matchedAccount,
            email: status.credential.email,
            quota: cached,
            persisted: false,
            cachedFallback: true,
          });
        } else {
          stdout.write(
            formatQuotaCommandReport(
              {
                alias: status.matchedAccount?.alias ?? null,
                email: status.credential.email,
                quota: cached,
                cachedFallback: true,
              },
              color,
              Date.now(),
              locale,
            ),
          );
        }
        return 0;
      }
      throw new Error(c.errNoAgyCliQuota);
    }

    if (parsed.command === 'save') {
      const alias = parsed.alias ?? parsed.positionals[0];
      const result = await service.saveCurrentAccount({ alias });
      if (parsed.json) {
        writeJson(stdout, result);
      } else {
        stdout.write(formatSaveResult(result, { color, locale }));
      }
      return 0;
    }

    if (parsed.command === 'add') {
      return await runCliGuidedAdd(service, stdin, stdout, {
        alias: parsed.alias ?? parsed.positionals[0],
        force: parsed.force,
        discardUnsaved: parsed.discardUnsaved,
        json: parsed.json,
        color,
        reducedMotion,
        interactive: isTTY,
        locale,
      });
    }

    if (parsed.command === 'use') {
      const target = parsed.positionals[0];
      if (target === undefined) {
        throw new Error(c.errMissingTargetUse);
      }

      let autoSaveUnsaved = false;
      let discardUnsaved = parsed.discardUnsaved;
      if (isTTY && !parsed.json && !discardUnsaved) {
        const status = await service.getCurrentStatus();
        if (status.signedIn && status.unsaved && status.credential !== null) {
          const email = status.credential.email ?? c.currentSessionFallback;
          const saveFirst = await askYesNo({ input: stdin, output: stdout }, c.promptSaveUnsavedSwitch(email), true);
          if (saveFirst) {
            autoSaveUnsaved = true;
          } else {
            const discard = await askYesNo({ input: stdin, output: stdout }, c.promptDiscardUnsavedSwitch, false);
            if (!discard) {
              stdout.write(`${muted(GLYPH.dot, color)} ${c.switchCancelled}\n`);
              return 1;
            }
            discardUnsaved = true;
          }
        }
      }

      const spinner = createInlineSpinner(stdout, { color, reducedMotion, isTTY: isTTY && !parsed.json });
      try {
        const result = await service.switchAccount(target, {
          force: parsed.force,
          discardUnsaved,
          autoSaveUnsaved,
          restartApp: parsed.restartApp,
          confirmProceed:
            confirmProceed !== undefined
              ? async (prompt) => {
                  spinner.stop();
                  return confirmProceed(prompt);
                }
              : undefined,
          onPhase: (phase, detail) => {
            spinner.update(formatSwitchPhaseText(phase, detail, locale));
          },
        });
        spinner.stop();
        let refreshedQuota: RefreshQuotaResult | null = null;
        let quotaError: string | null = null;
        if (parsed.quota) {
          try {
            refreshedQuota = await fetchLiveQuotaWithSpinner(service, stdout, {
              color,
              reducedMotion,
              showSpinner: isTTY && !parsed.json,
              locale,
            });
          } catch (quotaErr: unknown) {
            quotaError = sanitizeDiagnosticText(
              quotaErr instanceof Error ? quotaErr.message : String(quotaErr),
              'Failed to refresh quota.',
            );
          }
        }
        let matchedQuota: RefreshQuotaResult | null = null;
        if (refreshedQuota !== null) {
          if (refreshedQuota.account !== null && refreshedQuota.account.id === result.target.id) {
            matchedQuota = refreshedQuota;
          } else {
            quotaError = 'Active account changed before quota refresh completed; discarded mismatched quota.';
          }
        }
        const finalResult =
          matchedQuota !== null && matchedQuota.account !== null ? { ...result, target: matchedQuota.account } : result;
        if (parsed.json) {
          const jsonPayload = {
            ...finalResult,
            runningProcesses: finalResult.runningProcesses.map(({ pid, kind }) => ({ pid, kind })),
            ...(matchedQuota !== null ? { quota: matchedQuota.quota } : {}),
            ...(quotaError !== null ? { quotaError } : {}),
          };
          writeJson(stdout, jsonPayload);
        } else {
          stdout.write(formatSwitchResult(finalResult, { color, locale }));
          if (quotaError !== null) {
            stdout.write(`  ${warning(GLYPH.warn, color)} ${c.switchQuotaRefreshFailed(quotaError)}\n`);
          }
        }
        return 0;
      } catch (err: unknown) {
        spinner.stop();
        throw err;
      }
    }

    if (parsed.command === 'rename') {
      const target = parsed.positionals[0];
      const nextAlias = parsed.positionals[1];
      if (target === undefined || nextAlias === undefined) {
        throw new Error(c.errUsageRename);
      }
      const result = await service.renameAccount(target, nextAlias);
      if (parsed.json) {
        writeJson(stdout, result);
      } else {
        stdout.write(formatRenameResult(result, { color, locale }));
      }
      return 0;
    }

    if (parsed.command === 'remove') {
      const target = parsed.positionals[0];
      if (target === undefined) {
        throw new Error(c.errUsageRemove);
      }
      if (isTTY && parsed.json && !parsed.force) {
        throw new Error(c.errRemoveJsonRequiresForce);
      }
      if (isTTY && !parsed.json && !parsed.force) {
        const list = await service.listAccounts();
        const found = list.accounts.find(
          (a) => a.alias.toLowerCase() === target.toLowerCase() || a.email?.toLowerCase() === target.toLowerCase(),
        );
        const label = found !== undefined ? formatIdentity(found.alias, found.email) : target;
        const confirmed = await askYesNo({ input: stdin, output: stdout }, c.promptConfirmRemove(label), false);
        if (!confirmed) {
          stdout.write(`${muted(GLYPH.dot, color)} ${c.removalCancelled}\n`);
          return 1;
        }
      }
      const result = await service.removeAccount(target);
      if (parsed.json) {
        writeJson(stdout, result);
      } else {
        stdout.write(formatRemoveResult(result, { color, locale }));
      }
      return 0;
    }

    if (parsed.command === 'logout') {
      const result = await service.logoutActiveAccount({
        force: parsed.force,
        discardUnsaved: parsed.discardUnsaved,
        confirmProceed,
      });
      if (parsed.json) {
        writeJson(stdout, result);
      } else {
        stdout.write(formatLogoutResult(result, { color, locale }));
      }
      return 0;
    }

    const report =
      deps.runDoctorFn !== undefined ? await deps.runDoctorFn() : await runDoctor({ keyring, switchHome, env });
    if (parsed.json) {
      writeJson(stdout, report);
    } else {
      const doctorCols =
        typeof (stdout as NodeJS.WriteStream).columns === 'number' ? (stdout as NodeJS.WriteStream).columns : 80;
      const logoMode = isTTY && color && doctorCols >= 58 ? detectTerminalLogoMode({ color, env }) : ('none' as const);
      stdout.write(formatDoctorReport(report, { color, logoMode, locale }));
    }
    return report.ok ? 0 : 1;
  } catch (err: unknown) {
    const detail = sanitizeDiagnosticText(err instanceof Error ? err.message : String(err), 'Command failed.');
    stderr.write(`${danger(GLYPH.fail, color)} ${detail}\n`);
    return 1;
  }
}
