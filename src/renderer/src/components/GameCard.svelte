<script lang="ts">
  import type { Game } from '../../../shared/domain';
  import { app } from '../state.svelte';

  let { game, onopen, onfocus }: { game: Game; onopen: () => void; onfocus: () => void } = $props();
  const hue = $derived([...game.title].reduce((sum, c) => (sum * 31 + c.charCodeAt(0)) % 360, 7));
  const job = $derived(app.activeJob(game.ref));
</script>

<button type="button" onclick={onopen} {onfocus} data-game={`${game.ref.store}:${game.ref.id}`}>
  <span class="art" style:background={`linear-gradient(160deg, hsl(${hue} 45% 32%), hsl(${(hue + 50) % 360} 50% 14%))`}>
    <span class="name">{game.title}</span>
    {#if job}<span class="tag">{job.kind === 'launch' ? 'Playing' : job.progress === undefined ? 'Working' : `${Math.round(job.progress * 100)}%`}</span>
    {:else if game.installed}<span class="tag">Installed</span>
    {:else if game.partial}<span class="tag">Paused</span>{/if}
  </span>
  <span class="label">{app.store(game.ref.store)?.name ?? game.ref.store}</span>
</button>

<style>
  button { display: grid; gap: 4px; width: 180px; padding: 0; border: 0; border-radius: var(--radius); background: none; text-align: left; }
  .art { display: flex; flex-direction: column; justify-content: space-between; width: 180px; height: 270px; padding: 14px; border-radius: var(--radius); }
  .name { font-size: 22px; font-weight: 700; line-height: 1.2; overflow-wrap: anywhere; }
  .tag { align-self: start; padding: 2px 10px; border-radius: 6px; background: rgb(0 0 0 / 0.75); font-size: 16px; }
  .label { padding: 0 4px; font-size: 16px; color: var(--muted); }
</style>
