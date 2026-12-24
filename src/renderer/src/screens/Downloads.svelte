<script lang="ts">
  import Button from '../components/Button.svelte';
  import Notice from '../components/Notice.svelte';
  import Progress from '../components/Progress.svelte';
  import { api, app, KIND } from '../state.svelte';

  let { onlibrary }: { onlibrary: () => void } = $props();
  const STATE = { running: 'In progress', done: 'Finished', failed: 'Failed', cancelled: 'Cancelled' } as const;
  const jobs = $derived(app.jobs.filter((job) => job.kind !== 'launch').reverse());
</script>

{#if jobs.length === 0}
  <Notice title="Nothing here yet" text="Installs and other activity appear here." action="Go to Library" onaction={onlibrary} />
{:else}
  <div class="stack">
    {#each jobs as job (job.id)}
      <section class="panel" aria-label={job.label}>
        <div class="stack">
          <h2>{job.label}</h2>
          {#if job.state === 'running'}<Progress value={job.progress} label={job.stage ?? (job.kind === 'open' ? 'Open' : KIND[job.kind])} />
          {:else}<p class="muted">{KIND[job.kind]}: {STATE[job.state]}{job.error ? `. ${job.error}` : ''}</p>{/if}
        </div>
        {#if job.state === 'running'}
          <Button onclick={() => app.attempt(api.jobs.cancel(job.id))}>{job.kind === 'open' ? 'Close' : 'Cancel'}</Button>
        {/if}
      </section>
    {/each}
  </div>
{/if}

<style>
  section { display: flex; justify-content: space-between; align-items: center; }
  .stack .stack { gap: 6px; }
</style>
