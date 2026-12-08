#!/usr/bin/env node
import { runCli } from './cli/main.ts';
import { sanitizeDiagnosticText } from './core/guards.ts';

void runCli(process.argv.slice(2))
  .then((code) => {
    if (code !== 0) process.exitCode = code;
  })
  .catch((err: unknown) => {
    const detail = sanitizeDiagnosticText(err instanceof Error ? err.message : String(err), 'Unexpected CLI failure.');
    process.stderr.write(`✗ ${detail}\n`);
    process.exitCode = 1;
  });
