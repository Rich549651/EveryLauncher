import { stat } from 'node:fs/promises';
import { join } from 'node:path';
import type { SteamAccount, SteamAccounts } from '../../shared/domain';
import { AppError } from '../errors';
import { readIfExists } from '../runtime/fs';
import { parseText } from './vdf/text';

const STEAM_ID_BASE = 76561197960265728n;

export interface KnownAccount extends SteamAccount {
  mostRecent: boolean;
  timestamp: number;
}

/** SteamID64 values exceed Number.MAX_SAFE_INTEGER, so convert with BigInt. */
export function toAccountId(steamId64: string): number | null {
  if (!/^\d{17}$/.test(steamId64)) return null;
  const id = BigInt(steamId64) - STEAM_ID_BASE;
  return id > 0n && id <= 0xffffffffn ? Number(id) : null;
}

/** Accounts that have signed in here and have a userdata folder. */
export async function readAccounts(steamRoot: string): Promise<KnownAccount[]> {
  const raw = await readIfExists(join(steamRoot, 'config/loginusers.vdf'));
  if (!raw) return [];
  let users;
  try {
    users = parseText(raw.toString('utf8')).get('users');
  } catch {
    throw new AppError('bad-file', "Steam's account list could not be read.");
  }
  if (!(users instanceof Map)) return [];
  const accounts: KnownAccount[] = [];
  for (const [steamId, fields] of users) {
    const accountId = toAccountId(steamId);
    if (accountId === null || !(fields instanceof Map)) continue;
    const folder = await stat(join(steamRoot, 'userdata', String(accountId))).catch(() => null);
    if (!folder?.isDirectory()) continue;
    const persona = fields.get('personaname');
    accounts.push({
      accountId,
      personaName: typeof persona === 'string' && persona ? persona : `Account ${accountId}`,
      mostRecent: fields.get('mostrecent') === '1',
      timestamp: Number(fields.get('timestamp')) || 0,
    });
  }
  return accounts;
}

/** Saved choice, then MostRecent, then newest timestamp. Never guesses on a tie. */
export function chooseAccount(accounts: readonly KnownAccount[], savedId: number | null): SteamAccounts {
  const pick = (selectedId: number | null, reason: SteamAccounts['reason']): SteamAccounts => ({
    accounts: accounts.map(({ accountId, personaName }) => ({ accountId, personaName })),
    selectedId,
    reason,
  });
  if (accounts.some((a) => a.accountId === savedId)) return pick(savedId, 'saved');
  if (accounts.length === 1) return pick(accounts[0]!.accountId, 'only');
  const recent = accounts.filter((a) => a.mostRecent);
  if (recent.length === 1) return pick(recent[0]!.accountId, 'most-recent');
  // Recent SteamOS builds omit MostRecent and only keep a timestamp.
  const newest = Math.max(0, ...accounts.map((a) => a.timestamp));
  const latest = accounts.filter((a) => a.timestamp === newest);
  if (newest > 0 && latest.length === 1) return pick(latest[0]!.accountId, 'timestamp');
  return pick(null, 'none');
}
