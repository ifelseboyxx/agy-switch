import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { describe, it } from 'node:test';

import {
  ANTIGRAVITY_KEYRING_ACCOUNT,
  ANTIGRAVITY_KEYRING_SERVICE,
  GO_KEYRING_BASE64_PREFIX,
} from '../../core/constants.ts';
import { createMemoryKeyring } from '../../keyring/memory.ts';
import { createAccountSwitcherService } from '../../service/switcher.ts';
import type { AccountSwitcherService } from '../../types.ts';
import { runCliGuidedAdd } from '../guided-add.ts';
import { askLine } from '../prompts.ts';

function makeBlob(email: string, rt: string): string {
  const json = JSON.stringify({
    token: { access_token: `at-${rt}`, refresh_token: rt },
    auth_method: 'consumer',
    id_token_email: email,
  });
  return `${GO_KEYRING_BASE64_PREFIX}${Buffer.from(json, 'utf8').toString('base64')}`;
}

function makeFakeTtyStreams(): {
  stdin: NodeJS.ReadStream;
  stdout: NodeJS.WriteStream;
} {
  const input = new PassThrough();
  const output = new PassThrough();
  const stdin = Object.assign(input, {
    isTTY: true,
    isRaw: false,
    setRawMode(mode: boolean) {
      this.isRaw = mode;
      return this;
    },
  }) as unknown as NodeJS.ReadStream;
  const stdout = Object.assign(output, {
    isTTY: true,
    columns: 100,
    rows: 30,
  }) as unknown as NodeJS.WriteStream;
  return { stdin, stdout };
}

void describe('CLI prompts and guided add cancellation', () => {
  void it('cancels askLine on Esc when cancelOnEsc is enabled after verifying normal text baseline', async () => {
    const okIn = new PassThrough();
    const okOut = new PassThrough();
    const okPromise = askLine({ input: okIn, output: okOut }, 'Alias: ', { cancelOnEsc: true });
    okIn.write('work\n');
    assert.equal(await okPromise, 'work');

    const escIn = new PassThrough();
    const escOut = new PassThrough();
    const escPromise = askLine({ input: escIn, output: escOut }, 'Alias: ', { cancelOnEsc: true });
    escIn.write('\u001b');
    assert.equal(await escPromise, null);
  });

  void it('rolls back prepared session when SIGINT arrives during prepareAddAccount in CLI guided add', async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-switch-cli-add-r208-'));
    try {
      const keyring = createMemoryKeyring();
      const blobA = makeBlob('alice@example.com', 'rt-alice');
      await keyring.set(ANTIGRAVITY_KEYRING_SERVICE, ANTIGRAVITY_KEYRING_ACCOUNT, blobA);
      const baseSvc = createAccountSwitcherService({
        keyring,
        switchHome: home,
        detectProcesses: () => Promise.resolve([]),
        readPassiveQuota: () => null,
      });
      await baseSvc.saveCurrentAccount({ alias: 'alice' });

      let releasePrepare: (() => void) | null = null;
      let rollbackCount = 0;
      const wrappedSvc: AccountSwitcherService = {
        ...baseSvc,
        async prepareAddAccount(opts) {
          const prepared = await baseSvc.prepareAddAccount(opts);
          await new Promise<void>((resolve) => {
            releasePrepare = resolve;
          });
          return prepared;
        },
        async rollbackAddAccount(prepared) {
          rollbackCount += 1;
          return baseSvc.rollbackAddAccount(prepared);
        },
      };

      const { stdin, stdout } = makeFakeTtyStreams();
      const addPromise = runCliGuidedAdd(wrappedSvc, stdin, stdout, {
        force: true,
        discardUnsaved: false,
        json: false,
        color: false,
        reducedMotion: true,
        interactive: true,
      });

      await new Promise((r) => setTimeout(r, 20));
      assert.ok(releasePrepare !== null);
      process.emit('SIGINT', 'SIGINT');
      (releasePrepare as () => void)();

      const code = await addPromise;
      assert.equal(code, 1);
      assert.equal(rollbackCount, 1);
      assert.equal(await keyring.get(ANTIGRAVITY_KEYRING_SERVICE, ANTIGRAVITY_KEYRING_ACCOUNT), blobA);
    } finally {
      fs.rmSync(home, { recursive: true, force: true });
    }
  });
});
