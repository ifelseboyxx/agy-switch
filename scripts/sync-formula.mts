import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { isMainEntry } from '../src/core/fs-utils.ts';

const DEFAULT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const FORMULA_REPO_URL: string = 'https://github.com/ifelseboyxx/agy-switch';
export const FORMULA_ASSET_NAME: string = 'agy-switch.mjs';
export const FORMULA_POSIX_PATH: string = 'Formula/agy-switch.rb';
const FORMULA_REL_PATH = path.join('Formula', 'agy-switch.rb');
const CLI_DIST_REL_PATH = path.join('dist', 'cli.mjs');

export function sha256File(filePath: string): string {
  return createHash('sha256').update(readFileSync(filePath)).digest('hex');
}

export function renderHomebrewFormula(version: string, sha256: string): string {
  return [
    'class AgySwitch < Formula',
    '  desc "Zero-network, OS-keyring-backed multi-account switcher for Google Antigravity"',
    `  homepage "${FORMULA_REPO_URL}"`,
    `  url "${FORMULA_REPO_URL}/releases/download/v${version}/${FORMULA_ASSET_NAME}",`,
    '      using: :nounzip',
    `  sha256 "${sha256}"`,
    '  license "MIT"',
    '',
    '  depends_on "node"',
    '',
    '  def install',
    '    libexec.install "agy-switch.mjs" => "cli.mjs"',
    '    (bin/"agy-switch").write <<~EOS',
    '      #!/bin/sh',
    '      exec "#{formula_opt_bin("node")}/node" "#{libexec}/cli.mjs" "$@"',
    '    EOS',
    '  end',
    '',
    '  test do',
    '    assert_match "agy-switch #{version}", shell_output("#{bin}/agy-switch --version")',
    '  end',
    'end',
    '',
  ].join('\n');
}

export function readExpectedFormula(rootDir: string = DEFAULT_ROOT): {
  readonly version: string;
  readonly sha256: string;
  readonly expected: string;
} {
  const pkgPath = path.join(rootDir, 'package.json');
  const distCliPath = path.join(rootDir, CLI_DIST_REL_PATH);
  if (!existsSync(distCliPath)) {
    throw new Error(`Missing ${CLI_DIST_REL_PATH}; run "pnpm build" first.`);
  }
  const pkg = JSON.parse(readFileSync(pkgPath, 'utf8')) as { version?: string };
  if (typeof pkg.version !== 'string' || pkg.version.length === 0) {
    throw new Error('package.json is missing a valid "version" field.');
  }
  const sha256 = sha256File(distCliPath);
  return {
    version: pkg.version,
    sha256,
    expected: renderHomebrewFormula(pkg.version, sha256),
  };
}

export function checkHomebrewFormula(rootDir: string = DEFAULT_ROOT): string[] {
  const formulaPath = path.join(rootDir, FORMULA_REL_PATH);
  if (!existsSync(formulaPath)) {
    return [`Missing ${FORMULA_REL_PATH} (run "pnpm formula:sync")`];
  }
  const { expected } = readExpectedFormula(rootDir);
  const actual = readFileSync(formulaPath, 'utf8');
  if (actual !== expected) {
    return [`${FORMULA_REL_PATH} is out of sync with package.json / dist/cli.mjs (run "pnpm formula:sync")`];
  }
  return [];
}

export function syncHomebrewFormula(rootDir: string = DEFAULT_ROOT): { version: string; sha256: string } {
  const formulaPath = path.join(rootDir, FORMULA_REL_PATH);
  const { version, sha256, expected } = readExpectedFormula(rootDir);
  mkdirSync(path.dirname(formulaPath), { recursive: true });
  writeFileSync(formulaPath, expected, 'utf8');
  return { version, sha256 };
}

if (isMainEntry(import.meta.url)) {
  const checkOnly = process.argv.includes('--check');
  try {
    if (checkOnly) {
      const errors = checkHomebrewFormula(DEFAULT_ROOT);
      if (errors.length > 0) {
        for (const err of errors) process.stderr.write(`[FAIL] ${err}\n`);
        process.exitCode = 1;
      } else {
        process.stdout.write('[OK] Formula/agy-switch.rb matches package.json and dist/cli.mjs\n');
      }
    } else {
      const { version, sha256 } = syncHomebrewFormula(DEFAULT_ROOT);
      process.stdout.write(`[OK] Updated Formula/agy-switch.rb (v${version}, sha256=${sha256.slice(0, 12)}...)\n`);
    }
  } catch (err: unknown) {
    const detail = err instanceof Error ? err.message : String(err);
    process.stderr.write(`[FAIL] ${detail}\n`);
    process.exitCode = 1;
  }
}
