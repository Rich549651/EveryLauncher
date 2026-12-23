<script lang="ts">
  import { input as nav, startEditing, stopEditing } from '../input/focus.svelte';

  let { label, value = $bindable(''), secret = false }: { label: string; value?: string; secret?: boolean } = $props();
  let element = $state<HTMLInputElement>();
  const active = $derived(nav.editing !== null && nav.editing === element);
</script>

<label>
  <span>{label}</span>
  <input
    bind:this={element}
    bind:value
    type={secret ? 'password' : 'text'}
    readonly
    autocomplete="off"
    spellcheck="false"
    class={{ active }}
    onclick={() => element && startEditing(element)}
    onblur={() => active && stopEditing()}
  />
  <span class="muted">{active ? 'Typing. On Steam Deck, press STEAM + X for the keyboard.' : 'Press A or Enter to type.'}</span>
</label>

<style>
  label { display: grid; gap: 8px; }
  input { min-height: 52px; padding: 0 16px; border: 2px solid var(--muted); border-radius: var(--radius); background: var(--bg); }
  .active { border-color: var(--accent); }
  .muted { font-size: 16px; }
</style>
