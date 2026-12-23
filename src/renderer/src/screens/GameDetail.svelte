<script lang="ts">
  import type { Game } from '../../../shared/domain';
  import Button from '../components/Button.svelte';
  import Dialog from '../components/Dialog.svelte';
  import Progress from '../components/Progress.svelte';
  import { api, app, formatSize, KIND, primaryAction } from '../state.svelte';

  let { game, onclose }: { game: Game; onclose: () => void } = $props();
  let confirming = $state(false);
  let stopping = $state(false);
  let adding = $state(false);
  let updating = $state(false);

  const store = $derived(app.store(game.ref.store));
  const job = $derived(app.activeJob(game.ref));
  const primary = $derived(primaryAction(game));
  const removeLabel = $derived(store?.capabilities.uninstall === 'via-launcher' ? `Open ${store.clientName} to uninstall` : 'Uninstall');

  async function addToSteam() {
    if (adding) return;
    adding = true;
    const added = (await app.attempt(api.steam.addShortcut(game.ref).then((r) => (r.ok ? { ok: true as const, data: true } : r)))) ?? false;
    await app.reload();
    adding = false;
    if (added) await updateArtwork(`${game.title} is now in your Steam library`);
  }
  async function updateArtwork(done = '') {
    if (updating) return;
    updating = true;
    if (done) app.notify(done);
    const result = await app.attempt(api.steam.applyArtwork(game.ref));
    updating = false;
    if (!result) return;
    const { saved, kept, keyRejected } = result;
    const text = saved > 0 ? 'artwork saved' : kept > 0 ? 'your own artwork was kept' : 'no artwork was found';
    app.notify(`${done || game.title}: ${text}${keyRejected ? '. SteamGridDB did not accept your key' : ''}`);
  }
  async function discard() {
    await app.attempt(api.games.discard(game.ref));
    await app.reload();
  }
</script>

<Dialog page title={game.title} {onclose}>
  <p class="muted">
    {store?.name ?? game.ref.store} · {game.installed ? 'Installed' : game.partial ? 'Partly downloaded' : 'Not installed'}
    {#if game.sizeBytes}· {formatSize(game.sizeBytes)}{/if}
    {#if game.update === 'available'}· Update available{/if}
    {#if game.inSteam}· In Steam{/if}
    {#if game.cloudSaves}· {game.cloudSaves === 'waiting' ? 'Cloud saves not synced yet' : 'Cloud saves'}{/if}
    {#if store?.demo}· Demo data{/if}
  </p>
  {#if job?.kind === 'launch' && !job.stage}
    <p>Playing now. The first start can take a few minutes while Proton is set up.</p>
    <div class="row"><Button data-autofocus onclick={() => (stopping = true)}>Stop game</Button></div>
  {:else if job}
    <Progress value={job.progress} label={job.stage ?? KIND[job.kind]} />
    <div class="row"><Button onclick={() => app.attempt(api.jobs.cancel(job.id))}>Cancel {KIND[job.kind].toLowerCase()}</Button></div>
  {:else}
    {#if game.update === 'unfinished'}<p>An update was interrupted. Finish it to play this game again.</p>{/if}
    <div class="row">
      {#if primary}<Button variant="primary" data-autofocus onclick={primary.run}>{primary.label}</Button>{/if}
      {#if game.update === 'available'}<Button onclick={() => app.attempt(api.games.update(game.ref))}>Update</Button>{/if}
      {#if game.installed && !game.inSteam && store && !store.demo}<Button onclick={addToSteam}>{adding ? 'Adding to Steam' : 'Add to Steam'}</Button>{/if}
      {#if game.installed && game.inSteam}<Button onclick={() => updateArtwork()}>{updating ? 'Updating artwork' : 'Update Steam artwork'}</Button>{/if}
      {#if game.installed && game.cloudSaves === 'waiting'}<Button onclick={() => app.attempt(api.games.syncSaves({ ref: game.ref }))}>Sync saves</Button>{/if}
      {#if game.installed}<Button onclick={() => (confirming = true)}>{removeLabel}</Button>{/if}
      {#if game.partial}<Button onclick={discard}>Delete partial download</Button>{/if}
      {#if !primary}<Button onclick={onclose}>Back to library</Button>{/if}
    </div>
  {/if}
</Dialog>

{#if stopping && job?.kind === 'launch'}
  <Dialog title={`Stop ${game.title}?`} onclose={() => (stopping = false)}>
    <p>Anything you have not saved in the game will be lost.</p>
    <div class="row">
      <Button data-autofocus onclick={() => (stopping = false)}>Keep playing</Button>
      <Button variant="danger" onclick={() => { stopping = false; void app.attempt(api.jobs.cancel(job.id)); }}>Stop game</Button>
    </div>
  </Dialog>
{/if}

{#if confirming}
  <Dialog title={`Uninstall ${game.title}?`} onclose={() => (confirming = false)}>
    <p>Its game files will be removed from this device.{#if game.inSteam} Its Steam shortcut stays until you remove it in Steam.{/if}</p>
    <div class="row">
      <Button data-autofocus onclick={() => (confirming = false)}>Cancel</Button>
      <Button variant="danger" onclick={() => { confirming = false; void app.attempt(api.games.uninstall(game.ref)); }}>{removeLabel}</Button>
    </div>
  </Dialog>
{/if}
