import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { chooseAccount, readAccounts, toAccountId, type KnownAccount } from '../../src/main/steam/accounts';
import { isSteamRunning } from '../../src/main/steam/process';

const account = (accountId: number, timestamp = 0, mostRecent = false): KnownAccount => ({
  accountId, personaName: `P${accountId}`, timestamp, mostRecent,
});

describe('toAccountId', () => {
  it('converts exactly where floating point would round', () => {
    expect(toAccountId('76561197960265729')).toBe(1);
    expect(toAccountId('76561197960265731')).toBe(3);
    expect(toAccountId('76561202255233023')).toBe(0xffffffff);
  });
  it.each(['76561197960265728', '76561202255233024', 'abc', ''])('rejects %j', (id) => expect(toAccountId(id)).toBeNull());
});

describe('chooseAccount', () => {
  it('prefers a valid saved choice', () => {
    expect(chooseAccount([account(1, 9, true), account(2)], 2)).toMatchObject({ selectedId: 2, reason: 'saved' });
  });
  it('ignores a saved account that is gone and uses MostRecent over timestamp', () => {
    expect(chooseAccount([account(1, 9), account(2, 1, true)], 7)).toMatchObject({ selectedId: 2, reason: 'most-recent' });
  });
  it('uses the newest timestamp when MostRecent is absent', () => {
    expect(chooseAccount([account(1, 5), account(2, 9)], null)).toMatchObject({ selectedId: 2, reason: 'timestamp' });
  });
  it('asks when timestamps tie, are missing, or there are no accounts', () => {
    for (const list of [[account(1, 5), account(2, 5)], [account(1), account(2)], []]) {
      expect(chooseAccount(list, null)).toMatchObject({ selectedId: null, reason: 'none' });
    }
  });
});

describe('on disk', () => {
  let root: string;
  beforeEach(async () => (root = await mkdtemp(join(tmpdir(), 'el-accounts-'))));
  afterEach(() => rm(root, { recursive: true }));

  it('skips accounts without a userdata folder', async () => {
    await mkdir(join(root, 'config'));
    await mkdir(join(root, 'userdata/1'), { recursive: true });
    await writeFile(
      join(root, 'config/loginusers.vdf'),
      '"users"{"76561197960265729"{"PersonaName" "One" "timestamp" "5"} "76561197960265730"{"PersonaName" "Two"}}',
    );
    expect(await readAccounts(root)).toEqual([{ accountId: 1, personaName: 'One', mostRecent: false, timestamp: 5 }]);
  });

  it('returns nothing without Steam and reports a damaged list', async () => {
    expect(await readAccounts(root)).toEqual([]);
    await mkdir(join(root, 'config'));
    await writeFile(join(root, 'config/loginusers.vdf'), '"users" {');
    await expect(readAccounts(root)).rejects.toMatchObject({ code: 'bad-file' });
  });

  it('detects only this user\'s Steam process, and fails when /proc is unreadable', async () => {
    const uid = process.getuid!();
    await mkdir(join(root, '10'));
    await writeFile(join(root, '10/comm'), 'steamos-manager\n');
    expect(await isSteamRunning(root, uid)).toBe(false);
    await mkdir(join(root, '11'));
    await writeFile(join(root, '11/comm'), 'steam\n');
    expect(await isSteamRunning(root, uid)).toBe(true);
    expect(await isSteamRunning(root, uid + 1)).toBe(false);
    await expect(isSteamRunning(join(root, 'missing'), uid)).rejects.toThrow();
  });
});
