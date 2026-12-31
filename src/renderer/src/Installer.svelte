<script lang="ts">
  import { onMount } from 'svelte';
  import type { InstallResult } from '../../shared/domain';
  import icon from '../../shared/icon.png';
  import Button from './components/Button.svelte';
  import Dialog from './components/Dialog.svelte';
  import HintBar from './components/HintBar.svelte';
  import { startInput } from './input/focus.svelte';
  import { api, unwrap } from './state.svelte';

  /** Shown when the AppImage was started from somewhere else than where it belongs. */
  let { update }: { update: boolean } = $props();
  let busy = $state(false);
  let problem = $state('');
  let result = $state.raw<InstallResult>();
  const close = () => {
    if (!busy) void api.app.quit();
  };
  onMount(startInput);

  async function open() {
    problem = '';
    await unwrap(api.app.openInstalled()).catch((error: Error) => (problem = error.message));
  }
  async function install() {
    if (busy) return;
    busy = true;
    problem = '';
    try {
      result = await unwrap(api.app.install());
    } catch (error) {
      problem = (error as Error).message;
    }
    busy = false;
  }
</script>

<Dialog page title={result ? 'EveryLauncher is ready' : update ? 'Update EveryLauncher?' : 'Install EveryLauncher?'} onclose={close} hints={{ back: result ? 'Close' : 'Cancel' }}>
  <div class="row top">
    <img src={icon} alt="" width="160" height="160" />
    <div class="stack text">
      {#if result}
        <p>{update ? 'The new version is installed.' : 'It is installed in your Applications folder and in the application menu.'} You can delete the file you downloaded.</p>
        {#if result.steam === 'failed'}
          <p>It is not in your Steam library yet: {result.message} You can try again in Settings.</p>
        {:else}
          <p>It is in your Steam library, under non-Steam games, so you can start it in Game Mode. New artwork can take until Steam restarts to appear.</p>
          {#if result.oldName}<p>Steam still calls it “{result.oldName}”. You can change the name in its Properties in Steam.</p>{/if}
        {/if}
      {:else if update}
        <p>This replaces the version in your Applications folder. Your games, saves, sign-ins and Steam shortcuts are kept.</p>
      {:else}
        <p>Play your Epic Games, GOG, Amazon Games, EA and Ubisoft games from one place.</p>
        <p class="muted">This copies EveryLauncher to your Applications folder and adds it to the application menu and your Steam library. Nothing else on your device is changed.</p>
      {/if}
      {#if problem}<p role="alert">{problem}</p>{/if}
    </div>
  </div>
  <div class="row" data-group>
    <!-- One button for both steps, so focus stays on it. -->
    <Button variant="primary" data-autofocus onclick={result ? open : install}>{result ? 'Open EveryLauncher' : busy ? 'Installing…' : update ? 'Update' : 'Install'}</Button>
    <Button onclick={close}>{result ? 'Close' : 'Cancel'}</Button>
  </div>
</Dialog>
<div class="bar"><HintBar /></div>

<style>
  .bar { position: fixed; inset: auto 0 0; }
  .top { flex-wrap: nowrap; gap: 32px; align-items: flex-start; }
  .text { max-width: 760px; }
</style>
