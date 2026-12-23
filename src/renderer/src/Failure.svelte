<script lang="ts">
  import { onMount } from 'svelte';
  import Button from './components/Button.svelte';
  import Dialog from './components/Dialog.svelte';
  import HintBar from './components/HintBar.svelte';
  import { startInput } from './input/focus.svelte';
  import { api } from './state.svelte';

  /** Shown when a game started from Steam could not run. */
  let { message }: { message: string } = $props();
  const close = () => void api.app.quit();
  onMount(startInput);
</script>

<Dialog page title="The game could not start" onclose={close} hints={{ back: 'Close' }}>
  <p>{message}</p>
  <div class="row"><Button variant="primary" data-autofocus onclick={close}>Close</Button></div>
</Dialog>
<div class="bar"><HintBar /></div>

<style>
  .bar { position: fixed; inset: auto 0 0; }
</style>
