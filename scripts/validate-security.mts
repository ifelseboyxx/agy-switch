import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { parseSync } from 'oxc-parser';

import { isMainEntry } from '../src/core/fs-utils.ts';
import { isRecord } from '../src/core/guards.ts';
import { walkFiles } from './lib/walk-files.mts';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// Allowlist rather than denylist: node:vm, node:worker_threads, node:inspector and future builtins stay out until reviewed.
const ALLOWED_BUILTIN_MODULES: ReadonlySet<string> = new Set([
  'node:child_process',
  'node:crypto',
  'node:fs',
  'node:os',
  'node:path',
  'node:readline',
  'node:url',
]);

const DIST_ENTRIES: readonly string[] = ['dist/cli.mjs', 'dist/index.mjs'];

const FORBIDDEN_PATTERNS: ReadonlyArray<readonly [string, RegExp]> = [
  ['network fetch()', /\bfetch\s*\(/],
  ['Google OAuth client endpoint', /oauth2\.googleapis\.com/i],
  ['Google private cloudcode endpoint', /cloudcode-pa\.googleapis\.com/i],
  ['hardcoded Google OAuth secret prefix', /\bGOCSPX-/],
  ['hardcoded Google OAuth client domain', /apps\.googleusercontent\.com/i],
  ['SIGKILL force termination', /\bSIGKILL\b/],
  ['pkill -9 force termination', /pkill[^\n]*-9/],
  ['taskkill /F force termination', /taskkill[^\n]*\/F/i],
  ['createRequire dynamic module loader', /\bcreateRequire\b/],
  ['process.getBuiltinModule dynamic module loader', /\bgetBuiltinModule\b/],
  ['eval() code execution', /\beval\s*\(/],
  ['Function constructor code execution', /\bFunction\s*\(/],
  ['global WebSocket client', /\bWebSocket\b/],
  ['native binding loader', /\bprocess\s*\.\s*(?:binding|_linkedBinding|dlopen)\b/],
  // Runtime code has no reason to touch globalThis; banning it closes globalThis['fe' + 'tch'] style lookups.
  ['globalThis reference', /\bglobalThis\b/],
];

const LAYER_ORDER: Readonly<Record<string, ReadonlySet<string>>> = {
  types: new Set([]),
  core: new Set(['types', 'core']),
  keyring: new Set(['types', 'core', 'keyring']),
  quota: new Set(['types', 'core', 'quota']),
  store: new Set(['types', 'core', 'quota', 'store']),
  process: new Set(['types', 'core', 'process']),
  service: new Set(['types', 'core', 'keyring', 'store', 'process', 'quota', 'service']),
  cli: new Set(['types', 'core', 'keyring', 'store', 'process', 'quota', 'service', 'cli']),
  root: new Set(['types', 'core', 'keyring', 'store', 'process', 'quota', 'service', 'cli', 'root']),
};

export interface SecurityIssue {
  readonly file: string;
  readonly reason: string;
}

function resolveLayer(relPosix: string): string {
  if (relPosix === 'src/types.ts') return 'types';
  const parts = relPosix.split('/');
  const folder = parts[1];
  if (folder !== undefined && parts.length > 2 && folder in LAYER_ORDER) {
    return folder;
  }
  return 'root';
}

function extractStringLiteral(rawExpression: string): string | null {
  const trimmed = rawExpression.trim();
  const quoted = /^(['"])([^'"\\]+)\1$/.exec(trimmed);
  if (quoted?.[2] !== undefined) return quoted[2];
  const tpl = /^`([^`$\\]+)`$/.exec(trimmed);
  if (tpl?.[1] !== undefined) return tpl[1];
  return null;
}

function checkModuleSpecifier(
  spec: string,
  rel: string,
  layer: { readonly source: string; readonly allowedTargets: ReadonlySet<string> } | null,
  issues: SecurityIssue[],
): void {
  if (!spec.startsWith('./') && !spec.startsWith('../')) {
    if (!spec.startsWith('node:')) {
      issues.push({ file: rel, reason: `third-party runtime dependency import forbidden: ${spec}` });
    } else if (!ALLOWED_BUILTIN_MODULES.has(spec)) {
      issues.push({ file: rel, reason: `builtin module not in allowlist: ${spec}` });
    }
    return;
  }
  if (layer === null) return;
  const targetPosix = path.posix.normalize(path.posix.join(path.posix.dirname(rel), spec));
  const targetLayer = resolveLayer(targetPosix);
  if (!layer.allowedTargets.has(targetLayer)) {
    issues.push({
      file: rel,
      reason: `layer violation: ${layer.source} cannot import ${targetLayer} (${targetPosix})`,
    });
  }
}

const RUNTIME_DEPENDENCY_FIELDS = ['dependencies', 'optionalDependencies', 'peerDependencies'] as const;

function checkPackageRuntimeDependencies(resolvedRoot: string, issues: SecurityIssue[]): void {
  const pkgPath = path.join(resolvedRoot, 'package.json');
  if (!fs.existsSync(pkgPath)) return;
  let parsed: unknown;
  try {
    parsed = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
  } catch (err: unknown) {
    issues.push({ file: 'package.json', reason: `invalid JSON: ${err instanceof Error ? err.message : String(err)}` });
    return;
  }
  if (!isRecord(parsed)) {
    issues.push({ file: 'package.json', reason: 'expected top-level JSON object' });
    return;
  }
  // npm installs optional and peer dependencies by default, so they count as runtime dependencies too.
  for (const field of RUNTIME_DEPENDENCY_FIELDS) {
    const deps = parsed[field];
    if (deps === undefined) continue;
    if (!isRecord(deps)) {
      issues.push({ file: 'package.json', reason: `"${field}" must be omitted or an empty object` });
      continue;
    }
    const names = Object.keys(deps).sort();
    if (names.length > 0) {
      issues.push({ file: 'package.json', reason: `"${field}" are forbidden (found: ${names.join(', ')})` });
    }
  }
}

// `layer` is null for bundled dist output, which has no source layers but must pass the same import and pattern fence.
function scanModule(
  rel: string,
  source: string,
  layer: { readonly source: string; readonly allowedTargets: ReadonlySet<string> } | null,
  issues: SecurityIssue[],
): void {
  for (const [label, pattern] of FORBIDDEN_PATTERNS) {
    if (pattern.test(source)) {
      issues.push({ file: rel, reason: `forbidden pattern detected: ${label}` });
    }
  }

  const parsed = parseSync(rel, source);
  if (parsed.errors.length > 0) {
    issues.push({
      file: rel,
      reason: `AST parse error prevents security inspection: ${parsed.errors.map((e) => e.message).join('; ')}`,
    });
    return;
  }
  for (const imp of parsed.module.staticImports) {
    checkModuleSpecifier(imp.moduleRequest.value, rel, layer, issues);
  }
  for (const exp of parsed.module.staticExports) {
    for (const entry of exp.entries) {
      if (entry.moduleRequest !== null && entry.moduleRequest !== undefined) {
        checkModuleSpecifier(entry.moduleRequest.value, rel, layer, issues);
      }
    }
  }
  for (const dyn of parsed.module.dynamicImports) {
    const expr = source.slice(dyn.moduleRequest.start, dyn.moduleRequest.end);
    const literal = extractStringLiteral(expr);
    if (literal === null) {
      issues.push({ file: rel, reason: `non-literal dynamic import() forbidden: ${expr.trim()}` });
    } else {
      checkModuleSpecifier(literal, rel, layer, issues);
    }
  }
}

export function validateSecurityAndArchitecture(projectRoot: string = root): SecurityIssue[] {
  const resolvedRoot = fs.realpathSync(projectRoot);
  const srcDir = path.join(resolvedRoot, 'src');
  const files = walkFiles(srcDir, resolvedRoot, {
    includeFile: (rel, name) => !rel.includes('/__tests__/') && (name.endsWith('.ts') || name.endsWith('.mts')),
  }).sort();

  const issues: SecurityIssue[] = [];
  checkPackageRuntimeDependencies(resolvedRoot, issues);

  for (const abs of files) {
    const rel = path.relative(resolvedRoot, abs).split(path.sep).join('/');
    const sourceLayer = resolveLayer(rel);
    const layer = { source: sourceLayer, allowedTargets: LAYER_ORDER[sourceLayer] ?? new Set<string>() };
    scanModule(rel, fs.readFileSync(abs, 'utf8'), layer, issues);
  }
  for (const rel of DIST_ENTRIES) {
    const abs = path.join(resolvedRoot, rel);
    if (fs.existsSync(abs)) {
      scanModule(rel, fs.readFileSync(abs, 'utf8'), null, issues);
    }
  }
  return issues;
}

if (isMainEntry(import.meta.url)) {
  const issues = validateSecurityAndArchitecture(root);
  if (issues.length > 0) {
    for (const issue of issues) {
      console.error(`[FAIL] ${issue.file}: ${issue.reason}`);
    }
    process.exit(1);
  }
  console.log('[OK] Zero-network security and architecture checks passed');
}
