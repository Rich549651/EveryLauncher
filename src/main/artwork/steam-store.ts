import { z } from 'zod';

const answer = z.object({ items: z.array(z.object({ id: z.number().int(), type: z.string(), name: z.string() })) });
/** Stores write names differently: trademark signs, dashes, capitals. */
const simple = (title: string) => title.replace(/[™®©]/g, '').normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

export const STEAM_SEARCH = 'https://store.steampowered.com/api/storesearch/';

/** The Steam id of the game with exactly this title. For stores whose own ids the games database does not know. */
export async function findOnSteam(title: string, ask: (url: string) => Promise<Response>, server = STEAM_SEARCH): Promise<string | null> {
  const wanted = simple(title);
  if (!wanted) return null;
  const response = await ask(`${server}?${new URLSearchParams({ term: wanted, l: 'english', cc: 'US' })}`);
  if (!response.ok) return null;
  const { items } = answer.parse(await response.json());
  const match = items.find(({ type, name }) => type === 'app' && simple(name) === wanted);
  return match ? String(match.id) : null;
}
