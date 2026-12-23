<script lang="ts">
  import { onMount, tick } from 'svelte';
  import type { Game, InstallInfo, StorageLocation } from '../../../shared/domain';
  import { focusContent } from '../input/focus.svelte';
  import { api, app, formatSize, unwrap, type Load } from '../state.svelte';
  import Button from './Button.svelte';
  import Dialog from './Dialog.svelte';

  let { game, onclose }: { game: Game; onclose: () => void } = $props();
  let details = $state.raw<Load<{ info: InstallInfo; locations: StorageLocation[] }>>({ state: 'loading' });
  let open = true;

  async function load() {
    details = { state: 'loading' };
    try {
      const [info, locations] = await Promise.all([unwrap(api.games.installInfo(game.ref)), unwrap(api.games.locations())]);
      details = { state: 'ready', data: { info, locations } };
    } catch (error) {
      details = { state: 'error', message: (error as Error).message };
    }
    await tick();
    if (open) focusContent(); // move from Cancel to the first choice
  }
  async function install(location: string) {
    await app.attempt(api.games.install({ ref: game.ref, location }));
    onclose();
  }
  onMount(() => {
    void load();
    return () => (open = false);
  });
</script>

<Dialog title={`Install ${game.title}?`} {onclose}>
  {#if details.state === 'loading'}
    <p class="muted">Checking the download size</p>
  {:else if details.state === 'error'}
    <p role="alert">{details.message}</p>
    <Button variant="primary" data-autofocus onclick={load}>Try again</Button>
  {:else}
    {@render choices(details.data.info, details.data.locations)}
  {/if}
  <Button onclick={onclose}>Cancel</Button>
</Dialog>

{#snippet choices(info: InstallInfo, locations: StorageLocation[])}
  <p>Download: {formatSize(info.downloadBytes)}. Space needed: {formatSize(info.installBytes)}.</p>
  {#each locations as { id, label, freeBytes } (id)}
    {#if freeBytes > info.installBytes}
      <Button variant="primary" onclick={() => install(id)}>{label} ({formatSize(freeBytes)} free)</Button>
    {:else}
      <p class="muted">{label} is too full ({formatSize(freeBytes)} free).</p>
    {/if}
  {/each}
{/snippet}
