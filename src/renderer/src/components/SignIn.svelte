<script lang="ts">
  import { onMount, tick } from 'svelte';
  import type { StoreInfo } from '../../../shared/domain';
  import { focusContent, focusScope, setBackOnly } from '../input/focus.svelte';
  import { api, app, unwrap } from '../state.svelte';
  import Button from './Button.svelte';

  let { store, onclose }: { store: StoreInfo; onclose: () => void } = $props();
  let error = $state('');
  let open = $state(true);

  async function signIn() {
    error = '';
    // The store's page has keyboard focus now, so only B still reaches us.
    setBackOnly(true);
    try {
      const status = await unwrap(api.stores.completeAuth({ store: store.id }));
      if (status.state === 'ready') {
        app.notify(`Signed in to ${store.name}`);
        app.library = { state: 'loading' }; // the first list can take a while
      }
      onclose();
      await app.reload();
    } catch (e) {
      error = (e as Error).message;
      await tick();
      focusContent(); // move from Close to Try again
    } finally {
      setBackOnly(false);
    }
  }
  function cancel() {
    if (error) onclose();
    else void app.attempt(api.stores.cancelAuth(store.id));
  }
  const scope = focusScope({ back: cancel, hints: () => ({ accept: 'Select', back: 'Cancel' }) });

  onMount(() => {
    void signIn();
    return () => (open = false);
  });
</script>

<dialog aria-label={`Sign in to ${store.name}`} oncancel={(event) => { event.preventDefault(); if (open) cancel(); }} {@attach scope}>
  <!-- 96px: the store's page is placed directly below this row by main/stores/epic/login.ts. -->
  <header>
    <h1>Sign in to {store.name}</h1>
    <Button onclick={cancel}>{error ? 'Close' : 'Cancel'}</Button>
  </header>
  {#if error}
    <div class="body stack">
      <p role="alert">{error}</p>
      <div><Button variant="primary" data-autofocus onclick={signIn}>Try again</Button></div>
    </div>
  {:else}
    <p class="body muted">Opening the sign-in page. Use the touchscreen or right trackpad, and STEAM + X for the keyboard.</p>
  {/if}
</dialog>

<style>
  dialog { width: 100vw; max-width: none; height: calc(100vh - var(--bar)); max-height: none; margin: 0; padding: 0; border: 0; background: var(--bg); color: inherit; }
  header { display: flex; align-items: center; justify-content: space-between; height: 96px; padding: 0 var(--side); background: var(--surface); }
  .body { padding: 40px var(--side); }
</style>
