<script lang="ts">
  import type { Game } from '../../../shared/domain';
  import Button from '../components/Button.svelte';
  import Dialog from '../components/Dialog.svelte';
  import Progress from '../components/Progress.svelte';
  import { api, app, KIND, primaryAction } from '../state.svelte';

  let { game, onclose }: { game: Game; onclose: () => void } = $props();
  let confirming = $state(false);

  const store = $derived(app.store(game.ref.store));
  const job = $derived(app.activeJob(game.ref));
  const primary = $derived(primaryAction(game));
  const removeLabel = $derived(store?.capabilities.uninstall === 'via-launcher' ? `Open ${store.clientName} to uninstall` : 'Uninstall');
</script>

<Dialog page title={game.title} {onclose}>
  <p class="muted">
    {store?.name ?? game.ref.store} · {game.installed ? 'Installed' : 'Not installed'}
    {#if game.sizeBytes}· {Math.round(game.sizeBytes / 1024 ** 3)} GB{/if}
    {#if store?.demo}· Demo data{/if}
  </p>
  {#if job}
    <Progress value={job.progress} label={KIND[job.kind]} />
    <div class="row"><Button onclick={() => app.attempt(api.jobs.cancel(job.id))}>Cancel {KIND[job.kind].toLowerCase()}</Button></div>
  {:else if !primary}
    <p>Installing and playing {store?.name} games is coming in a later version.</p>
    <div><Button onclick={onclose}>Back to library</Button></div>
  {:else}
    <div class="row">
      <Button variant="primary" data-autofocus onclick={primary.run}>{primary.label}</Button>
      {#if game.installed}<Button onclick={() => (confirming = true)}>{removeLabel}</Button>{/if}
    </div>
  {/if}
</Dialog>

{#if confirming}
  <Dialog title={`Uninstall ${game.title}?`} onclose={() => (confirming = false)}>
    <p>Its game files will be removed from this device.</p>
    <div class="row">
      <Button data-autofocus onclick={() => (confirming = false)}>Cancel</Button>
      <Button variant="danger" onclick={() => { confirming = false; void app.attempt(api.games.uninstall(game.ref)); }}>{removeLabel}</Button>
    </div>
  </Dialog>
{/if}
