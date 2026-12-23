<script lang="ts">
  import Button from './Button.svelte';

  let { title, text = '', action, onaction }: { title: string; text?: string; action?: string; onaction?: () => void } = $props();
</script>

<div class="notice stack">
  <h1>{title}</h1>
  {#if text}<p class="muted">{text}</p>{/if}
  {#if action}<div><Button variant="primary" onclick={onaction}>{action}</Button></div>{/if}
</div>

<style>
  .notice { justify-items: center; text-align: center; padding-top: 180px; }
</style>
