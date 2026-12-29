<script lang="ts">
  import { onMount } from 'svelte';
  import type { Game, GameDetails } from '../../../shared/domain';
  import AddOns from '../components/AddOns.svelte';
  import Button from '../components/Button.svelte';
  import Dialog from '../components/Dialog.svelte';
  import Progress from '../components/Progress.svelte';
  import SaveBackups from '../components/SaveBackups.svelte';
  import Screenshots from '../components/Screenshots.svelte';
  import { api, app, formatSize, hueOf, KIND, pictureUrl, primaryAction, unwrap, type Load } from '../state.svelte';

  let { game, onclose }: { game: Game; onclose: () => void } = $props();
  let confirming = $state(false);
  let stopping = $state(false);
  let restoring = $state(false);
  let extending = $state(false);
  let removing = $state(false);
  let adding = $state(false);
  let updating = $state(false);
  let details = $state.raw<Load<GameDetails>>({ state: 'loading' });
  let heroShown = $state(false);
  let viewing = $state<number>();

  const store = $derived(app.store(game.ref.store));
  const job = $derived(app.activeJob(game.ref));
  const primary = $derived(primaryAction(game));
  const removeLabel = $derived(store?.capabilities.uninstall === 'via-launcher' ? `Open ${store.clientName} to uninstall` : 'Uninstall');

  const about = $derived(details.state === 'ready' ? details.data : undefined);
  const hue = $derived(hueOf(game.title));
  const shots = $derived(Array.from({ length: about?.screenshots ?? 0 }, (_, i) => i));
  const facts = $derived(
    about
      ? ([
          ['Developer', about.developers.join(', ')],
          ['Publisher', about.publishers.join(', ')],
          ['Released', about.released && new Date(about.released).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' })],
          ['Genre', about.genres.join(', ')],
          ['Players', about.modes.join(', ')],
          ['Critics', about.score && `${about.score} out of 100`],
        ] as const).filter(([, value]) => value)
      : [],
  );

  function describe() {
    details = { state: 'loading' };
    void unwrap(api.library.details(game.ref)).then(
      (data) => (details = { state: 'ready', data }),
      (error: Error) => (details = { state: 'error', message: error.message }),
    );
  }
  onMount(describe);

  function uninstall() {
    if (store?.capabilities.uninstall === 'via-launcher') void app.attempt(api.stores.open(store.id));
    else confirming = true;
  }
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
  async function keepInSteam() {
    await app.attempt(api.steam.keepShortcut(game.ref));
    await app.reload();
  }
  async function discard() {
    await app.attempt(api.games.discard(game.ref));
    await app.reload();
  }
</script>

{#snippet hero()}
  <div class="hero" aria-hidden="true" style:background={`linear-gradient(160deg, hsl(${hue} 45% 26%), hsl(${(hue + 50) % 360} 50% 12%))`}>
    {#if about?.hero}<img class={{ shown: heroShown }} src={pictureUrl('hero', game.ref)} alt="" onload={() => (heroShown = true)} />{/if}
  </div>
{/snippet}

<Dialog page title={game.title} {hero} {onclose}>
  <p class="status">
    {store?.name ?? game.ref.store} · {game.installed ? 'Installed' : game.partial ? 'Partly downloaded' : 'Not installed'}
    {#if game.sizeBytes}· {formatSize(game.sizeBytes)}{/if}
    {#if game.update === 'available'}· Update available{/if}
    {#if game.inSteam}· {game.leavingSteam ? 'In Steam until the next restart' : 'In Steam'}{/if}
    {#if game.cloudSaves}· {game.cloudSaves === 'waiting' ? 'Cloud saves not synced yet' : 'Cloud saves'}{/if}
    {#if store?.demo}· Demo data{/if}
  </p>
  <div class="stack actions" data-group>
    {#if job?.kind === 'launch' && !job.stage}
      <p>Playing now. The first start can take a few minutes while Proton is set up.</p>
      <div class="row"><Button data-autofocus onclick={() => (stopping = true)}>Stop game</Button></div>
    {:else if job}
      <Progress value={job.progress} label={job.stage ?? KIND[job.kind]} />
      <div class="row"><Button onclick={() => app.attempt(api.jobs.cancel(job.id))}>Cancel {KIND[job.kind].toLowerCase()}</Button></div>
    {:else}
      {#if game.update === 'unfinished'}<p>An update was interrupted. Finish it to play this game again.</p>{/if}
      {#if game.update === 'add-ons'}<p>An add-on was not finished. Finish it or delete it to play this game again.</p>{/if}
      <div class="row">
        {#if primary}<Button variant="primary" data-autofocus onclick={primary.run}>{primary.label}</Button>{/if}
        {#if game.update === 'available'}<Button onclick={() => app.attempt(api.games.update(game.ref))}>Update</Button>{/if}
        {#if game.update === 'add-ons'}<Button onclick={discard}>Delete unfinished add-on</Button>
        {:else if game.installed && game.addOns && game.update !== 'unfinished'}<Button onclick={() => (extending = true)}>Add-ons</Button>{/if}
        {#if game.installed && !game.inSteam && store && !store.demo}<Button onclick={addToSteam}>{adding ? 'Adding to Steam' : 'Add to Steam'}</Button>{/if}
        {#if game.installed && game.inSteam && !game.leavingSteam}<Button onclick={() => updateArtwork()}>{updating ? 'Updating artwork' : 'Update Steam artwork'}</Button>{/if}
        {#if game.leavingSteam}<Button onclick={keepInSteam}>Keep in Steam</Button>
        {:else if game.inSteam}<Button onclick={() => (removing = true)}>Remove from Steam</Button>{/if}
        {#if game.installed && game.cloudSaves === 'waiting'}<Button onclick={() => app.attempt(api.games.syncSaves({ ref: game.ref }))}>Sync saves</Button>{/if}
        {#if game.installed && game.cloudSaves}<Button onclick={() => (restoring = true)}>Save backups</Button>{/if}
        {#if game.installed}<Button onclick={uninstall}>{removeLabel}</Button>{/if}
        {#if game.partial}<Button onclick={discard}>Delete partial download</Button>{/if}
        {#if !primary}<Button onclick={onclose}>Back to library</Button>{/if}
      </div>
    {/if}
  </div>
  <div class="about">
    {#if details.state === 'error'}<div class="row"><p class="muted">{details.message}</p><Button onclick={describe}>Try again</Button></div>
    {:else if details.state === 'loading'}<p class="muted">Loading the description</p>
    {:else if about}<p class={['text', !about.description && 'muted']}>{about.description ?? 'No description is available for this game.'}</p>{/if}
    {#if facts.length > 0}
      <dl>{#each facts as [name, value] (name)}<dt>{name}</dt><dd>{value}</dd>{/each}</dl>
    {/if}
  </div>
  {#if shots.length > 0}
    <div class="shots">
      {#each shots as i (i)}
        <button type="button" aria-label={`Screenshot ${i + 1}`} onclick={() => (viewing = i)}><img src={pictureUrl('thumb', game.ref, i)} alt="" loading="lazy" /></button>
      {/each}
    </div>
  {/if}
</Dialog>

{#if viewing !== undefined}
  <Screenshots title={game.title} start={viewing} urls={shots.map((i) => pictureUrl('shot', game.ref, i))} onclose={() => (viewing = undefined)} />
{/if}

{#if restoring}<SaveBackups {game} onclose={() => (restoring = false)} />{/if}

{#if extending}<AddOns {game} onclose={() => (extending = false)} />{/if}

{#if stopping && job?.kind === 'launch'}
  <Dialog title={`Stop ${game.title}?`} onclose={() => (stopping = false)}>
    <p>Anything you have not saved in the game will be lost.</p>
    <div class="row">
      <Button data-autofocus onclick={() => (stopping = false)}>Keep playing</Button>
      <Button variant="danger" onclick={() => { stopping = false; void app.attempt(api.jobs.cancel(job.id)); }}>Stop game</Button>
    </div>
  </Dialog>
{/if}

{#if removing}
  <Dialog title={`Remove ${game.title} from Steam?`} onclose={() => (removing = false)}>
    <p>Only its shortcut and artwork in Steam are removed, not the game or your saves.</p>
    <div class="row">
      <Button data-autofocus onclick={() => (removing = false)}>Cancel</Button>
      <Button variant="danger" onclick={() => { removing = false; void app.removed(api.steam.removeShortcut(game.ref)); }}>Remove from Steam</Button>
    </div>
  </Dialog>
{/if}

{#if confirming}
  <Dialog title={`Uninstall ${game.title}?`} onclose={() => (confirming = false)}>
    <p>Its game files{game.addOns ? ' and add-ons' : ''} will be removed from this device.{#if game.inSteam && !game.leavingSteam} Its Steam shortcut stays until you choose Remove from Steam.{/if}</p>
    <div class="row">
      <Button data-autofocus onclick={() => (confirming = false)}>Cancel</Button>
      <Button variant="danger" onclick={() => { confirming = false; void app.attempt(api.games.uninstall(game.ref)); }}>{removeLabel}</Button>
    </div>
  </Dialog>
{/if}

<style>
  .hero { position: absolute; inset: 0 0 auto; z-index: -1; height: 592px; overflow: hidden; }
  .hero img { width: 100%; height: 100%; object-fit: cover; opacity: 0; }
  .hero img.shown { opacity: 1; }
  /* Keeps text readable on any picture. */
  .hero::after { content: ''; position: absolute; inset: 0; background: linear-gradient(0deg, var(--bg), rgb(13 17 23 / 0.75) 45%, transparent 85%), linear-gradient(90deg, rgb(13 17 23 / 0.7), transparent 75%); }
  .status { text-shadow: 0 1px 6px #000; }
  /* Going back up to the buttons shows the title and picture again. */
  .actions :global(button) { scroll-margin-top: 420px; }
  .about { display: grid; grid-template-columns: minmax(0, 1fr) 360px; gap: 48px; margin-top: 8px; }
  .text { white-space: pre-line; }
  dl { grid-column: 2; display: grid; grid-template-columns: auto 1fr; gap: 6px 20px; align-content: start; }
  dt { color: var(--muted); }
  dd { overflow-wrap: anywhere; }
  .shots { display: grid; grid-template-columns: repeat(4, 1fr); gap: 16px; }
  .shots button { aspect-ratio: 16 / 9; padding: 0; border: 0; border-radius: var(--radius); background: var(--surface-2); }
  .shots img { display: block; width: 100%; height: 100%; border-radius: var(--radius); object-fit: cover; }
  @media (prefers-reduced-motion: no-preference) {
    .hero img { transition: opacity 250ms; }
  }
</style>
