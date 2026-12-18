import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';

import { defaultCommandRunner } from '../command-runner.ts';
import {
  buildOfficialAgyCommand,
  findOfficialAgyBinary,
  partitionPathEntries,
  resolveTrustedCommand,
  trustedSystemDirs,
} from '../executable.ts';

const FAKE_HELPER = 'agy-switch-fake-helper';

function plantFakeHelper(dir: string, marker: string): void {
  fs.writeFileSync(path.join(dir, FAKE_HELPER), `#!/bin/sh\n: > "${marker}"\n`, { mode: 0o755 });
}

void describe('trusted executable resolution', () => {
  void it('separates absolute PATH entries from relative and empty ones', () => {
    assert.deepEqual(partitionPathEntries({ PATH: '/usr/bin:.::bin:/opt/agy' }, 'linux'), {
      trusted: ['/usr/bin', '/opt/agy'],
      rejected: ['.', '', 'bin'],
    });
    assert.deepEqual(
      partitionPathEntries(
        { Path: 'C:\\Windows\\System32;D:/bin;\\\\server\\share;.;tools;D:relative;\\temp;/usr/bin;' },
        'win32',
      ),
      {
        trusted: ['C:\\Windows\\System32', 'D:/bin', '\\\\server\\share'],
        rejected: ['.', 'tools', 'D:relative', '\\temp', '/usr/bin'],
      },
    );
  });

  void it('takes Windows system dirs only from a <drive>:\\Windows SystemRoot', () => {
    assert.deepEqual(trustedSystemDirs({ SystemRoot: 'D:\\Windows' }, 'win32'), [
      'D:\\Windows\\System32',
      'D:\\Windows\\System32\\WindowsPowerShell\\v1.0',
    ]);
    for (const tampered of ['D:\\evil', 'C:\\Users\\me\\Windows', '\\\\server\\Windows', 'Windows']) {
      assert.equal(trustedSystemDirs({ SystemRoot: tampered }, 'win32')[0], 'C:\\Windows\\System32');
    }
  });

  void it('finds helpers only in absolute PATH entries', { skip: process.platform === 'win32' }, () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-switch-exec-'));
    try {
      plantFakeHelper(dir, path.join(dir, 'ran'));
      assert.equal(resolveTrustedCommand(FAKE_HELPER, { PATH: dir }, process.platform), path.join(dir, FAKE_HELPER));
      const relativeDir = path.relative(process.cwd(), dir);
      assert.equal(resolveTrustedCommand(FAKE_HELPER, { PATH: relativeDir }, process.platform), null);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  void it('prefers system directories over a shadowing PATH entry', { skip: process.platform === 'win32' }, () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-switch-exec-shadow-'));
    try {
      fs.writeFileSync(path.join(dir, 'ps'), '#!/bin/sh\n', { mode: 0o755 });
      const resolved = resolveTrustedCommand('ps', { PATH: dir }, process.platform);
      assert.notEqual(resolved, path.join(dir, 'ps'));
      assert.equal(resolved !== null && path.isAbsolute(resolved), true);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  void it(
    'does not execute a helper planted behind a relative PATH entry',
    { skip: process.platform === 'win32' },
    async () => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-switch-exec-run-'));
      const marker = path.join(dir, 'ran');
      try {
        plantFakeHelper(dir, marker);
        const res = await defaultCommandRunner(FAKE_HELPER, [], { env: { PATH: dir } });
        assert.equal(res.code, 0);
        assert.equal(fs.existsSync(marker), true);
        fs.rmSync(marker);

        await assert.rejects(
          () => defaultCommandRunner(FAKE_HELPER, [], { env: { PATH: `.:${path.relative(process.cwd(), dir)}` } }),
          (err: NodeJS.ErrnoException) => err.code === 'ENOENT',
        );
        assert.equal(fs.existsSync(marker), false);
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    },
  );

  void it('builds safe direct and Windows batch command specs for official agy CLI', () => {
    assert.deepEqual(buildOfficialAgyCommand('/usr/local/bin/agy', ['server', 'status'], {}, 'darwin'), {
      command: '/usr/local/bin/agy',
      args: ['server', 'status'],
    });
    assert.deepEqual(buildOfficialAgyCommand('C:\\Tools\\agy.exe', ['server', 'status'], {}, 'win32'), {
      command: 'C:\\Tools\\agy.exe',
      args: ['server', 'status'],
    });

    assert.deepEqual(
      buildOfficialAgyCommand(
        'C:\\Tools\\agy.cmd',
        ['server', 'status'],
        { ComSpec: 'C:\\Windows\\System32\\cmd.exe' },
        'win32',
      ),
      {
        command: 'C:\\Windows\\System32\\cmd.exe',
        args: ['/d', '/s', '/c', '""C:\\Tools\\agy.cmd" server status"'],
        windowsVerbatimArguments: true,
      },
    );

    assert.equal(
      buildOfficialAgyCommand('C:\\Tools\\agy.bat', ['usage', '--json'], { ComSpec: 'C:\\evil\\not-cmd.exe' }, 'win32')
        .command,
      'cmd.exe',
    );

    assert.throws(
      () => buildOfficialAgyCommand('C:\\bad&dir\\agy.cmd', ['server', 'status'], {}, 'win32'),
      /unsafe Windows batch path/i,
    );
    assert.throws(
      () => buildOfficialAgyCommand('C:\\Tools\\agy.cmd', ['server', 'status&calc'], {}, 'win32'),
      /unsafe argument/i,
    );
    assert.throws(
      () => buildOfficialAgyCommand('C:\\Tools\\agy.cmd', ['server', 'has space'], {}, 'win32'),
      /unsafe argument/i,
    );
  });

  void it(
    'discovers official agy binary only from absolute PATH or ~/.local/bin',
    { skip: process.platform === 'win32' },
    () => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-switch-find-agy-'));
      try {
        const localBin = path.join(dir, '.local', 'bin');
        fs.mkdirSync(localBin, { recursive: true });
        const agyBin = path.join(localBin, 'agy');
        fs.writeFileSync(agyBin, '#!/bin/sh\n', { mode: 0o755 });

        assert.equal(findOfficialAgyBinary({ PATH: '', HOME: dir }, process.platform), agyBin);
        assert.equal(
          findOfficialAgyBinary({ PATH: '', HOME: path.relative(process.cwd(), dir) }, process.platform),
          null,
        );
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    },
  );
});
