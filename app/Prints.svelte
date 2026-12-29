<script lang="ts">
  import Shuffle from "@lucide/svelte/icons/shuffle";
  const prints = [
    ["river", "Golden hour", "Woodblock print of a sunset over a river valley"],
    ["poppies", "In bloom", "Orange poppies against a blue sky"],
    [
      "stairs",
      "Passing by",
      "Black-and-white photograph of a person on a sunlit staircase",
    ],
    ["lemons", "Still life", "Painting of lemons and an ultramarine jug"],
  ];
  let index = $state(0),
    moving = $state(false);
  function turn() {
    if (moving) return;
    moving = true;
    setTimeout(() => {
      index = (index + 1) % 4;
      moving = false;
    }, 245);
  }
</script>

<div class="artwork">
  <button
    type="button"
    onclick={turn}
    class={["deck", { moving }]}
    aria-label="Show next print"
  >
    {#each prints as [img, title, alt], i}
      <span class={"print p" + ((i - index + 4) % 4)} aria-hidden={i !== index}>
        <img
          src={"/" + img + ".webp"}
          {alt}
          draggable="false"
          fetchpriority={i === index ? "high" : "low"}
        />
        <span class="caption">
          {title}
          <svg width="30" height="30" viewBox="0 0 34 34" aria-hidden="true">
            <path
              d="M16.8 29.2C10.6 22.6 1.6 14.3 4 8.4C6 3.3 14 6.6 16.1 13.5C19.6 4.7 27 0.9 29.1 7.6C31.6 15.4 20.4 25.9 16 29.9"
              fill="none"
              stroke="currentColor"
              stroke-width="2.4"
              stroke-linecap="round"
              stroke-linejoin="round"
            />
          </svg>
        </span>
      </span>
    {/each}
  </button>
  <button class="shuffle textbtn" onclick={turn}>
    <Shuffle size={16} /> Shuffle
  </button>
</div>
