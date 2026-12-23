<script lang="ts" generics="T extends string">
  import { onMount } from 'svelte';

  let { tabs, current, demo, onselect }: { tabs: readonly T[]; current: T; demo: boolean; onselect: (tab: T) => void } = $props();
  const time = () => new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  let clock = $state(time());
  onMount(() => {
    const timer = setInterval(() => (clock = time()), 5000);
    return () => clearInterval(timer);
  });
</script>

<header>
  <kbd>LB</kbd>
  <div role="tablist" aria-label="Sections">
    {#each tabs as tab (tab)}
      <button type="button" role="tab" aria-selected={tab === current} onclick={() => onselect(tab)}>{tab}</button>
    {/each}
  </div>
  <kbd>RB</kbd>
  {#if demo}<span class="demo">Demo data</span>{/if}
  <time>{clock}</time>
</header>

<style>
  header { display: flex; align-items: center; gap: 12px; height: var(--bar); padding: 0 var(--side); background: var(--surface); }
  [role='tablist'] { display: flex; gap: 12px; }
  button { height: 48px; padding: 0 20px; border: 0; border-radius: var(--radius); background: none; color: var(--muted); font-weight: 600; }
  [aria-selected='true'] { background: var(--surface-2); color: var(--text); box-shadow: inset 0 -4px var(--accent); }
  kbd { padding: 2px 8px; border: 2px solid var(--muted); border-radius: 6px; font: 600 16px/1.3 inherit; color: var(--muted); }
  .demo { margin-left: auto; padding: 4px 12px; border-radius: 6px; background: #5b4300; color: #ffe08a; font-size: 16px; font-weight: 600; }
  time { font-variant-numeric: tabular-nums; }
  kbd + time { margin-left: auto; }
</style>
