<script lang="ts">
  import type { Snippet } from 'svelte';
  import type { HTMLButtonAttributes } from 'svelte/elements';

  let { variant = 'plain', children, ...rest }: { variant?: 'plain' | 'primary' | 'danger'; children: Snippet } & HTMLButtonAttributes = $props();
</script>

<button type="button" class={variant} {...rest}>{@render children()}</button>

<style>
  button { min-height: 52px; padding: 0 24px; border: 0; border-radius: var(--radius); background: var(--surface-2); font-weight: 600; }
  .primary { background: var(--accent); color: #06121f; }
  .danger { background: var(--danger); color: #2b0503; }
</style>
