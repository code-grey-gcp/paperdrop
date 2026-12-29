<script lang="ts">
  import { onMount } from "svelte";
  import {
    CircleHelp,
    Moon,
    Sun,
    Plus,
    Copy,
    Clock3,
    Network,
    CloudOff,
    Settings2,
    LoaderCircle,
    Images,
    Share2,
    LogOut,
    QrCode,
    ShieldCheck,
    Eye,
    Link2,
    KeyRound,
    Timer,
  } from "@lucide/svelte";
  import { Room, defaults, type Settings, type RoomView } from "../lib/room";
  import { codeText, randomCode, clean, alphabet } from "../lib/transport";
  import Gallery from "./Gallery.svelte";
  import Options from "./Settings.svelte";
  import Prints from "./Prints.svelte";
  import Modal from "./Modal.svelte";
  type Panel =
    "new" | "help" | "privacy" | "invite" | "settings" | "leave" | "";
  let panel = $state<Panel>(""),
    room = $state.raw<RoomView | null>(null);
  let session: Room | null = null;
  let code = $state(""),
    error = $state(""),
    msg = $state(""),
    dark = $state(false),
    qr = $state(""),
    timer: ReturnType<typeof setTimeout>;
  const close = () => (panel = "");
  const toast = (s: string) => {
    clearTimeout(timer);
    msg = s;
    timer = setTimeout(() => (msg = ""), 3600);
  };
  async function copy(s: string, label: string) {
    try {
      await navigator.clipboard.writeText(s);
      toast(label + " copied");
    } catch {
      window.prompt("Copy " + label.toLowerCase(), s);
    }
  }
  function invite() {
    if (room) return;
    const c = clean(location.hash.slice(1));
    if (c.length === 8) code = c;
  }
  function end() {
    room?.end();
  }
  function warn(e: BeforeUnloadEvent) {
    if (room?.host && !room.connecting) {
      e.preventDefault();
      e.returnValue = true;
    }
  }
  onMount(() => {
    try {
      dark = localStorage.getItem("paperdrop-theme") === "night";
    } catch {}
    invite();
    return () => {
      end();
      clearTimeout(timer);
    };
  });
  function switchTheme() {
    dark = !dark;
    try {
      localStorage.setItem("paperdrop-theme", dark ? "night" : "day");
    } catch {}
  }
  function launch(settings?: Settings) {
    if (room) return;
    error = "";
    msg = "";
    close();
    if (!globalThis.crypto?.getRandomValues) {
      error = "Open this page in a secure browser.";
      return;
    }
    const r: Room = new Room(
      settings ? randomCode() : code,
      !!settings,
      settings || defaults,
      {
        update: () => {
          if (session === r) room = r.snapshot();
        },
        notice: toast,
        exit: (reason: string) => {
          if (session !== r) return;
          session = null;
          room = null;
          close();
          error = reason;
          msg = "";
          qr = "";
          if (!reason || r.host) code = "";
        },
      },
    );
    session = r;
    room = r.snapshot();
    if (location.hash)
      history.replaceState(null, "", location.pathname + location.search);
    void r.start();
  }
  function join() {
    if (
      code.length !== 8 ||
      Array.from(code).some((c) => !alphabet.includes(c))
    ) {
      error = "Enter an 8-character room code, like K7MP-4FQX.";
      return;
    }
    launch();
  }
  function changeCode(e: Event) {
    const field = e.target as HTMLInputElement;
    code = clean(field.value.split("#").pop() || "");
    field.value = codeText(code);
    error = "";
  }
  let exitText = $derived(room?.host ? "End room" : "Leave room");
  let url = $derived(
    room ? location.origin + location.pathname + "#" + codeText(room.code) : "",
  );
  async function open(p: Panel) {
    panel = p;
    msg = "";
    if (p === "invite" && !qr) {
      const current = url;
      try {
        const QR = await import("qrcode");
        const src = await QR.toDataURL(current, { width: 368, margin: 2 });
        if (current === url) qr = src;
      } catch {
        toast("QR unavailable. Use the link or code.");
      }
    }
  }
  async function share() {
    try {
      await navigator.share({
        title: "Paperdrop",
        text: "Join my photo room on Paperdrop",
        url,
      });
    } catch (e) {
      if ((e as Error).name !== "AbortError")
        toast("Couldn’t open sharing. Copy the link instead.");
    }
  }
</script>

