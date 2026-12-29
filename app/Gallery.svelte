<script lang="ts">
  import {
    Clock3,
    LoaderCircle,
    ImagePlus,
    Images,
    LockKeyhole,
    QrCode,
    Copy,
    Settings2,
    UsersRound,
    Eye,
    ChevronLeft,
    ChevronRight,
    Trash2,
    Download,
  } from "@lucide/svelte";
  import Modal from "./Modal.svelte";
  import { onMount } from "svelte";
  import type { RoomView } from "../lib/room";
  import { codeText, MB } from "../lib/transport";
  let {
    room,
    open,
    copy,
  }: {
    room: RoomView;
    open: (p: "invite" | "settings") => void;
    copy: (s: string, label: string) => void;
  } = $props();
  let file: HTMLInputElement,
    drag = $state(false),
    view = $state(""),
    confirm = $state(false),
    x = 0,
    now = $state(Date.now());
  let roster = $state(false);
  let others = $derived(
    room.roster.filter((p) => p.label !== room.self && p.activity !== "Online"),
  );
  let sec = $derived(Math.max(0, Math.ceil((room.until - now) / 1000)));
  let mins = $derived(Math.ceil(sec / 60));
  let n = $derived(room.photos.length);
  let pos = $derived(room.photos.findIndex((p) => p.id === view));
  let photo = $derived(room.photos[pos]);
  function shift(d: number) {
    confirm = false;
    if (photo) view = room.photos[(pos + d + n) % n].id;
  }
  function close() {
    view = "";
    confirm = false;
  }
  function tick() {
    now = Date.now();
    if (now >= room.until) room.end("The room has expired.");
  }
  onMount(() => {
    const id = setInterval(tick, 1000);
    return () => clearInterval(id);
  });
  function drop(e: DragEvent) {
    drag = false;
    if (room.allow && e.dataTransfer)
      void room.upload(Array.from(e.dataTransfer.files));
  }
</script>

<svelte:document
  onvisibilitychange={tick}
  onkeydown={(e) => {
    if (e.key === "ArrowLeft") shift(-1);
    if (e.key === "ArrowRight") shift(1);
  }}
/>
<main
  class="gallery"
  ondragover={(e) => {
    e.preventDefault();
    drag = room.allow;
  }}
  ondragleave={(e) => {
    if (!e.currentTarget.contains(e.relatedTarget as Node)) drag = false;
  }}
  ondrop={(e) => {
    e.preventDefault();
    drop(e);
  }}
