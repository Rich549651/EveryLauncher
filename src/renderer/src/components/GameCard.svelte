<script lang="ts">
  import type { Game } from '../../../shared/domain';
  import { app } from '../state.svelte';

  let { game, onopen, onfocus }: { game: Game; onopen: () => void; onfocus: () => void } = $props();
  const hue = $derived([...game.title].reduce((sum, c) => (sum * 31 + c.charCodeAt(0)) % 360, 7));
  const job = $derived(app.activeJob(game.ref));
  let failed = $state(false);
  const cover = $derived(game.cover && !failed);
</script>

<button type="button" onclick={onopen} {onfocus} data-game={`${game.ref.store}:${game.ref.id}`}>
  <span class="art" style:background={`linear-gradient(160deg, hsl(${hue} 45% 32%), hsl(${(hue + 50) % 360} 50% 14%))`}>
    {#if cover}<img src={`cover://art/${game.ref.store}/${encodeURIComponent(game.ref.id)}`} alt="" loading="lazy" onerror={() => (failed = true)} />
    {:else}<span class="name">{game.title}</span>{/if}
    {#if job}<span class="tag">{job.kind === 'launch' ? 'Playing' : job.progress === undefined ? 'Working' : `${Math.round(job.progress * 100)}%`}</span>
    {:else if game.update}<span class="tag">{game.update === 'available' ? 'Update' : 'Update paused'}</span>
    {:else if game.installed}<span class="tag">Installed</span>
    {:else if game.partial}<span class="tag">Paused</span>{/if}
  </span>
  <span class="label">{cover ? game.title : (app.store(game.ref.store)?.name ?? game.ref.store)}</span>
</button>

<style>
  button { display: grid; gap: 4px; width: 180px; padding: 0; border: 0; border-radius: var(--radius); background: none; text-align: left; }
  .art { position: relative; overflow: hidden; display: flex; flex-direction: column; justify-content: space-between; width: 180px; height: 270px; padding: 14px; border-radius: var(--radius); }
  .name { font-size: 22px; font-weight: 700; line-height: 1.2; overflow-wrap: anywhere; }
  img { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; }
  .tag { position: relative; align-self: start; margin-top: auto; padding: 2px 10px; border-radius: 6px; background: rgb(0 0 0 / 0.75); font-size: 16px; }
  .label { max-width: 180px; padding: 0 4px; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; font-size: 16px; color: var(--muted); }
</style>
