<script lang="ts">
  import { onMount } from 'svelte';
  import type { Game, SaveBackup } from '../../../shared/domain';
  import { api, app, unwrap, type Load } from '../state.svelte';
  import Button from './Button.svelte';
  import Dialog from './Dialog.svelte';

  let { game, onclose }: { game: Game; onclose: () => void } = $props();
  let backups = $state.raw<Load<SaveBackup[]>>({ state: 'loading' });
  let chosen = $state.raw<SaveBackup>();

  const ORIGIN = { played: 'Copied when you played', device: 'Was on this device until it was replaced', cloud: 'Was in the cloud until it was replaced' } as const;
  const date = (time: number) => new Date(time).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
  const others = $derived(backups.state === 'ready' ? backups.data.filter((backup) => !backup.current) : []);

  onMount(() => {
    void unwrap(api.games.saveBackups(game.ref)).then(
      (data) => (backups = { state: 'ready', data }),
      (error: Error) => (backups = { state: 'error', message: error.message }),
    );
  });

  function restore(id: string) {
    void app.attempt(api.games.restoreSave({ ref: game.ref, id }));
    onclose();
  }
</script>

<!-- Shown once loaded, so that focus starts on the newest backup. -->
{#if backups.state !== 'loading'}
<Dialog title={`${game.title} save backups`} {onclose}>
  {#if backups.state === 'error'}<p>{backups.message}</p>
  {:else if others.length === 0}
    <p>There is no older save to go back to yet. EveryLauncher keeps a copy whenever you play, and before it replaces a save.</p>
  {:else}
    <p>Choose the save you want to go back to.</p>
    {#each others as backup (backup.id)}
      <button type="button" class="backup" onclick={() => (chosen = backup)}>
        <strong>{date(backup.saved)}</strong>
        <span>{ORIGIN[backup.origin]}</span>
      </button>
    {/each}
  {/if}
  <Button onclick={onclose}>Back</Button>
</Dialog>
{/if}

{#if chosen}
  <Dialog title="Restore this save?" onclose={() => (chosen = undefined)}>
    <p>{game.title} will go back to the save from {date(chosen.saved)}, on this device and in the cloud. Your save as it is now is kept as a backup.</p>
    <div class="row">
      <Button data-autofocus onclick={() => (chosen = undefined)}>Cancel</Button>
      <Button variant="primary" onclick={() => restore(chosen!.id)}>Restore</Button>
    </div>
  </Dialog>
{/if}

<style>
  .backup { display: grid; gap: 4px; min-height: 72px; padding: 12px 24px; border: 0; border-radius: var(--radius); background: var(--surface-2); text-align: left; }
</style>