<svelte:window onpagehide={end} onhashchange={invite} onbeforeunload={warn} />
<div class={["app", { night: dark }]}>
  <header class="wrap">
    <div class="brand">
      <img src="/favicon.svg" width="44" height="44" alt="" />Paperdrop
    </div>
    <nav>
      <button
        class="textbtn help"
        aria-label="How it works"
        onclick={() => open("help")}
      >
        <CircleHelp /><span>How it works</span>
      </button>
      <button
        class="iconbtn theme"
        aria-label={dark ? "Use light theme" : "Use dark theme"}
        onclick={switchTheme}
      >
        {#if dark}<Sun />{:else}<Moon />{/if}
      </button>
      {#if room && !room.connecting}<button
          class="secondary exit"
          onclick={() => open("leave")}
        >
          <LogOut />{exitText}
        </button>{/if}
    </nav>
  </header>
  {#if !room}
    <main class="home wrap">
      <section class="intro">
        <h1>Share photos.<br />No sign-up<span>.</span></h1>
        <p>
          Create a temporary room to share photos and art directly with friends.
          All you need is a code.
        </p>
        <div class="choices">
          <button class="primary fill create" onclick={() => open("new")}>
            <Plus />Create room
          </button>
          <div class="divide">or</div>
          <form
            class="join"
            onsubmit={(e) => {
              e.preventDefault();
              join();
            }}
          >
            <div class="codebox">
              <KeyRound /><input
                value={codeText(code)}
                placeholder="Enter room code"
                aria-label="Room code"
                autocapitalize="characters"
                spellcheck="false"
                autocomplete="off"
                oninput={changeCode}
              />
            </div>
            <button class="black" type="submit">Join</button>
          </form>
          {#if error}<p class="error" role="alert">{error}</p>{/if}
        </div>
      </section>
      <Prints />
    </main>
  {:else if room.connecting}
    <main class="connecting">
      <LoaderCircle class="spin" />
      <h2>
        {room.host
          ? "Creating your room…"
          : room.retrying
            ? "Trying an encrypted relay…"
            : "Connecting to the host…"}
      </h2>
      <p>
        {room.host
          ? "Setting up your temporary gallery."
          : room.retrying
            ? "The direct connection timed out. Keep this tab open."
            : "Keep this tab open while you connect."}
      </p>
      <button class="secondary" onclick={end}>Cancel</button>
    </main>
  {:else}<div class="wrap live"><Gallery {room} {open} {copy} /></div>{/if}
  <footer class="wrap">
    <div class="features">
      <span><Network />Peer-to-peer</span><span>
        <CloudOff />No cloud storage
      </span><span><Timer />Temporary rooms</span>
    </div>
    <button class="textbtn" onclick={() => open("privacy")}>
      <ShieldCheck />Privacy
    </button>
  </footer>
  {#if panel === "new" || panel === "settings"}
    <Modal title={room ? "Room settings" : "Create a room"} {close}>
      <Options
        {room}
        save={(s) => {
          if (room) {
            room.updateSettings(s);
            close();
            toast("Room settings saved");
          } else launch(s);
        }}
      />
    </Modal>
  {:else if panel === "privacy" || panel === "help"}
    <Modal title={panel === "help" ? "How it works" : "Privacy"} {close}>
      <div class="info">
        {#if panel === "privacy"}
          <section>
            <Network />
            <div>
              <h3>Direct connections</h3>
              <p>
                People in the room see no account or profile. WebRTC can reveal
                network addresses to the host and connected peers. Share invites
                only with people you trust.
              </p>
            </div>
          </section>
          <section>
            <CloudOff />
            <div>
              <h3>Photos stay on devices</h3>
              <p>
                The host’s browser sends pictures to each guest. The server
                handles room timing and encrypted connection messages.
                Cloudflare and Google STUN help browsers find a direct route. If
                that fails, Cloudflare forwards encrypted data between the
                browsers without storing the pictures.
              </p>
            </div>
          </section>
          <section>
            <Eye />
            <div>
              <h3>Copies can outlast a room</h3>
              <p>
                Paperdrop removes file names and camera metadata, then shares a
                copy up to 3,072 pixels on the long side. People can save what
                they see, even with downloads hidden.
              </p>
            </div>
          </section>
        {:else}
          <section>
            <Settings2 />
            <div>
              <h3>Make a room</h3>
              <p>
                Choose how long it lasts, how many people can join and who can
                post photos. No accounts or profiles.
              </p>
            </div>
          </section>
          <section>
            <QrCode />
            <div>
              <h3>Invite your people</h3>
              <p>
                Send the code or link, or have a friend scan the QR code. Anyone
                with the code can join until you lock the room.
              </p>
            </div>
          </section>
          <section>
            <Images />
            <div>
              <h3>Share your work</h3>
              <p>
                Pick photos from your device. They travel between browsers, with
                the host distributing them. Keep the host tab open and active,
                especially on mobile.
              </p>
            </div>
          </section>
          <p class="callout">
            <Clock3 />Leaving as host or reaching the time limit closes the
            gallery for everyone.
          </p>
        {/if}
        <button
          class="secondary fill"
          onclick={() => open(panel === "help" ? "privacy" : "help")}
        >
          {panel === "help" ? "Privacy details" : "How it works"}
        </button>
      </div>
    </Modal>
  {:else if room && panel === "invite"}
    <Modal title="Invite people" {close}>
      <div class="invite">
        <p>
          {room.settings.locked
            ? "This room is locked. Unlock it in settings to admit new guests."
            : "Scan to join, or share the room code or link."}
        </p>
        {#if qr}<div class="qr">
            <img
              width="184"
              height="184"
              src={qr}
              alt="Scan to join this room"
            />
          </div>{/if}
        <button
          class="bigcode"
          onclick={() => room && copy(codeText(room.code), "Code")}
        >
          {codeText(room.code)}<Copy />
        </button>
        <div class="inviteActions">
          <button class="primary fill" onclick={() => copy(url, "Invite link")}>
            <Link2 />Copy link
          </button>
          {#if typeof navigator.share === "function"}<button
              class="secondary fill"
              onclick={share}
            >
              <Share2 />Share
            </button>{/if}
        </div>
        <small>
          Anyone with the invite can join while the room is unlocked.
        </small>
        {#if msg}<div class="insideToast" role="status">{msg}</div>{/if}
      </div>
    </Modal>
  {:else if room && panel === "leave"}
    <Modal title={exitText + "?"} {close}>
      <p>
        {room.host
          ? "Everyone will disconnect and the gallery will disappear. Save any photos you want to keep first."
          : "Your photos will stay in this room until the host removes them or the room ends."}
      </p>
      <div class="confirm">
        <button class="secondary" onclick={close}>Cancel</button><button
          class="danger"
          onclick={end}
        >
          {exitText}
        </button>
      </div>
    </Modal>
  {/if}
  {#if msg && !panel}<div role="status" class="toast">{msg}</div>{/if}
</div>
