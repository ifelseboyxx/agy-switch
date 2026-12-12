import assert from 'node:assert/strict';
import { it } from 'node:test';

import { VAULT_KEYRING_SERVICE as VAULT } from '../../core/constants.ts';
import { deleteVaultSecret, readVaultSecret, writeVaultSecret } from '../chunked.ts';
import { createMemoryKeyring } from '../memory.ts';
import { createWindowsKeyring } from '../windows.ts';

const PROFILE = 'email:work@example.com';
const ORIGINAL = 'A'.repeat(3401);
const UPDATED = 'B'.repeat(3401);

for (const failure of ['before commit', 'after commit', 'during readback']) {
  void it(`preserves the referenced generation after a manifest timeout ${failure}`, async () => {
    const base = createMemoryKeyring();
    await writeVaultSecret(base, VAULT, PROFILE, ORIGINAL);
    assert.equal(await readVaultSecret(base, VAULT, PROFILE), ORIGINAL);
    let readback = false;
    const backend = {
      ...base,
      async set(service: string, account: string, secret: string) {
        if (account !== PROFILE) return base.set(service, account, secret);
        if (failure !== 'before commit') await base.set(service, account, secret);
        readback = true;
        throw new Error('manifest timeout');
      },
      get(service: string, account: string) {
        if (readback && failure === 'during readback') return Promise.reject(new Error('keyring unavailable'));
        return base.get(service, account);
      },
    };
    await assert.rejects(() => writeVaultSecret(backend, VAULT, PROFILE, UPDATED), /manifest timeout/);
    if (failure === 'before commit') {
      assert.equal(await readVaultSecret(base, VAULT, PROFILE), ORIGINAL);
      assert.equal(await base.get(VAULT, `${PROFILE}#g.1.0`), null);
    } else {
      assert.equal(await readVaultSecret(base, VAULT, PROFILE), UPDATED);
    }
  });
}

void it('uses one PowerShell cleanup command for all obsolete and sparse chunks', async () => {
  const calls: string[] = [];
  const backend = createWindowsKeyring({
    runCommand: (_command, _args, options) => {
      const script = options?.stdin ?? '';
      calls.push(script);
      return Promise.resolve({ code: 0, stdout: script.includes('::CredRead(') ? 'NOT_FOUND' : 'OK', stderr: '' });
    },
  });
  await writeVaultSecret(backend, VAULT, PROFILE, ORIGINAL);
  assert.equal(calls.length, 5);
  const cleanup = calls.filter((script) => script.includes('::CredDelete('));
  assert.equal(cleanup.length, 1);
  const script = cleanup[0] ?? '';
  for (const suffix of ['#g.0.2', '#g.1.31', '#chunk.31']) {
    assert.ok(script.includes(`${PROFILE}${suffix}`));
  }
  for (const suffix of ['#g.0.0', '#g.0.1']) {
    assert.ok(!script.includes(`${PROFILE}${suffix}'`));
  }
});

void it('removes staged chunks left behind after an inconclusive upgrade from a single item', async () => {
  const base = createMemoryKeyring();
  await writeVaultSecret(base, VAULT, PROFILE, 'small');
  assert.equal(await readVaultSecret(base, VAULT, PROFILE), 'small');
  let failed = false;
  const backend = {
    ...base,
    set(service: string, account: string, secret: string) {
      if (account !== PROFILE) return base.set(service, account, secret);
      failed = true;
      return Promise.reject(new Error('manifest timeout'));
    },
    get(service: string, account: string) {
      if (failed) return Promise.reject(new Error('readback unavailable'));
      return base.get(service, account);
    },
  };
  await assert.rejects(writeVaultSecret(backend, VAULT, PROFILE, UPDATED), /manifest timeout/);
  assert.equal(await readVaultSecret(base, VAULT, PROFILE), 'small');
  assert.ok(await base.get(VAULT, `${PROFILE}#g.0.0`));
  assert.equal(await deleteVaultSecret(base, VAULT, PROFILE), true);
  assert.ok((await base.get(VAULT, `${PROFILE}#g.0.0`)) === null);
  assert.ok((await base.get(VAULT, `${PROFILE}#g.0.1`)) === null);
});

void it('cleans up a chunk that was stored before its write timed out', async () => {
  const base = createMemoryKeyring();
  await writeVaultSecret(base, VAULT, PROFILE, 'small');
  assert.equal(await readVaultSecret(base, VAULT, PROFILE), 'small');
  const backend = {
    ...base,
    async set(service: string, account: string, secret: string) {
      await base.set(service, account, secret);
      if (account.endsWith('#g.0.1')) throw new Error('chunk timeout');
    },
  };
  await assert.rejects(writeVaultSecret(backend, VAULT, PROFILE, ORIGINAL), /chunk timeout/);
  assert.equal(await readVaultSecret(base, VAULT, PROFILE), 'small');
  assert.equal((await base.get(VAULT, `${PROFILE}#g.0.1`)) === null, true);
});

void it('deletes sparse old chunks after a temporary cleanup failure during shrink', async () => {
  const base = createMemoryKeyring();
  await writeVaultSecret(base, VAULT, PROFILE, ORIGINAL);
  await writeVaultSecret(base, VAULT, PROFILE, UPDATED);
  assert.equal(await readVaultSecret(base, VAULT, PROFILE), UPDATED);
  const backend = {
    ...base,
    delete(service: string, account: string) {
      if (account.endsWith('#g.1.1')) return Promise.reject(new Error('locked'));
      return base.delete(service, account);
    },
  };
  await writeVaultSecret(backend, VAULT, PROFILE, 'small');
  const tail = `${PROFILE}#g.1.1`;
  assert.ok(await base.get(VAULT, tail));
  assert.equal(await deleteVaultSecret(base, VAULT, PROFILE), true);
  assert.equal((await base.get(VAULT, tail)) === null, true);
});
