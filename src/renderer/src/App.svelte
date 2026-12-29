<script lang="ts">
  import { onMount, tick } from 'svelte';
  import Button from './components/Button.svelte';
  import Dialog from './components/Dialog.svelte';
  import HintBar from './components/HintBar.svelte';
  import InstallDialog from './components/InstallDialog.svelte';
  import SaveDialog from './components/SaveDialog.svelte';
  import TabBar from './components/TabBar.svelte';
  import { focusContent, focusScope, startInput } from './input/focus.svelte';
  import Downloads from './screens/Downloads.svelte';
  import Library from './screens/Library.svelte';
  import Settings from './screens/Settings.svelte';
  import Stores from './screens/Stores.svelte';
  import { api, app } from './state.svelte';

  const TABS = ['Library', 'Stores', 'Downloads', 'Settings'] as const;
  type Tab = (typeof TABS)[number];

  let tab = $state<Tab>('Library');
  let exiting = $state(false);
  let library = $state<Library>();
  const demo = $derived(app.stores.state === 'ready' && app.stores.data.some((store) => store.demo));

  async function go(next: Tab) {
    tab = next;
    await tick();
    focusContent();
  }

  const scope = focusScope({
    back: () => (exiting = true),
    quick: () => library?.quick(),
    filter: () => library?.openFilter(),
    tab: (step) => void go(TABS[(TABS.indexOf(tab) + step + TABS.length) % TABS.length]!),
    hints: () => ({ accept: 'Select', back: 'Exit', ...library?.hints() }),
  });

  onMount(() => {
    const stops = [startInput(), app.start()];
    return () => stops.forEach((stop) => stop());
  });
</script>

<div class="shell">
  <div class="main" {@attach scope}>
    <TabBar tabs={TABS} current={tab} {demo} onselect={(next) => (tab = next)} />
    <main data-content>
      {#key tab}
        <div data-scroll>
          {#if tab === 'Library'}<Library bind:this={library} onstores={() => go('Stores')} />
          {:else if tab === 'Stores'}<Stores />
          {:else if tab === 'Downloads'}<Downloads onlibrary={() => go('Library')} />
          {:else}<Settings onexit={() => (exiting = true)} />{/if}
        </div>
      {/key}
    </main>
  </div>
  <HintBar />
  <div class={['toast', app.toast && 'visible']} role="status">{app.toast}</div>
</div>

{#if app.installing}
  <InstallDialog game={app.installing} onclose={() => (app.installing = undefined)} />
{/if}

{#if app.asking?.question}
  <SaveDialog title={app.asking.label} question={app.asking.question} playing={app.asking.kind === 'launch'} onchoose={(choice) => app.answer(choice)} onclose={() => (app.asking = undefined)} />
{/if}

{#if app.restarting}
  <Dialog title="Restart to finish?" onclose={() => (app.restarting = false)}>
    <p>Steam only lets go of the shortcut when it starts again. It will be gone from your Steam library after your device restarts.</p>
    {#if app.jobs.some((job) => job.state === 'running')}<p>Activity in progress will be stopped.</p>{/if}
    <div class="row">
      <Button data-autofocus onclick={() => (app.restarting = false)}>Later</Button>
      <Button variant="primary" onclick={() => { app.restarting = false; void app.attempt(api.app.restartDevice()); }}>Restart now</Button>
    </div>
  </Dialog>
{/if}

{#if exiting}
  <Dialog title="Exit EveryLauncher?" onclose={() => (exiting = false)}>
    {#if app.jobs.some((job) => job.state === 'running')}<p>Activity in progress will be stopped.</p>{/if}
    <div class="row">
      <Button data-autofocus onclick={() => (exiting = false)}>Cancel</Button>
      <Button variant="danger" onclick={() => app.attempt(api.app.quit())}>Exit</Button>
    </div>
  </Dialog>
{/if}

<style>
  .shell { height: 100%; display: grid; grid-template-rows: minmax(0, 1fr) var(--bar); }
  .main { display: grid; grid-template-rows: var(--bar) minmax(0, 1fr); min-height: 0; }
  main { min-height: 0; }
  .toast { position: fixed; right: var(--side); bottom: 12px; max-width: 560px; padding: 8px 16px; border-radius: 8px; background: var(--text); color: var(--bg); visibility: hidden; }
  .toast.visible { visibility: visible; }
</style>
