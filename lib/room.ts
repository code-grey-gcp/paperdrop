import { LocalPeer, type LocalChannel } from "./local";
import {
  Pipe,
  secret,
  MAX_TOTAL,
  makePC,
  describe,
  rendezvous,
  ConnectError,
  wait,
  directError,
} from "./transport";
import { prepare, checkPhoto, type Photo } from "./photo";

export type Settings = {
  name: string;
  minutes: number;
  capacity: number;
  guests: boolean;
  downloads: boolean;
  locked: boolean;
};
export const defaults: Settings = {
  name: "",
  minutes: 60,
  capacity: 6,
  guests: true,
  downloads: true,
  locked: false,
};
type EventHandlers = {
  update: () => void;
  notice: (message: string) => void;
  exit: (reason: string) => void;
};
type Wire = Awaited<ReturnType<typeof rendezvous>>;
const timeoutReason = "The room has expired.";
export class Room {
  private wire!: Wire;
  private token = secret();
  private pipes = new Map<string, Pipe>();
  private calls = new Map<string, RTCPeerConnection | LocalPeer>();
  private local?: BroadcastChannel;
  private localRoom() {
    try {
      this.local = new BroadcastChannel("pd-local-" + this.code);
    } catch {
      return;
    }
    this.local.onmessage = (e) => {
      const id = e.data;
      if (
        this.closed ||
        !this.local ||
        typeof id !== "string" ||
        !/^[a-f0-9]{64}$/.test(id) ||
        this.calls.has(id)
      )
        return;
      const error = this.settings.locked
        ? "This room is locked. Ask the host to unlock it."
        : this.calls.size >= this.settings.capacity - 1
          ? "This room is full. Try again when someone leaves."
          : "";
      this.local.postMessage({ id, error });
      if (!error) this.addLocal(id);
    };
  }
  private addLocal(id: string) {
    const pc = new LocalPeer("pd-tab-" + this.code + "-" + id);
    this.calls.set(id, pc);
    this.attach(id, pc, pc.channel);
  }
  private async nearby() {
    if (!("BroadcastChannel" in globalThis)) return false;
    let bus: BroadcastChannel;
    try {
      bus = new BroadcastChannel("pd-local-" + this.code);
    } catch {
      return false;
    }
    // Listen before announcing so no first frame can be lost.
    const pc = new LocalPeer("pd-tab-" + this.code + "-" + this.token);
    const result = await new Promise<string | null>((resolve) => {
      const t = setTimeout(() => resolve(null), 240);
      bus.onmessage = (e) => {
        if (e.data?.id === this.token) {
          clearTimeout(t);
          resolve(e.data.error);
        }
      };
      bus.postMessage(this.token);
    });
    bus.close();
    if (result !== "" || this.closed) {
      pc.close();
      if (result) throw Error(result);
      return false;
    }
    this.calls.set(this.token, pc);
    this.attach(this.token, pc, pc.channel);
    setTimeout(() => {
      if (!this.closed && this.connecting) this.end(directError);
    }, 6000);
    return true;
  }
  private answering = new Set<string>();
  private unconfirmed = new Map<string, Blob>();
  private poll?: ReturnType<typeof setTimeout>;
  private timer?: ReturnType<typeof setTimeout>;
  private live = false;
  private hostPipe?: Pipe;
  private created = false;
  private nextGuest = 1;
  private activity = "Online";
  private choosingTimer?: ReturnType<typeof setTimeout>;
  private roster = [{ label: "Host", activity: "Online" }];
  private self = "Host";
  private announce(activity: string) {
    clearTimeout(this.choosingTimer);
    if (this.closed || this.activity === activity) return;
    this.activity = activity;
    if (this.host) this.sync();
    else this.hostPipe?.send({ t: "activity", activity });
  }
  picker(open: boolean) {
    this.announce(open ? "Choosing photos" : "Online");
    if (open)
      this.choosingTimer = setTimeout(() => this.announce("Online"), 45000);
  }
  photos: Photo[] = [];
  count = 1;
  until = 0;
  closed = false;
  connecting = true;
  progress = "";
  signalLost = false;
  constructor(
    public code: string,
    public host: boolean,
    public settings: Settings,
    private events: EventHandlers,
  ) {}
  change = () => {
    if (!this.closed) this.events.update();
  };
  private notice = (s: string) => {
    if (!this.closed) this.events.notice(s);
  };
  get usage() {
    return this.photos.reduce((n, p) => n + p.blob.size, 0);
  }
  get allow() {
    return this.host || this.settings.guests;
  }
  private setExpiry({ until, now }: { until: number; now: number }) {
    this.until = Date.now() + (until - now);
    this.timer = setTimeout(
      () => this.end(timeoutReason),
      Math.max(0, until - now),
    );
  }
  snapshot() {
    return {
      roster: this.roster,
      self: this.self,
      picker: this.picker.bind(this),
      host: this.host,
      settings: this.settings,
      code: this.code,
      photos: this.photos,
      count: this.count,
      until: this.until,
      allow: this.allow,
      usage: this.usage,
      connecting: this.connecting,
      progress: this.progress,
      signalLost: this.signalLost,
      end: this.end.bind(this),
      upload: this.upload.bind(this),
      remove: this.remove.bind(this),
      updateSettings: this.updateSettings.bind(this),
    };
  }
  async start() {
    try {
      this.wire = await rendezvous(this.code);
      if (this.closed) return;
      if (this.host) {
        const res = await this.wire.post("create", {
          owner: this.token,
          minutes: this.settings.minutes,
        });
        this.created = true;
        if (this.closed) {
          this.release();
          return;
        }
        this.setExpiry(res);
        this.live = true;
        this.connecting = false;
        this.localRoom();
        this.change();
        void this.listen();
      } else {
        const info = await this.wire.post("lookup");
        if (this.closed) return;
        this.setExpiry(info);
        if ((await this.nearby()) || this.closed) return;
        const pc = makePC();
        const peer = this.token;
        this.track(peer, pc);
        const ch = pc.createDataChannel("paperdrop", { ordered: true });
        this.attach(peer, pc, ch);
        const box = await this.wire.seal(
          await describe(pc, true),
          "offer" + peer,
        );
        if (this.closed) return;
        await this.wire.post("offer", { peer, box });
        const stop = Date.now() + 31000;
        while (!this.closed && Date.now() < stop) {
          await wait(160);
          if (this.closed) return;
          const { answer } = await this.wire.post("check", { peer });
          if (!answer) continue;
          const desc = await this.wire.open(answer, "answer" + peer);
          this.clearCall();
          if (desc.error) throw new Error(desc.error);
          await pc.setRemoteDescription(desc);
          return;
        }
        if (!this.closed)
          this.end(
            "The host didn’t respond. Ask them to keep the room open and try again.",
          );
      }
    } catch (e) {
      this.end(
        e instanceof Error && e.name === "Error" ? e.message : directError,
      );
    }
  }
  private track(id: string, pc: RTCPeerConnection) {
    this.calls.set(id, pc);
    const drop = () => {
      if (this.closed || this.calls.get(id) !== pc) return;
      const pipe = this.pipes.get(id);
      if (pipe) pipe.close();
      else {
        this.calls.delete(id);
        pc.close();
        if (!this.host) this.end(directError);
      }
    };
    pc.onconnectionstatechange = () => {
      if (pc.connectionState === "failed" || pc.connectionState === "closed")
        drop();
      if (pc.connectionState === "disconnected")
        setTimeout(() => {
          if (pc.connectionState === "disconnected") drop();
        }, 11000);
    };
    setTimeout(() => {
      if (!this.pipes.get(id)?.ready) drop();
    }, 36000);
  }
  private async listen() {
    if (this.closed) return;
    let delay = 1400;
    try {
      const { offers = [], waited } = await this.wire.post("listen", {
        owner: this.token,
      });
      if (this.closed) return;
      delay = waited ? 60 : 1000;
      for (const o of offers) {
        if (!this.answering.has(o.peer) && !this.calls.has(o.peer))
          void this.answer(o);
      }
      if (this.signalLost) {
        this.signalLost = false;
        this.change();
      }
    } catch (e) {
      if (e instanceof ConnectError && [403, 404].includes(e.status))
        return this.end("The room is no longer available.");
      this.signalLost = true;
      this.change();
    }
    if (!this.closed)
      this.poll = setTimeout(
        () => void this.listen(),
        this.signalLost ? 4500 : delay,
      );
  }
  private async answer({ peer, offer }: { peer: string; offer: string }) {
    this.answering.add(peer);
    const respond = async (data: object) => {
      const box = await this.wire.seal(data, "answer" + peer);
      if (!this.closed)
        await this.wire.post("answer", { owner: this.token, peer, box });
    };
    try {
      const desc = await this.wire.open(offer, "offer" + peer);
      if (this.closed) return;
      if (this.settings.locked)
        return await respond({
          error: "This room is locked. Ask the host to unlock it.",
        });
      if (this.calls.size >= this.settings.capacity - 1)
        return await respond({
          error: "This room is full. Try again when someone leaves.",
        });
      const pc = makePC();
      this.track(peer, pc);
      pc.ondatachannel = (e) => {
        if (
          e.channel.label !== "paperdrop" ||
          this.pipes.has(peer) ||
          this.settings.locked
        ) {
          e.channel.close();
          return;
        }
        this.attach(peer, pc, e.channel);
      };
      await pc.setRemoteDescription(desc);
      const data = await describe(pc, false);
      if (!this.closed) await respond(data);
    } catch {
      this.pipes.get(peer)?.close();
      this.calls.get(peer)?.close();
      this.calls.delete(peer);
      if (!this.closed) await respond({ error: directError }).catch(() => {});
    } finally {
      this.answering.delete(peer);
    }
  }
  private attach(
    id: string,
    pc: RTCPeerConnection | LocalPeer,
    ch: RTCDataChannel | LocalChannel,
  ) {
    if (this.closed) {
      pc.close();
      return;
    }
    const pipe: Pipe = new Pipe(
      pc,
      ch,
      id,
      (m, b) => this.receive(pipe, m, b),
      () => {
        this.pipes.delete(id);
        this.calls.delete(id);
        if (this.closed) return;
        if (!this.host)
          this.end(
            this.live
              ? "Disconnected from the host. Rejoin with the room code if it’s still open."
              : directError,
          );
        else if (pipe.ready) {
          this.sync();
          this.notice(pipe.label + " left the room.");
        }
      },
    );
    this.pipes.set(id, pipe);
    const opened = () => {
      if (pipe.ready || this.closed) return;
      if (!this.host) {
        this.hostPipe = pipe;
        return;
      }
      if (this.settings.locked) {
        pipe.close();
        return;
      }
      pipe.label = "Guest " + this.nextGuest++;
      pipe.ready = true;
      this.sync();
      for (const p of this.photos)
        pipe.send({ t: "photo", id: p.id, mine: false }, p.blob);
      this.notice(pipe.label + " joined the room.");
    };
    ch.onopen = opened;
    if (ch.readyState === "open") opened();
  }
  private sync() {
    const peers = [...this.pipes.values()].filter((p) => p.ready);
    this.count = peers.length + 1;
    this.roster = [
      { label: "Host", activity: this.activity },
      ...peers.map((p) => ({ label: p.label, activity: p.activity })),
    ];
    peers.forEach((p) =>
      p.send({
        t: "state",
        count: this.count,
        settings: this.settings,
        roster: this.roster,
        self: p.label,
      }),
    );
    this.change();
  }
  updateSettings(s: Settings) {
    if (!this.host || this.closed) return;
    this.settings = { ...s, capacity: Math.max(s.capacity, this.count) };
    this.sync();
  }
  private async receive(pipe: Pipe, m: Record<string, any>, blob?: Blob) {
    if (this.closed) return;
    if (!this.host && m.t === "state") {
      const s = m.settings;
      if (
        typeof s?.name !== "string" ||
        s.name.length > 48 ||
        ![2, 4, 6, 8].includes(s.capacity) ||
        !Number.isInteger(m.count) ||
        m.count < 1 ||
        m.count > 8
      )
        throw Error();
      this.settings = {
        name: s.name,
        minutes: Number(s.minutes),
        capacity: s.capacity,
        guests: !!s.guests,
        downloads: !!s.downloads,
        locked: !!s.locked,
      };
      if (
        !Array.isArray(m.roster) ||
        m.roster.length !== m.count ||
        m.roster.some(
          (p: any) =>
            typeof p?.label !== "string" ||
            !/^(Host|Guest [0-9]{1,7})$/.test(p.label) ||
            !["Online", "Choosing photos", "Sharing photos"].includes(
              p.activity,
            ),
        )
      )
        throw Error();
      if (this.live) {
        const joined = m.roster.find(
          (p: any) => !this.roster.some((x) => x.label === p.label),
        );
        const left = this.roster.find(
          (p) => !m.roster.some((x: any) => x.label === p.label),
        );
        if (joined) this.notice(joined.label + " joined the room.");
        if (left) this.notice(left.label + " left the room.");
      }
      this.roster = m.roster;
      this.self = m.self;
      this.count = m.count;
      pipe.ready = true;
      this.hostPipe = pipe;
      this.live = true;
      this.connecting = false;
      this.change();
      return;
    }
    if (!pipe.ready) throw Error();
    if (!this.host && m.t === "end")
      return this.end("The host closed the room.");
    if (this.host && m.t === "activity") {
      if (!["Online", "Choosing photos", "Sharing photos"].includes(m.activity))
        throw Error();
      if (
        m.activity !== pipe.activity &&
        (m.activity === "Online" || Date.now() - pipe.lastActivity > 200)
      ) {
        pipe.lastActivity = Date.now();
        pipe.activity = m.activity;
        this.sync();
      }
      return;
    }
    if (m.t === "remove") {
      if (
        !this.host ||
        this.photos.some((p) => p.id === m.id && p.from === pipe.id)
      )
        this.erase(m.id);
      return;
    }
    if (!this.host && m.t === "ack") {
      const pending = this.unconfirmed.get(m.id);
      if (!pending) return;
      this.unconfirmed.delete(m.id);
      if (m.error)
        this.notice(
          m.error === "denied"
            ? "Only the host can post."
            : "Gallery full. Remove a photo before adding more.",
        );
      else this.add(m.id, pending, true, "me");
      this.change();
      return;
    }
    if (m.t === "photo" && blob) {
      if (
        this.host &&
        (!this.settings.guests ||
          this.full(blob) ||
          this.photos.some((p) => p.id === m.id))
      ) {
        pipe.send({
          t: "ack",
          id: m.id,
          error: this.settings.guests ? "full" : "denied",
        });
        return;
      }
      await checkPhoto(blob);
      if (this.closed || pipe.ended) return;
      if (
        this.full(blob) ||
        this.photos.some((p) => p.id === m.id) ||
        (this.host && !this.settings.guests)
      ) {
        if (this.host) pipe.send({ t: "ack", id: m.id, error: "full" });
        return;
      }
      this.add(m.id, blob, false, pipe.id);
    }
  }
  private full(blob: Blob) {
    return this.photos.length >= 40 || this.usage + blob.size > MAX_TOTAL;
  }
  private add(id: string, blob: Blob, mine: boolean, from: string) {
    this.photos = [
      ...this.photos,
      { id, blob, url: URL.createObjectURL(blob), mine, from },
    ];
    if (this.host)
      for (const p of this.pipes.values()) {
        if (!p.ready) continue;
        if (p.id === from) p.send({ t: "ack", id });
        else p.send({ t: "photo", id }, blob);
      }
    this.change();
  }
  async upload(files: File[]) {
    if (!this.allow || this.progress || this.closed || !files.length) return;
    this.announce("Sharing photos");
    let skipped = 0,
      reason = "";
    if (files.length > 40) {
      skipped = files.length - 40;
      reason = "Choose up to 40 photos.";
      files = files.slice(0, 40);
    }
    for (let i = 0; i < files.length; i++) {
      if (this.closed || !this.allow) break;
      this.progress =
        files.length === 1
          ? "Preparing photo…"
          : "Preparing " + (i + 1) + " of " + files.length + "…";
      this.change();
      try {
        const blob = await prepare(files[i]);
        if (this.closed || !this.allow) break;
        if (this.full(blob)) {
          skipped += files.length - i;
          reason = "Gallery full. Remove a photo before adding more.";
          break;
        }
        const id = secret();
        if (this.host) this.add(id, blob, true, "me");
        else {
          this.progress = "Sharing " + (i + 1) + " of " + files.length + "…";
          this.change();
          this.unconfirmed.set(id, blob);
          this.hostPipe!.send({ t: "photo", id }, blob);
          const stop = Date.now() + 90000;
          while (!this.closed && this.unconfirmed.has(id) && Date.now() < stop)
            await wait(90);
          if (this.unconfirmed.has(id)) {
            this.end("The host stopped responding. Try rejoining.");
            return;
          }
        }
      } catch (e) {
        skipped++;
        reason = e instanceof Error ? e.message : "Choose another photo.";
      }
    }
    this.progress = "";
    this.announce("Online");
    this.change();
    if (skipped)
      this.notice((skipped > 1 ? skipped + " skipped. " : "") + reason);
  }
  remove(id: string) {
    if (this.host) this.erase(id);
    else if (this.photos.some((p) => p.mine && p.id === id))
      this.hostPipe?.send({ t: "remove", id });
  }
  private erase(id: string) {
    const p = this.photos.find((p) => p.id === id);
    if (!p) return;
    URL.revokeObjectURL(p.url);
    this.photos = this.photos.filter((p) => p.id !== id);
    if (this.host)
      for (const peer of this.pipes.values())
        if (peer.ready) peer.send({ t: "remove", id });
    this.change();
  }
  private clearCall() {
    void this.wire.post("clear", { peer: this.token }, true).catch(() => {});
  }
  private release() {
    void this.wire.post("close", { owner: this.token }, true).catch(() => {});
  }
  end(reason = "") {
    if (this.closed) return;
    this.closed = true;
    this.local?.close();
    this.local = undefined;
    clearTimeout(this.choosingTimer);
    clearTimeout(this.poll);
    clearTimeout(this.timer);
    if (this.host && this.created) this.release();
    if (!this.host && this.wire) this.clearCall();
    const cleanup = () => {
      for (const p of this.pipes.values()) p.close();
      for (const pc of this.calls.values()) pc.close();
      this.pipes.clear();
      this.calls.clear();
      this.unconfirmed.clear();
    };
    if (this.host && this.count > 1) {
      for (const p of this.pipes.values()) if (p.ready) p.send({ t: "end" });
      setTimeout(cleanup, 180);
    } else cleanup();
    this.photos.forEach((p) => URL.revokeObjectURL(p.url));
    this.photos = [];
    this.events.exit(reason);
  }
}

export type RoomView = ReturnType<Room["snapshot"]>;
