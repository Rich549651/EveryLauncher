<script lang="ts">
  import { onMount } from 'svelte';
  import type { AddOn, Game } from '../../../shared/domain';
  import { api, app, formatSize, unwrap, type Load } from '../state.svelte';
  import Button from './Button.svelte';
  import Dialog from './Dialog.svelte';

  let { game, onclose }: { game: Game; onclose: () => void } = $props();
  let addOns = $state.raw<Load<AddOn[]>>({ state: 'loading' });
  let removing = $state.raw<AddOn>();

  const missing = $derived(addOns.state === 'ready' ? addOns.data.filter((addOn) => !addOn.installed) : []);
  const total = $derived(missing.reduce((sum, { downloadBytes = 0 }) => sum + downloadBytes, 0));

  onMount(() => {
    void unwrap(api.games.addOns(game.ref)).then(
      (data) => (addOns = { state: 'ready', data }),
      (error: Error) => (addOns = { state: 'error', message: error.message }),
    );
  });

  function install(chosen: AddOn[]) {
    void app.attempt(api.games.installAddOns({ ref: game.ref, addOns: chosen.map(({ id }) => id) }));
    onclose();
  }
  function remove(addOn: string) {
    void app.attempt(api.games.uninstallAddOn({ ref: game.ref, addOn }));
    onclose();
  }
  const describe = ({ installed, installBytes, downloadBytes }: AddOn) =>
    installed ? `Installed${installBytes ? `, ${formatSize(installBytes)}` : ''}. Select to remove.` : `Not installed. Select to download${downloadBytes ? ` ${formatSize(downloadBytes)}` : ''}.`;
</script>

<!-- A new dialog once loaded, so that focus starts on the first choice. -->
{#if addOns.state === 'loading'}
  <Dialog title={`${game.title} add-ons`} {onclose}>
    <p class="muted">Checking your add-ons</p>
    <Button onclick={onclose}>Back</Button>
  </Dialog>
{:else}
  <Dialog title={`${game.title} add-ons`} {onclose}>
    {#if addOns.state === 'error'}<p role="alert">{addOns.message}</p>
    {:else}
      {#if missing.length > 1}<Button variant="primary" onclick={() => install(missing)}>Install all {missing.length} ({formatSize(total)})</Button>{/if}
      {#each addOns.data as addOn (addOn.id)}
        <button type="button" class="add-on" onclick={() => (addOn.installed ? (removing = addOn) : install([addOn]))}>
          <strong>{addOn.title}</strong>
          <span>{describe(addOn)}</span>
        </button>
      {/each}
    {/if}
    <Button onclick={onclose}>Back</Button>
  </Dialog>
{/if}

{#if removing}
  <Dialog title={`Remove ${removing.title}?`} onclose={() => (removing = undefined)}>
    <p>Saves made with this add-on may not open without it. You can install it again at any time.</p>
    <div class="row">
      <Button data-autofocus onclick={() => (removing = undefined)}>Cancel</Button>
      <Button variant="danger" onclick={() => remove(removing!.id)}>Remove</Button>
    </div>
  </Dialog>
{/if}

<style>
  .add-on { display: grid; gap: 4px; min-height: 72px; padding: 12px 24px; border: 0; border-radius: var(--radius); background: var(--surface-2); text-align: left; }
</style>
