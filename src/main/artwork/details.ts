import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { z } from 'zod';
import type { GameDetails, GameRef, StoreId } from '../../shared/domain';
import { AppError } from '../errors';
import { findOnSteam } from './steam-store';
import { atomicWrite, readIfExists } from '../runtime/fs';

const TIMEOUT = 8_000;
const TRIES = 3;
const MAX_AGE = 30 * 24 * 60 * 60_000;
const MAX_SHOTS = 8;
const MAX_TEXT = 2000;

/** What is saved for each game. Pictures are addresses, which the page never sees. */
const savedSchema = z.object({
  at: z.number(),
  description: z.string().optional(),
  developers: z.array(z.string()),
  publishers: z.array(z.string()),
  genres: z.array(z.string()),
  modes: z.array(z.string()),
  released: z.string().optional(),
  score: z.number().optional(),
  hero: z.string().optional(),
  cover: z.string().optional(),
  shots: z.array(z.object({ small: z.string(), full: z.string() })),
});
export type SavedDetails = z.infer<typeof savedSchema>;

const translated = z.record(z.string(), z.string()).nullish().catch(null);
const picture = z.object({ url_format: z.string() }).nullish().catch(null);
const named = z.array(z.object({ name: z.union([z.string(), z.record(z.string(), z.string())]) })).nullish().catch(null);
const answerSchema = z.object({
  summary: translated,
  game: z.object({
    summary: translated,
    developers: named,
    publishers: named,
    genres: named,
    game_modes: named,
    first_release_date: z.string().nullish().catch(null),
    aggregated_rating: z.number().nullish().catch(null),
    background: picture,
    vertical_cover: picture,
    screenshots: z.array(z.object({ url_format: z.string() })).nullish().catch(null),
  }),
});

const english = (text: z.infer<typeof translated>) => (text?.['en-US'] || text?.['*'] || '').trim();
const names = (list: z.infer<typeof named>) => (list ?? []).slice(0, 4).map(({ name }) => (typeof name === 'string' ? name : english(name))).filter(Boolean);
/** The database resizes pictures when asked by name. */
const sized = (format: string, size: string) => format.replace('{formatter}', size).replace('{ext}', 'jpg');

function shorten(text: string): string {
  const tidy = text.replace(/[^\S\n]+/g, ' ').replace(/ ?\n\s*/g, '\n\n');
  return tidy.length <= MAX_TEXT ? tidy : `${tidy.slice(0, MAX_TEXT).replace(/\s+\S*$/, '')}…`;
}

/**
 * Descriptions and screenshots from GOG's public games database, which also knows the games of
 * other stores. It and Steam's search are only told which game, never who is asking.
 */
export class Details {
  private readonly pending = new Map<string, Promise<SavedDetails>>();

  constructor(
    private readonly dir: string,
    private readonly server: string,
    /** For stores whose ids the database does not know: those games are found by their title. */
    private readonly byTitle: { title: (ref: GameRef) => Promise<string | undefined>; search: string } | null = null,
    private readonly get: typeof fetch = fetch,
    private readonly pause = 1000,
  ) {}

  async clear(store: StoreId): Promise<void> {
    await rm(join(this.dir, store), { recursive: true, force: true });
  }

  /** Saved for a month, and longer when the database cannot be reached. */
  async find(ref: GameRef): Promise<SavedDetails> {
    const file = join(this.dir, ref.store, `${ref.id}.json`);
    const saved = await this.read(file);
    if (saved && Date.now() - saved.at < MAX_AGE) return saved;
    let task = this.pending.get(file);
    if (!task) {
      task = this.fetch(ref)
        .then(async (details) => {
          await atomicWrite(file, JSON.stringify(details));
          return details;
        })
        .finally(() => this.pending.delete(file));
      this.pending.set(file, task);
    }
    return saved ? task.catch(() => saved) : task;
  }

  private async read(file: string): Promise<SavedDetails | null> {
    try {
      return savedSchema.parse(JSON.parse((await readIfExists(file))!.toString('utf8')));
    } catch {
      return null; // only a cache
    }
  }

  /** Wi-Fi is often not ready yet just after the Deck wakes up, so one failure means little. */
  private async ask(url: string): Promise<Response> {
    for (let tries = 1; ; tries++) {
      try {
        const response = await this.get(url, { signal: AbortSignal.timeout(TIMEOUT) });
        if (response.ok || response.status === 404) return response;
        throw new Error(`HTTP ${response.status}`);
      } catch (error) {
        if (tries >= TRIES) throw error;
        await sleep(this.pause * tries);
      }
    }
  }

  private async release(ref: GameRef): Promise<string | null> {
    const title = await this.byTitle?.title(ref);
    if (!title) return `${ref.store}/external_releases/${encodeURIComponent(ref.id)}`;
    const steam = await findOnSteam(title, (url) => this.ask(url), this.byTitle!.search);
    return steam && `steam/external_releases/${steam}`;
  }

  private async fetch(ref: GameRef): Promise<SavedDetails> {
    const nothing = { at: Date.now(), developers: [], publishers: [], genres: [], modes: [], shots: [] };
    try {
      const release = await this.release(ref);
      if (!release) return nothing;
      const response = await this.ask(`${this.server}/platforms/${release}`);
      if (response.status === 404) return nothing;
      const { summary, game } = answerSchema.parse(await response.json());
      const description = english(summary) || english(game.summary);
      return {
        ...nothing,
        ...(description && { description: shorten(description) }),
        developers: names(game.developers),
        publishers: names(game.publishers),
        genres: names(game.genres),
        modes: names(game.game_modes),
        ...(game.first_release_date && { released: game.first_release_date.slice(0, 10) }),
        ...(game.aggregated_rating && { score: Math.round(game.aggregated_rating) }),
        ...(game.background && { hero: sized(game.background.url_format, '_1600') }),
        ...(game.vertical_cover && { cover: sized(game.vertical_cover.url_format, '') }),
        shots: (game.screenshots ?? []).slice(0, MAX_SHOTS).map(({ url_format }) => ({ small: sized(url_format, '_ggvgm_2x'), full: sized(url_format, '') })),
      };
    } catch {
      throw new AppError('unavailable', 'The description could not be loaded.', true);
    }
  }
}

/** For the page: the same, without addresses. `hero` can also be the store's own picture. */
export function forPage({ description, developers, publishers, genres, modes, released, score, shots }: SavedDetails, hero: boolean): GameDetails {
  return { description, developers, publishers, genres, modes, released, score, hero, screenshots: shots.length };
}