>
  <input
    type="file"
    hidden
    multiple
    bind:this={file}
    accept="image/jpeg,image/png,image/webp"
    oncancel={() => room.picker(false)}
    onchange={() => {
      if (file.files?.length) void room.upload(Array.from(file.files));
      else room.picker(false);
      file.value = "";
    }}
  />
  <section class="roomhead">
    <div>
      <div class="metadata">
        <span class="hostLabel">{room.host ? "Host" : "Guest"}</span><button
          aria-label="People online"
          class="people"
          onclick={() => (roster = true)}
        >
          <UsersRound />{room.count} / {room.settings.capacity} online
        </button>
        <span>
          <Clock3 />{sec < 60
            ? sec + " sec"
            : mins < 60
              ? mins + " min"
              : Math.floor(mins / 60) +
                "h" +
                (mins % 60 ? " " + (mins % 60) + " min" : "")} left
        </span>{#if room.settings.locked}<span><LockKeyhole />Locked</span>{/if}
      </div>
      <h1>{room.settings.name || "Untitled room"}</h1>
    </div>
    <div class="actions">
      <button
        class="secondary code"
        onclick={() => copy(codeText(room.code), "Code")}
      >
        {codeText(room.code)}
        <Copy />
      </button>
      <button class="black" onclick={() => open("invite")}>
        <QrCode />Invite
      </button><button
        class="secondary square"
        aria-label="Room settings"
        onclick={() => open("settings")}
      >
        <Settings2 />
      </button>
    </div>
  </section>
  {#if others.length}<p class="activity" role="status">
      {others.map((p) => p.label + " · " + p.activity).join(", ")}…
    </p>{/if}
  {#snippet upload()}
    <button
      class="primary"
      disabled={!!room.progress || n >= 40}
      onclick={() => {
        room.picker(true);
        file.click();
      }}
    >
      {#if room.progress}<LoaderCircle
          class="spin"
        />{room.progress}{:else}<ImagePlus />{n >= 40
          ? "Gallery full"
          : "Add photos"}{/if}
    </button>
  {/snippet}
  <section class="gallerybar">
    <h2>Gallery <span>{n}</span></h2>
    {#if !room.allow}<span class="readonly">
        <Eye size={17} /> View only
      </span>{:else if n}{@render upload()}{/if}
  </section>
  {#if !n}
    <div class={["empty", { drag }]}>
      <div class="emptyIcon"><Images /></div>
      <h2>{room.allow ? "Add the first photo" : "No photos yet"}</h2>
      <p>
        {room.allow
          ? "Choose photos or drop them here."
          : "Photos will appear here when the host shares them."}
      </p>
      {#if room.allow}{@render upload()}<small>
          JPEG, PNG or WebP · Up to 32 MB per file
        </small>{/if}
    </div>
  {:else}
    <div class="grid">
      {#each [...room.photos].reverse() as p, i (p.id)}<button
          onclick={() => {
            view = p.id;
            confirm = false;
          }}
          aria-label={"View photo " + (n - i)}
        >
          <img src={p.url} alt="" loading="lazy" decoding="async" />
        </button>{/each}
    </div>
    <small class="usage">
      {n} of 40 photos · {(room.usage / MB).toFixed(1)} of 64 MB
    </small>
  {/if}
  <div class="roomnote">
    {#if room.signalLost}<p role="alert">
        Reconnecting to the room service. New guests may need to wait.
      </p>{:else}<p>
        <Clock3 />{room.host
          ? "Keep this tab open and active so guests can connect."
          : "This gallery closes when the host leaves or time runs out."}
      </p>{/if}
  </div>
  {#if drag && n}<div class="droplayer">Drop photos to share</div>{/if}
</main>
{#if photo}
  <Modal title={"Photo " + (pos + 1) + " of " + n} {close} wide>
    <div
      class="picture"
      role="group"
      aria-label="Photo viewer"
      ontouchstart={(e) => (x = e.touches[0].clientX)}
      ontouchend={(e) => {
        const dx = e.changedTouches[0].clientX - x;
        if (Math.abs(dx) > 55) shift(dx > 0 ? -1 : 1);
      }}
    >
      <img
        src={photo.url}
        alt={"Shared photo " + (pos + 1)}
        draggable="false"
      />
      {#if n > 1}<button
          class="iconbtn prev"
          aria-label="Previous photo"
          onclick={() => shift(-1)}
        >
          <ChevronLeft />
        </button><button
          class="iconbtn next"
          aria-label="Next photo"
          onclick={() => shift(1)}
        >
          <ChevronRight />
        </button>{/if}
    </div>
    <div class="viewerbar">
      {#if confirm}<button class="secondary" onclick={() => (confirm = false)}>
          Cancel
        </button><button
          class="danger"
          onclick={() => {
            room.remove(photo.id);
            close();
          }}
        >
          Remove for everyone
        </button>
      {:else}
        {#if room.host || photo.mine}<button
            class="secondary"
            onclick={() => (confirm = true)}
          >
            <Trash2 />Remove
          </button>{/if}
        {#if room.settings.downloads || room.host || photo.mine}<a
            class="primary"
            href={photo.url}
            download={"paperdrop-" +
              (pos + 1) +
              "." +
              photo.blob.type.split("/")[1]}
          >
            <Download />Save photo
          </a>{/if}
      {/if}
    </div>
  </Modal>
{/if}

{#if roster}
  <Modal title="People online" close={() => (roster = false)}>
    {#each room.roster as person}
      <div class="person">
        <strong>
          {person.label}{room.self === person.label ? " (you)" : ""}
        </strong><span>{person.activity}{person.relay ? " · Relay" : ""}</span>
      </div>
    {/each}
  </Modal>
{/if}
