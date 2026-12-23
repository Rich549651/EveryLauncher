<script lang="ts">
  import type { SaveChoice, SaveQuestion } from '../../../shared/domain';
  import Button from './Button.svelte';
  import Dialog from './Dialog.svelte';

  let { title, question, playing, page = false, onchoose, onclose }: {
    title: string;
    question: SaveQuestion;
    /** The game starts after the choice. */
    playing: boolean;
    page?: boolean;
    /** Without a choice: try again. */
    onchoose: (choice?: SaveChoice) => void;
    onclose: () => void;
  } = $props();

  const date = (time: number) => new Date(time).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
  const conflict = $derived(question.problem === 'conflict');
</script>

<Dialog {page} title={conflict ? `Which ${title} save do you want to keep?` : `${title}: cloud save not downloaded`} {onclose}>
  {#if !conflict}
    <p>The cloud has a different save, but it could not be downloaded.</p>
  {:else if question.cloud}
    <p>The saves on this device and in the cloud are different. The one you do not choose is kept as a backup on this device.</p>
  {:else}
    <p>The save on this device was last used with another account.</p>
  {/if}
  {#if !conflict}<Button variant="primary" data-autofocus onclick={() => onchoose()}>Try again</Button>{/if}
  {#if question.device}<Button onclick={() => onchoose('device')}>{conflict ? 'Keep' : 'Replace it with'} the save on this device ({date(question.device)})</Button>{/if}
  {#if question.cloud}<Button onclick={() => onchoose('cloud')}>Use the cloud save ({date(question.cloud)})</Button>{/if}
  {#if playing}<Button onclick={() => onchoose('skip')}>Play without syncing</Button>{/if}
  <Button data-autofocus={conflict || undefined} onclick={onclose}>{playing ? 'Do not play' : 'Decide later'}</Button>
</Dialog>
