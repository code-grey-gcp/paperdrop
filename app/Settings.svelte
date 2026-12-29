<script lang="ts">
  import {
    Clock3,
    UsersRound,
    Timer,
    Check,
    Plus,
    ChevronDown,
  } from "@lucide/svelte";
  import { defaults, type RoomView, type Settings } from "../lib/room";
  let { room, save }: { room: RoomView | null; save: (s: Settings) => void } =
    $props();
  import { untrack } from "svelte";
  let draft = $state(untrack(() => ({ ...(room?.settings || defaults) })));
  let read = $derived(room && !room.host);
  const flags = ["locked", "guests", "downloads"] as const;
</script>

<form
  class="settings"
  onsubmit={(e) => {
    e.preventDefault();
    save({ ...draft, name: draft.name.trim() });
  }}
>
  <fieldset disabled={!!read}>
    <label>
      Room name <span class="optional">(optional)</span><input
        maxlength="42"
        bind:value={draft.name}
        placeholder="Untitled room"
      />
    </label>
    <div class="pair">
      <label>
        <Clock3 /> Duration<span class="select">
          <select disabled={!!room} bind:value={draft.minutes}>
            <option value={15}>15 minutes</option><option value={60}>
              1 hour
            </option><option value={240}>4 hours</option><option value={480}>
              8 hours
            </option>
          </select><ChevronDown />
        </span>
      </label>
      <label>
        <UsersRound /> Room size<span class="select">
          <select bind:value={draft.capacity}>
            {#each [2, 4, 6, 8] as n}<option
                value={n}
                disabled={!!room && room.count > n}
              >
                {n} people
              </option>{/each}
          </select><ChevronDown />
        </span>
      </label>
    </div>
    <div class="switches">
      {#each flags as key}
        {#if room || key !== "locked"}
          <button
            type="button"
            role="switch"
            aria-checked={draft[key]}
            class="switch"
            onclick={() => (draft[key] = !draft[key])}
          >
            <span>
              {key === "locked"
                ? "Lock room"
                : key === "guests"
                  ? "Let guests add photos"
                  : "Show download button"}
              <small>
                {key === "locked"
                  ? "Stop new people from joining."
                  : key === "guests"
                    ? draft.guests
                      ? "Everyone can contribute."
                      : "Only the host can add photos."
                    : "Viewers can still take screenshots or copy images."}
              </small>
            </span>
            <span class="knob"></span>
          </button>
        {/if}
      {/each}
    </div>
  </fieldset>
  {#if !room}<p class="callout">
      <Timer />Keep this tab open. The gallery disappears when you leave or time
      runs out.
    </p>{/if}
  {#if !read}<button class="primary fill" type="submit">
      {#if room}<Check />Save changes{:else}<Plus />Create room{/if}
    </button>{/if}
</form>
