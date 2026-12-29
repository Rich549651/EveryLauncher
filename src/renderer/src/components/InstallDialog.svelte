<script lang="ts">
  import { onMount, tick } from 'svelte';
  import type { AddOn, Game, InstallInfo, StorageLocation } from '../../../shared/domain';
  import { focusContent } from '../input/focus.svelte';
  import { api, app, formatSize, unwrap, type Load } from '../state.svelte';
  import Button from './Button.svelte';
  import Dialog from './Dialog.svelte';

  let { game, onclose }: { game: Game; onclose: () => void } = $props();
  type Details = { info: InstallInfo; addOns: AddOn[]; locations: StorageLocation[] };
  let details = $state.raw<Load<Details>>({ state: 'loading' });
  let open = true;
  const sum = (addOns: AddOn[], key: 'downloadBytes' | 'installBytes') => addOns.reduce((total, addOn) => total + (addOn[key] ?? 0), 0);
  let withAddOns = $state(true);

  const needed = $derived(details.state === 'ready' ? details.data.info.installBytes + sum(withAddOns ? details.data.addOns : [], 'installBytes') : 0);

  async function load() {
    details = { state: 'loading' };
    try {
      const [info, locations] = await Promise.all([unwrap(api.games.installInfo(game.ref)), unwrap(api.games.locations())]);
      // Afterwards, because the store's sign-in may have to be renewed first.
      const addOns = game.addOns ? await unwrap(api.games.addOns(game.ref)) : [];
      details = { state: 'ready', data: { info, addOns, locations } };
    } catch (error) {
      details = { state: 'error', message: (error as Error).message };
    }
    await tick();
    if (open) focusContent(); // move from Cancel to the first choice
  }
  async function install(location: string, addOns: AddOn[]) {
    await app.attempt(api.games.install({ ref: game.ref, location, ...(withAddOns && addOns.length > 0 && { addOns: addOns.map(({ id }) => id) }) }));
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
    {@render choices(details.data)}
  {/if}
  <Button onclick={onclose}>Cancel</Button>
</Dialog>

{#snippet choices({ info, addOns, locations }: Details)}
  <p>Download: {formatSize(info.downloadBytes + sum(withAddOns ? addOns : [], 'downloadBytes'))}. Space needed: {formatSize(needed)}.</p>
  {#if addOns.length > 0}
    <Button role="switch" aria-checked={withAddOns} onclick={() => (withAddOns = !withAddOns)}>
      {addOns.length === 1 ? 'Add-on' : `${addOns.length} add-ons`} ({formatSize(sum(addOns, 'downloadBytes'))}): {withAddOns ? 'included' : 'not included'}
    </Button>
  {/if}
  {#each locations as { id, label, freeBytes }, i (id)}
    {#if freeBytes > needed}
      <Button variant="primary" data-autofocus={i === locations.findIndex((l) => l.freeBytes > needed) || undefined} onclick={() => install(id, addOns)}>{label} ({formatSize(freeBytes)} free)</Button>
    {:else}
      <p class="muted">{label} is too full ({formatSize(freeBytes)} free).</p>
    {/if}
  {/each}
{/snippet}
