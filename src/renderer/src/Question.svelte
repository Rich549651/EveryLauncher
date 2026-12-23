<script lang="ts">
  import { onMount } from 'svelte';
  import type { SaveQuestion } from '../../shared/domain';
  import HintBar from './components/HintBar.svelte';
  import SaveDialog from './components/SaveDialog.svelte';
  import { startInput } from './input/focus.svelte';
  import { api } from './state.svelte';

  /** Shown before a game started from Steam, when its saves need a decision. */
  let { title, question }: { title: string; question: SaveQuestion } = $props();
  onMount(startInput);
</script>

<SaveDialog page playing {title} {question} onchoose={(choice) => void api.app.answer(choice ?? 'retry')} onclose={() => void api.app.quit()} />
<div class="bar"><HintBar /></div>

<style>
  .bar { position: fixed; inset: auto 0 0; }
</style>
