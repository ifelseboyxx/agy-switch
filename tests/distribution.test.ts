import assert from 'node:assert/strict';
import { execFileSync, execSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import { checkHomebrewFormula, renderHomebrewFormula } from '../scripts/sync-formula.mts';
import { APP_NAME, APP_VERSION } from '../src/core/constants.ts';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BUILT_CLI = path.join(ROOT_DIR, 'dist', 'cli.mjs');
const INSTALL_SH = path.join(ROOT_DIR, 'scripts', 'install.sh');
const INSTALL_PS1 = path.join(ROOT_DIR, 'scripts', 'install.ps1');
const PACKAGE_JSON = path.join(ROOT_DIR, 'package.json');

void describe('distribution artifacts', () => {
  void it('keeps Formula/agy-switch.rb and APP_VERSION synchronized with package.json and dist/cli.mjs', () => {
    const pkg = JSON.parse(fs.readFileSync(PACKAGE_JSON, 'utf8')) as { version?: string };
    assert.equal(pkg.version, APP_VERSION);
    assert.deepEqual(checkHomebrewFormula(ROOT_DIR), []);
  });

  void it('renders a Homebrew-audit-clean formula without redundant version or deprecated Formula[...].opt_bin', () => {
    const rendered = renderHomebrewFormula('1.2.3', 'a'.repeat(64));
    assert.equal(
      rendered.includes('url "https://github.com/ifelseboyxx/agy-switch/releases/download/v1.2.3/agy-switch.mjs",'),
      true,
    );
    assert.equal(rendered.includes('using: :nounzip'), true);
    assert.equal(rendered.includes(`sha256 "${'a'.repeat(64)}"`), true);
    assert.equal(/^\s*version\s+"/m.test(rendered), false);
    assert.equal(rendered.includes('formula_opt_bin("node")'), true);
    assert.equal(rendered.includes('Formula["node"].opt_bin'), false);
  });

  void it('uses a zero-devDependency prepack check that verifies all 4 dist artifacts including types.d.mts', () => {
    const pkg = JSON.parse(fs.readFileSync(PACKAGE_JSON, 'utf8')) as { scripts?: Record<string, string> };
    const prepack = pkg.scripts?.prepack ?? '';
    assert.notEqual(prepack.trim(), 'pnpm build');
    assert.equal(prepack.startsWith('node '), true);
    assert.equal(prepack.includes('dist/cli.mjs'), true);
    assert.equal(prepack.includes('dist/types.d.mts'), true);

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-switch-prepack-'));
    try {
      const distDir = path.join(tmpDir, 'dist');
      fs.mkdirSync(distDir, { recursive: true });
      for (const file of ['cli.mjs', 'index.mjs', 'index.d.mts', 'types.d.mts']) {
        fs.writeFileSync(path.join(distDir, file), '// ok\n', 'utf8');
      }
      // Positive control: all 4 artifacts present -> prepack succeeds.
      execSync(prepack, { cwd: tmpDir, encoding: 'utf8', stdio: 'pipe', timeout: 5000 });

      // Missing dist/types.d.mts must fail prepack.
      fs.unlinkSync(path.join(distDir, 'types.d.mts'));
      assert.throws(() => {
        execSync(prepack, { cwd: tmpDir, encoding: 'utf8', stdio: 'pipe', timeout: 5000 });
      });
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  void it('hardens install.sh and install.ps1 against predictable temp files, reparse ordering, and unowned uninstall', () => {
    const sh = fs.readFileSync(INSTALL_SH, 'utf8');
    assert.equal(sh.includes('.agy-switch.tmp.$$'), false);
    assert.equal(sh.includes('mktemp "${BIN_DIR}/.agy-switch.tmp.XXXXXX"'), true);
    assert.match(sh, /\[WARN\].*--from-main/i);
    assert.equal(sh.indexOf('node "$STAGED" --version') < sh.indexOf('mv -f "$TMP_TARGET" "$TARGET_PATH"'), true);
    assert.equal(sh.indexOf('node "$STAGED" --version') > 0, true);

    const ps1 = fs.readFileSync(INSTALL_PS1, 'utf8');
    assert.equal(ps1.includes('Remove-Item -Recurse -Force $InstallDir'), false);
    assert.equal(ps1.includes('$CliPath, $ShimPath'), true);
    assert.match(ps1, /Write-Warning.*-FromMain/i);
    // ReparsePoint check on $InstallDir must appear before deleting child files.
    const dirReparseIdx = ps1.indexOf('Refusing to uninstall from symlink or reparse point');
    const removeItemIdx = ps1.indexOf('Remove-Item -LiteralPath $OwnedFile');
    assert.equal(dirReparseIdx > 0 && dirReparseIdx < removeItemIdx, true);
    // Staged --version check with explicit $LASTEXITCODE check must happen before copying or mutating PATH.
    const stagedVerIdx = ps1.indexOf('node $Staged --version');
    const setEnvIdx = ps1.indexOf("SetEnvironmentVariable('Path'");
    assert.equal(stagedVerIdx > 0 && stagedVerIdx < setEnvIdx, true);
    // Install verifies target identity before overwriting.
    const installGuardIdx = ps1.lastIndexOf('Assert-OwnedTargets');
    assert.equal(installGuardIdx > stagedVerIdx && installGuardIdx < ps1.indexOf('Copy-Item -Force'), true);
  });

  void it(
    'installs, verifies staged artifact before replacing, and refuses unowned/symlink uninstall in install.sh',
    { skip: process.platform === 'win32' },
    () => {
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-switch-inst-'));
      try {
        const binDir = path.join(tmpDir, 'bin');
        execFileSync('/bin/sh', [INSTALL_SH, '--local', BUILT_CLI, '--bin-dir', binDir], {
          encoding: 'utf8',
          timeout: 8000,
        });

        const installedBin = path.join(binDir, 'agy-switch');
        assert.equal(fs.existsSync(installedBin), true);
        const verOut = execFileSync(installedBin, ['--version'], { encoding: 'utf8', timeout: 5000 });
        assert.equal(verOut.trim(), `${APP_NAME} ${APP_VERSION}`);

        // Installing a broken local file must fail before overwriting the working binary.
        const brokenFile = path.join(tmpDir, 'broken.mjs');
        fs.writeFileSync(brokenFile, 'throw new Error("corrupt download");\n', 'utf8');
        assert.throws(() => {
          execFileSync('/bin/sh', [INSTALL_SH, '--local', brokenFile, '--bin-dir', binDir], {
            encoding: 'utf8',
            stdio: 'pipe',
            timeout: 5000,
          });
        });
        const stillWorking = execFileSync(installedBin, ['--version'], { encoding: 'utf8', timeout: 5000 });
        assert.equal(stillWorking.trim(), `${APP_NAME} ${APP_VERSION}`);

        // Uninstall succeeds on owned agy-switch binary.
        execFileSync('/bin/sh', [INSTALL_SH, '--uninstall', '--bin-dir', binDir], {
          encoding: 'utf8',
          timeout: 5000,
        });
        assert.equal(fs.existsSync(installedBin), false);

        // Uninstall refuses to delete an unrelated foreign file at binDir/agy-switch.
        fs.writeFileSync(installedBin, '#!/bin/sh\necho foreign-tool\n', { mode: 0o755 });
        assert.throws(() => {
          execFileSync('/bin/sh', [INSTALL_SH, '--uninstall', '--bin-dir', binDir], {
            encoding: 'utf8',
            stdio: 'pipe',
            timeout: 5000,
          });
        });
        assert.equal(fs.existsSync(installedBin), true);

        // Install refuses to overwrite the same foreign file.
        assert.throws(() => {
          execFileSync('/bin/sh', [INSTALL_SH, '--local', BUILT_CLI, '--bin-dir', binDir], {
            encoding: 'utf8',
            stdio: 'pipe',
            timeout: 8000,
          });
        }, /does not appear to be an agy-switch binary/);
        assert.equal(fs.readFileSync(installedBin, 'utf8'), '#!/bin/sh\necho foreign-tool\n');

        // Uninstall refuses symlinked binDir (both with and without trailing slash).
        const linkBinDir = path.join(tmpDir, 'link-bin');
        fs.symlinkSync(binDir, linkBinDir);
        for (const candidate of [linkBinDir, `${linkBinDir}/`]) {
          assert.throws(() => {
            execFileSync('/bin/sh', [INSTALL_SH, '--uninstall', '--bin-dir', candidate], {
              encoding: 'utf8',
              stdio: 'pipe',
              timeout: 5000,
            });
          });
        }
      } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      }
    },
  );
});
