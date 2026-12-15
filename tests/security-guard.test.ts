import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import { validateSecurityAndArchitecture } from '../scripts/validate-security.mts';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

void describe('security and architecture static fence', () => {
  void it('passes cleanly on the repository source tree', () => {
    assert.deepEqual(validateSecurityAndArchitecture(ROOT_DIR), []);
  });

  void it('blocks network module imports, fetch calls, SIGKILL, and reverse layer imports', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-switch-fence-'));
    try {
      fs.mkdirSync(path.join(tmp, 'src', 'core'), { recursive: true });
      fs.mkdirSync(path.join(tmp, 'src', 'cli'), { recursive: true });

      // Positive control: clean module passes.
      fs.writeFileSync(path.join(tmp, 'src', 'core', 'clean.ts'), 'export const OK = 1;\n', 'utf8');
      assert.deepEqual(validateSecurityAndArchitecture(tmp), []);

      // Attack vectors: forbidden network import + fetch + SIGKILL + layer violation.
      fs.writeFileSync(
        path.join(tmp, 'src', 'core', 'bad.ts'),
        [
          "import https from 'node:https';",
          "import { runCli } from '../cli/main.ts';",
          'export const x = [https, runCli, () => fetch("https://example.com"), "SIGKILL"];',
        ].join('\n'),
        'utf8',
      );

      const issues = validateSecurityAndArchitecture(tmp);
      assert.equal(
        issues.some((i) => i.reason.includes('node:https')),
        true,
      );
      assert.equal(
        issues.some((i) => i.reason.includes('fetch()')),
        true,
      );
      assert.equal(
        issues.some((i) => i.reason.includes('SIGKILL')),
        true,
      );
      assert.equal(
        issues.some((i) => i.reason.includes('layer violation')),
        true,
      );
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  void it('blocks re-exports, dynamic imports (including after multi-byte UTF-8), and createRequire', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-switch-fence-dyn-'));
    try {
      fs.mkdirSync(path.join(tmp, 'src', 'core'), { recursive: true });
      fs.mkdirSync(path.join(tmp, 'src', 'cli'), { recursive: true });

      fs.writeFileSync(path.join(tmp, 'src', 'core', 'clean.ts'), 'export const OK = "中文注释正常通过";\n', 'utf8');
      assert.deepEqual(validateSecurityAndArchitecture(tmp), []);

      fs.writeFileSync(
        path.join(tmp, 'src', 'core', 'evasion.ts'),
        [
          '// 多字节中文前缀测试 UTF-16 与 UTF-8 偏移量对齐',
          "export * from 'node:https';",
          "export { runCli } from '../cli/main.ts';",
          "export const loadNet = () => import('node:net');",
          'export const loadDyn = (m: string) => import(m);',
          'export const loadReq = () => createRequire(import.meta.url);',
        ].join('\n'),
        'utf8',
      );

      const issues = validateSecurityAndArchitecture(tmp);
      assert.equal(
        issues.some((i) => i.reason.includes('node:https')),
        true,
      );
      assert.equal(
        issues.some((i) => i.reason.includes('layer violation')),
        true,
      );
      assert.equal(
        issues.some((i) => i.reason.includes('node:net')),
        true,
      );
      assert.equal(
        issues.some((i) => i.reason.includes('non-literal dynamic import')),
        true,
      );
      assert.equal(
        issues.some((i) => i.reason.includes('createRequire')),
        true,
      );
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  void it('blocks aliased node:module imports and indirect getBuiltinModule references after clean control', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-switch-fence-r221-'));
    try {
      fs.mkdirSync(path.join(tmp, 'src', 'core'), { recursive: true });
      fs.writeFileSync(path.join(tmp, 'src', 'core', 'clean.ts'), 'export const SAFE = 42;\n', 'utf8');
      assert.deepEqual(validateSecurityAndArchitecture(tmp), []);

      fs.writeFileSync(
        path.join(tmp, 'src', 'core', 'alias-loader.ts'),
        [
          "import { createRequire as cr } from 'node:module';",
          "export const viaAlias = () => cr(import.meta.url)('node:https');",
        ].join('\n'),
        'utf8',
      );
      fs.writeFileSync(
        path.join(tmp, 'src', 'core', 'indirect-builtin.ts'),
        [
          "const getMod = process['getBuiltinModule'];",
          "export const viaIndirect = () => getMod?.('node:https');",
        ].join('\n'),
        'utf8',
      );

      const issues = validateSecurityAndArchitecture(tmp);
      assert.equal(
        issues.some((i) => i.file.endsWith('alias-loader.ts') && i.reason.includes('node:module')),
        true,
      );
      assert.equal(
        issues.some((i) => i.file.endsWith('indirect-builtin.ts') && i.reason.includes('getBuiltinModule')),
        true,
      );
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  void it('allows only reviewed builtins and blocks code-execution and socket escapes', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-switch-fence-allow-'));
    try {
      fs.mkdirSync(path.join(tmp, 'src', 'core'), { recursive: true });
      fs.writeFileSync(path.join(tmp, 'src', 'core', 'clean.ts'), "import fs from 'node:fs';\nexport const F = fs;\n");
      assert.deepEqual(validateSecurityAndArchitecture(tmp), []);

      fs.writeFileSync(
        path.join(tmp, 'src', 'core', 'escape.ts'),
        [
          "import vm from 'node:vm';",
          "export { Worker } from 'node:worker_threads';",
          'export const a = () => new WebSocket("wss://example.com");',
          'export const b = () => eval("1");',
          'export const c = () => new Function("return 1");',
          'export const d = () => process.binding("tcp_wrap");',
          "export const e = () => (globalThis as Record<string, unknown>)['fe' + 'tch'];",
          'export const f = vm;',
        ].join('\n'),
      );
      const reasons = validateSecurityAndArchitecture(tmp).map((i) => i.reason);
      for (const expected of [
        'not in allowlist: node:vm',
        'not in allowlist: node:worker_threads',
        'WebSocket',
        'eval()',
        'Function constructor',
        'native binding loader',
        'globalThis reference',
      ]) {
        assert.equal(
          reasons.some((r) => r.includes(expected)),
          true,
          expected,
        );
      }
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  void it('rejects runtime dependencies, unparsable sources, and network code in dist', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-switch-fence-dist-'));
    try {
      fs.mkdirSync(path.join(tmp, 'src', 'core'), { recursive: true });
      fs.mkdirSync(path.join(tmp, 'dist'), { recursive: true });
      fs.writeFileSync(path.join(tmp, 'package.json'), JSON.stringify({ dependencies: {} }));
      fs.writeFileSync(path.join(tmp, 'dist', 'cli.mjs'), "import fs from 'node:fs';\nexport const F = fs;\n");
      assert.deepEqual(validateSecurityAndArchitecture(tmp), []);

      fs.writeFileSync(
        path.join(tmp, 'package.json'),
        JSON.stringify({ dependencies: { 'left-pad': '1.0.0' }, optionalDependencies: { 'is-odd': '1.0.0' } }),
      );
      fs.writeFileSync(path.join(tmp, 'src', 'core', 'broken.ts'), 'export const = ;\n');
      fs.writeFileSync(path.join(tmp, 'dist', 'cli.mjs'), 'export const x=()=>fetch("https://example.com");\n');
      const issues = validateSecurityAndArchitecture(tmp);
      assert.equal(
        issues.some((i) => i.file === 'package.json' && i.reason.includes('left-pad')),
        true,
      );
      assert.equal(
        issues.some((i) => i.file === 'package.json' && i.reason.includes('optionalDependencies')),
        true,
      );
      assert.equal(
        issues.some((i) => i.file === 'src/core/broken.ts' && i.reason.includes('AST parse error')),
        true,
      );
      assert.equal(
        issues.some((i) => i.file === 'dist/cli.mjs' && i.reason.includes('fetch()')),
        true,
      );
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
