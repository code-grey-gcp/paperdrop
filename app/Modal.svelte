<script lang="ts">
  import X from "@lucide/svelte/icons/x";
  import { onMount } from "svelte";
  let {
    title,
    close,
    wide = false,
    children,
  }: {
    title: string;
    close: () => void;
    wide?: boolean;
    children: import("svelte").Snippet;
  } = $props();
  let node: HTMLDialogElement;
  onMount(() => {
    node.showModal();
    const old = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      node.close();
      document.body.style.overflow = old;
    };
  });
</script>

<dialog
  bind:this={node}
  class={{ wide }}
  aria-label={title}
  oncancel={(e) => {
    e.preventDefault();
    close();
  }}
  onpointerdown={(e) => {
    if (e.target === node) close();
  }}
>
  <div class="surface">
    <div class="dlgtitle">
      <h2>{title}</h2>
      <button class="iconbtn" aria-label="Close" onclick={close}><X /></button>
    </div>
    {@render children()}
  </div>
</dialog>
