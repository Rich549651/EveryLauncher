<script lang="ts">
  import type { Game } from '../../../shared/domain';
  import Button from '../components/Button.svelte';
  import Dialog from '../components/Dialog.svelte';
  import GameCard from '../components/GameCard.svelte';
  import Notice from '../components/Notice.svelte';
  import type { Hints } from '../input/focus.svelte';
  import { app, primaryAction, sameGame } from '../state.svelte';
  import GameDetail from './GameDetail.svelte';

  let { onstores }: { onstores: () => void } = $props();

  let filter = $state('all');
  let filtering = $state(false);
  let focused = $state.raw<Game>();
  let opened = $state.raw<Game>();

  const games = $derived(app.library.state === 'ready' ? app.library.data : []);
  const shown = $derived(games.filter((g) => filter === 'all' || (filter === 'installed' ? g.installed : g.ref.store === filter)));
  const current = $derived(shown.find((g) => sameGame(g.ref, focused?.ref)));
  const openGame = $derived(games.find((g) => sameGame(g.ref, opened?.ref)));
  const filters = $derived([
    { id: 'all', name: 'All games' },
    { id: 'installed', name: 'Installed' },
    ...(app.stores.state === 'ready' ? app.stores.data.filter((s) => s.status.state === 'ready') : []),
  ]);

  export function quick(): void {
    if (current && !app.activeJob(current.ref)) void primaryAction(current)?.run();
  }
  export function openFilter(): void {
    if (games.length > 0) filtering = true;
  }
  export function hints(): Hints {
    const action = current && !app.activeJob(current.ref) ? primaryAction(current) : undefined;
    return {
      ...(action && { quick: action.label }),
      ...(games.length > 0 && { filter: 'Filter' }),
    };
  }
</script>

{#if app.library.state === 'loading'}
  <Notice title="Loading your library" />
{:else if app.library.state === 'error'}
  <Notice title="Your library could not be loaded" text={app.library.message} action="Try again" onaction={() => app.reload(true)} />
{:else if games.length === 0}
  <Notice title="No games yet" text="Sign in to a store to see your games here." action="Go to Stores" onaction={onstores} />
{:else if shown.length === 0}
  <Notice title="No games match this filter" action="Show all games" onaction={() => (filter = 'all')} />
{:else}
  <div class="grid">
    {#each shown as game (`${game.ref.store}:${game.ref.id}`)}
      <GameCard {game} onopen={() => (opened = game)} onfocus={() => (focused = game)} />
    {/each}
  </div>
{/if}

{#if openGame}
  <GameDetail game={openGame} onclose={() => (opened = undefined)} />
{/if}

{#if filtering}
  <Dialog title="Filter games" onclose={() => (filtering = false)}>
    {#each filters as { id, name } (id)}
      <Button
        variant={filter === id ? 'primary' : 'plain'}
        aria-pressed={filter === id}
        data-autofocus={filter === id || undefined}
        onclick={() => { filter = id; filtering = false; }}>{name}</Button>
    {/each}
  </Dialog>
{/if}

<style>
  .grid { display: grid; grid-template-columns: repeat(6, 180px); gap: 24px; }
</style>
