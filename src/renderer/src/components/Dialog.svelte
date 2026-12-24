<script lang="ts">
  import type { Snippet } from 'svelte';
  import { focusScope, type Hints } from '../input/focus.svelte';

  let { title, onclose, page = false, hints, hero, children }: {
    title: string;
    onclose: () => void;
    /** Fill the screen instead of floating. */
    page?: boolean;
    hints?: Hints;
    /** Decoration behind the top of a page. */
    hero?: Snippet;
    children: Snippet;
  } = $props();

  const scope = focusScope({
    back: () => onclose(),
    hints: () => ({ accept: 'Select', back: 'Back', ...hints }),
  });
</script>

<!-- Native modal: everything behind it becomes inert, so focus cannot leak out. -->
<dialog class={{ page, tall: hero }} aria-label={title} oncancel={(event) => { event.preventDefault(); onclose(); }} {@attach scope}>
  <div class="stack" data-scroll>
    {@render hero?.()}
    <h1>{title}</h1>
    {@render children()}
  </div>
</dialog>

<style>
  dialog { border: 0; padding: 0; color: inherit; background: var(--surface); border-radius: 16px; width: 720px; max-height: 640px; margin: 48px auto auto; }
  dialog::backdrop { background: rgb(0 0 0 / 0.7); bottom: var(--bar); height: auto; }
  dialog [data-scroll] { height: auto; max-height: 640px; padding: 32px; }
  .page { width: 100vw; max-width: none; height: calc(100vh - var(--bar)); max-height: none; margin: 0; border-radius: 0; background: var(--bg); }
  .page [data-scroll] { height: 100%; max-height: none; padding: 40px var(--side); }
  .tall [data-scroll] { position: relative; isolation: isolate; padding-top: 236px; }
  .tall h1 { max-width: 900px; font-size: 44px; text-shadow: 0 2px 12px #000; }
</style>
