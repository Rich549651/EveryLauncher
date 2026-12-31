<script lang="ts">
  import { onMount } from 'svelte';
  import type { AppInfo, Settings, ShortcutPreview, SteamAccounts } from '../../../shared/domain';
  import Button from '../components/Button.svelte';
  import Notice from '../components/Notice.svelte';
  import TextField from '../components/TextField.svelte';
  import { api, app, unwrap, type Load } from '../state.svelte';

  let { onexit }: { onexit: () => void } = $props();
  let steam = $state.raw<Load<SteamAccounts>>({ state: 'loading' });
  let preview = $state.raw<ShortcutPreview>();
  let settings = $state.raw<Settings>();
  let info = $state.raw<AppInfo>();
  let key = $state('');
  // Shown all at once, so focus starts on the first control instead of whatever loaded first.
  let loaded = $state(false);
  const accounts = $derived(steam.state === 'ready' ? steam.data.accounts : []);
  const selectedId = $derived(steam.state === 'ready' ? steam.data.selectedId : null);

  async function loadSteam() {
    try {
      steam = { state: 'ready', data: await unwrap(api.steam.accounts()) };
    } catch (error) {
      steam = { state: 'error', message: (error as Error).message };
    }
  }
  onMount(async () => {
    [settings, info] = await Promise.all([app.attempt(api.settings.get()), app.attempt(api.app.info()), loadSteam()]);
    loaded = true;
  });

  async function choose(id: number) {
    const data = await app.attempt(api.steam.selectAccount(id));
    if (data) steam = { state: 'ready', data };
    preview = undefined;
  }
  async function check() {
    preview = await app.attempt(api.steam.previewShortcuts());
  }
  async function remove(request: ReturnType<typeof api.steam.applyRemovals>) {
    await app.removed(request);
    await check();
  }
  async function addSelf() {
    const result = await app.attempt(api.app.addToSteam());
    if (!result) return;
    if (result.steam === 'failed') app.notify(result.message ?? 'Something went wrong.');
    else if (result.oldName) app.notify(`Artwork added. To rename “${result.oldName}”, open its Properties in Steam.`);
    else app.notify(result.steam === 'added' ? 'EveryLauncher is in your Steam library' : 'Artwork added. It can take until Steam restarts to appear.');
  }
  async function saveKey(value: string) {
    const next = await app.attempt(api.settings.setArtworkKey(value));
    if (!next) return;
    settings = next;
    key = '';
    app.notify(next.hasArtworkKey ? 'Artwork key saved' : 'Artwork key removed');
  }
</script>

{#if !loaded}
  <Notice title="Loading settings" />
{:else}
<div class="stack">
  <section class="panel stack">
    <h2>Steam account</h2>
    {#if steam.state === 'loading'}<p class="muted">Looking for accounts</p>
    {:else if steam.state === 'error'}
      <p>{steam.message}</p>
      <div><Button onclick={loadSteam}>Try again</Button></div>
    {:else if accounts.length === 0}
      <p class="muted">No Steam account was found on this device.</p>
      <div><Button onclick={loadSteam}>Look again</Button></div>
    {:else}
      <p class="muted">{selectedId === null ? 'Choose the account that should receive your games.' : 'Games will be added to the selected account.'}</p>
      <div class="row">
        {#each accounts as account (account.accountId)}
          <Button variant={account.accountId === selectedId ? 'primary' : 'plain'} aria-pressed={account.accountId === selectedId} onclick={() => choose(account.accountId)}>
            {account.personaName}{account.accountId === selectedId ? ' (selected)' : ''}
          </Button>
        {/each}
      </div>
      {#if selectedId !== null}
        <div><Button onclick={check}>Preview Steam shortcuts</Button></div>
        {#if preview}
          <p data-testid="preview">
            Found {preview.total} shortcuts: {preview.foreign} from other tools (left unchanged) and {preview.ours} from EveryLauncher.
            Installed games not yet in Steam: {preview.wouldAdd.length}. This is a preview; nothing was written.
          </p>
          {#if preview.leftover.length > 0}
            <p>For games that are not installed: {preview.leftover.join(', ')}.</p>
            <div><Button onclick={() => remove(api.steam.removeLeftovers())}>Remove these from Steam</Button></div>
          {/if}
          {#if preview.waiting.length > 0}
            <p>Gone from Steam after a restart: {preview.waiting.join(', ')}.</p>
            <div><Button onclick={() => remove(api.steam.applyRemovals())}>Finish removing</Button></div>
          {/if}
        {/if}
      {/if}
    {/if}
  </section>

  <section class="panel stack">
    <h2>Artwork</h2>
    <p class="muted">Games you add to Steam get artwork from their store. With a free SteamGridDB key, they get more pictures, such as logos.</p>
    <p class="muted">SteamGridDB key: {settings?.hasArtworkKey ? 'saved' : 'not set'}</p>
    <TextField label="New SteamGridDB API key" bind:value={key} secret />
    <div class="row">
      <Button onclick={() => (key.trim() ? saveKey(key) : app.notify('Enter a key first.'))}>Save key</Button>
      {#if settings?.hasArtworkKey}<Button onclick={() => saveKey('')}>Remove key</Button>{/if}
    </div>
  </section>

  <section class="panel stack">
    <h2>EveryLauncher {info?.version ?? ''}</h2>
    <p class="muted">Adds EveryLauncher to your Steam library, with artwork. If it is there already, it only gets the artwork.</p>
    <div class="row">
      <Button onclick={addSelf}>Add EveryLauncher to Steam</Button>
      <Button onclick={onexit}>Exit EveryLauncher</Button>
    </div>
  </section>
</div>
{/if}
