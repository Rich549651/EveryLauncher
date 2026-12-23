<script lang="ts">
  let { value, label }: { value: number | undefined; label: string } = $props();
</script>

{#if value === undefined}
  <p class="muted">{label}: in progress</p>
{:else}
  <div class="row">
    <progress max="1" {value} aria-label={label}></progress>
    <span>{Math.round(value * 100)}%</span>
  </div>
{/if}

<style>
  progress { width: 420px; height: 14px; accent-color: var(--accent); }
</style>
