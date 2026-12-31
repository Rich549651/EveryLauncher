<script lang="ts">
  import type { AuthStep, StoreInfo } from '../../../shared/domain';
  import Button from '../components/Button.svelte';
  import Dialog from '../components/Dialog.svelte';
  import Notice from '../components/Notice.svelte';
  import SignIn from '../components/SignIn.svelte';
  import TextField from '../components/TextField.svelte';
  import { api, app, unwrap } from '../state.svelte';

  const STATE = { 'needs-setup': 'Needs setup', 'signed-out': 'Signed out', ready: 'Ready', busy: 'Busy', error: 'Not responding' } as const;

  let signIn = $state.raw<{ store: StoreInfo; step: Exclude<AuthStep, { kind: 'done' | 'web' }> }>();
  let webSignIn = $state.raw<StoreInfo>();
  let preparing = $state(false);
  let code = $state('');
  let error = $state('');

  async function begin(store: StoreInfo) {
    if (preparing) return;
    preparing = true;
    const step = await app.attempt(api.stores.beginAuth(store.id));
    preparing = false;
    if (!step) return;
    if (step.kind === 'done') return app.reload();
    if (step.kind === 'web') {
      webSignIn = store;
      return;
    }
    code = error = '';
    signIn = { store, step };
  }
  async function complete() {
    if (!signIn) return;
    try {
      await unwrap(api.stores.completeAuth({ store: signIn.store.id, code: code || undefined }));
      signIn = undefined;
      await app.reload();
    } catch (e) {
      error = (e as Error).message;
    }
  }
  async function signOut(store: StoreInfo) {
    await app.attempt(api.stores.signOut(store.id));
    await app.reload();
  }
  const rows = $derived(
    (app.stores.state === 'ready' ? app.stores.data : []).map((store) => ({
      store,
      job: app.jobs.find((job) => job.store === store.id && !job.game && job.state === 'running'),
    })),
  );
</script>

{#if app.stores.state === 'loading'}
  <Notice title="Checking your stores" />
{:else if app.stores.state === 'error'}
  <Notice title="Stores could not be loaded" text={app.stores.message} action="Try again" onaction={() => app.reload()} />
{:else}
  <div class="stack">
    {#each rows as { store, job } (store.id)}
      <section class="panel" aria-label={store.name}>
        <div>
          <h2>{store.name}</h2>
          <p class="muted">
            {job?.kind === 'open' ? 'Open. Move the mouse with the right trackpad or stick, click with the right trigger, and press X for the keyboard' : job ? (job.stage ?? 'Working') : STATE[store.status.state]}{store.status.message ? `. ${store.status.message}` : ''}
            {#if store.demo}· Demo data{/if}
          </p>
        </div>
        <div class="row" data-group>
          {#if job}
            <Button onclick={() => app.attempt(api.jobs.cancel(job.id))}>{job.kind === 'open' ? `Close ${store.clientName}` : 'Cancel'}</Button>
          {:else}
            {#if store.capabilities.install === 'via-launcher' && store.status.state !== 'needs-setup'}
              <Button onclick={() => app.attempt(api.stores.repair(store.id))}>Repair {store.clientName}</Button>
            {/if}
            {#if store.status.state === 'needs-setup'}
              <Button variant="primary" onclick={() => app.attempt(api.stores.setup(store.id))}>Set up {store.clientName}</Button>
            {:else if store.status.state === 'signed-out'}
              <Button variant="primary" onclick={() => begin(store)}>{preparing && store.capabilities.ownedLibrary ? 'Getting ready' : 'Sign in'}</Button>
            {:else if store.status.state === 'ready' && store.capabilities.install === 'via-launcher'}
              <Button variant="primary" onclick={() => app.attempt(api.stores.open(store.id))}>Open {store.clientName}</Button>
            {:else if store.status.state === 'ready'}
              <Button onclick={() => signOut(store)}>Sign out</Button>
            {:else}
              <Button onclick={() => app.reload()}>Check again</Button>
            {/if}
          {/if}
        </div>
      </section>
    {/each}
  </div>
{/if}

{#if webSignIn}
  <SignIn store={webSignIn} onclose={() => (webSignIn = undefined)} />
{/if}

{#if signIn}
  <Dialog title={`Sign in to ${signIn.store.name}`} onclose={() => (signIn = undefined)}>
    <p>{signIn.step.instructions}</p>
    {#if signIn.step.kind === 'code'}<TextField label="Authorization code" bind:value={code} />{/if}
    {#if error}<p role="alert" class="error">{error}</p>{/if}
    <div class="row">
      <Button variant="primary" onclick={complete}>Continue</Button>
      <Button onclick={() => (signIn = undefined)}>Cancel</Button>
    </div>
  </Dialog>
{/if}

<style>
  section { display: flex; justify-content: space-between; align-items: center; min-height: 120px; }
  .error { color: var(--danger); }
</style>
