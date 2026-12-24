<script lang="ts">
  import { focusScope } from '../input/focus.svelte';

  let { urls, start, title, onclose }: { urls: string[]; start: number; title: string; onclose: () => void } = $props();
  const scope = focusScope({
    back: () => onclose(),
    hints: () => ({ accept: 'Close', back: 'Back' }),
  });
</script>

<!-- One picture fills the screen; left and right move between them like any other row. -->
<dialog aria-label={`${title} screenshots`} oncancel={(event) => { event.preventDefault(); onclose(); }} {@attach scope}>
  <div class="strip">
    {#each urls as url, i (url)}
      <button type="button" aria-label={`Screenshot ${i + 1} of ${urls.length}. Close`} data-autofocus={i === start ? '' : undefined} onclick={onclose}>
        <img src={url} alt="" loading="lazy" />
        <span>{i + 1} / {urls.length}</span>
      </button>
    {/each}
  </div>
</dialog>

<style>
  dialog { width: 100vw; max-width: none; height: calc(100vh - var(--bar)); max-height: none; margin: 0; padding: 0; border: 0; background: #000; color: inherit; }
  .strip { display: flex; height: 100%; overflow: hidden; }
  button { position: relative; flex: none; width: 100vw; height: 100%; padding: 0; border: 0; background: none; outline-offset: -4px; }
  img { display: block; width: 100%; height: 100%; object-fit: contain; }
  span { position: absolute; right: 24px; bottom: 24px; padding: 2px 12px; border-radius: 6px; background: rgb(0 0 0 / 0.75); }
</style>
