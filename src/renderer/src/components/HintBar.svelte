<script lang="ts">
  import { input } from '../input/focus.svelte';

  const BUTTONS = [['accept', 'A', '#7ddc8a'], ['back', 'B', '#ff8e86'], ['quick', 'X', '#6cb6ff'], ['filter', 'Y', '#ffd33d']] as const;
</script>

<footer aria-hidden="true">
  {#each BUTTONS as [action, glyph, color] (action)}
    {#if input.hints[action]}
      <span class="hint"><b style:background={color}>{glyph}</b>{input.hints[action]}</span>
    {/if}
  {/each}
</footer>

<style>
  footer { display: flex; align-items: center; gap: 32px; height: var(--bar); padding: 0 var(--side); background: var(--surface); }
  .hint { display: flex; align-items: center; gap: 10px; }
  b { display: grid; place-items: center; width: 30px; height: 30px; border-radius: 50%; color: #0d1117; }
</style>
