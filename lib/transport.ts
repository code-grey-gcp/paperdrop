import type { Admission, Relay } from "./relay";
import type { LocalPeer, LocalChannel } from "./local";
export const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
export const codeText = (s: string) =>
  s.length > 4 ? s.slice(0, 4) + "-" + s.slice(4) : s;
export const clean = (s: string) =>
  s
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, "")
    .slice(0, 8);
export const randomCode = () =>
  Array.from(
    crypto.getRandomValues(new Uint8Array(8)),
    (b) => alphabet[b % 32],
  ).join("");
const hex = (v: Uint8Array) =>
  Array.from(v, (b) => b.toString(16).padStart(2, "0")).join("");
export const secret = () => hex(crypto.getRandomValues(new Uint8Array(32)));
export const wait = (t: number) => new Promise<void>((r) => setTimeout(r, t));
const utf = new TextEncoder();
export class ConnectError extends Error {
  constructor(
    msg: string,
    public status = 0,
  ) {
    super(msg);
  }
}
export const directError =
  "Couldn’t connect directly. Keep the host tab open and try the same Wi-Fi or another network.";

export async function rendezvous(code: string) {
  if (!window.RTCPeerConnection || !crypto.subtle)
    throw new Error(
      "Open Paperdrop over HTTPS in a browser with WebRTC support.",
    );
  const digest = (s: string) =>
    crypto.subtle.digest("SHA-256", utf.encode(s + ":" + code));
  const room = hex(new Uint8Array(await digest("paperdrop-v1")));
  const key = await crypto.subtle.importKey(
    "raw",
    await digest("paperdrop-box-v1"),
    { name: "AES-GCM" },
    false,
    ["encrypt", "decrypt"],
  );
  return {
    async seal(data: object, context: string) {
      const iv = crypto.getRandomValues(new Uint8Array(12));
      const result = await crypto.subtle.encrypt(
        { name: "AES-GCM", iv, additionalData: utf.encode(context) },
        key,
        utf.encode(JSON.stringify(data)),
      );
      return btoa(String.fromCharCode(...iv, ...new Uint8Array(result)));
    },
    async open(box: string, context: string) {
      const bytes = Uint8Array.from(atob(box), (s) => s.charCodeAt(0));
      const out = await crypto.subtle.decrypt(
        {
          name: "AES-GCM",
          iv: bytes.subarray(0, 12),
          additionalData: utf.encode(context),
        },
        key,
        bytes.subarray(12),
      );
      return JSON.parse(new TextDecoder().decode(out));
    },
    async post(action: string, fields: object = {}, keepalive = false) {
      const ac = new AbortController();
      const timer = setTimeout(() => ac.abort(), 9000);
      try {
        const r = await fetch("/api/signal", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ room, action, ...fields }),
          keepalive,
          signal: ac.signal,
          cache: "no-store",
        });
        const data = (await r.json()) as {
          until: number;
          now: number;
          error?: string;
          answer?: string;
          waited?: boolean;
          offers: { peer: string; offer: string; retry?: boolean }[];
          fallback?: boolean;
          relay?: Admission;
        };
        if (!r.ok)
          throw new ConnectError(data.error || "Room unavailable.", r.status);
        return data;
      } catch (err) {
        if (err instanceof ConnectError) throw err;
        throw new ConnectError(
          "Can’t reach the room service. Check your connection and try again.",
        );
      } finally {
        clearTimeout(timer);
      }
    },
  };
}

export function makePC() {
  return new RTCPeerConnection({
    iceServers: [
      {
        urls: ["stun:stun.cloudflare.com:3478", "stun:stun.l.google.com:19302"],
      },
    ],
  });
}
export async function describe(pc: RTCPeerConnection, offer: boolean) {
  await pc.setLocalDescription(
    offer ? await pc.createOffer() : await pc.createAnswer(),
  );
  if (pc.iceGatheringState !== "complete")
    await new Promise<void>((resolve) => {
      const finish = () => {
        clearTimeout(timer);
        pc.removeEventListener("icegatheringstatechange", changed);
        resolve();
      };
      const changed = () => {
        if (pc.iceGatheringState === "complete") finish();
      };
      const timer = setTimeout(finish, 2600);
      pc.addEventListener("icegatheringstatechange", changed);
    });
  if (!pc.localDescription) throw new Error(directError);
  return pc.localDescription.toJSON();
}
export const MB = 1024 * 1024;
export const MAX_IMAGE = 8 * MB;
export const MAX_TOTAL = 64 * MB;
const chunk = 16 * 1024;
type Envelope = Record<string, any>;
// Queue complete frames on each ordered channel. A slow guest cannot block another.
export class Pipe {
  private output = Promise.resolve();
  private input = Promise.resolve();
  private header?: Envelope;
  private parts: ArrayBuffer[] = [];
  private received = 0;
  private queued = 0;
  private backlog = 0;
  private bytes = 0;
  private packets = 0;
  private windowStart = Date.now();
  ended = false;
  ready = false;
  label = "";
  activity = "Online";
  lastActivity = 0;
  constructor(
    public pc: RTCPeerConnection | LocalPeer | Relay,
    public channel: RTCDataChannel | LocalChannel | Relay,
    public id: string,
    receive: (msg: Envelope, blob?: Blob) => Promise<void>,
    private lost: () => void,
  ) {
    channel.binaryType = "arraybuffer";
    channel.onclose = channel.onerror = () => this.close();
    channel.onmessage = ({ data }: { data: unknown }) => {
      const size =
        typeof data === "string"
          ? data.length * 2
          : data instanceof ArrayBuffer
            ? data.byteLength
            : 0;
      if (
        !size ||
        size > chunk ||
        ++this.backlog > 5000 ||
        (this.bytes += size) > MAX_TOTAL + MB
      ) {
        this.close();
        return;
      }
      this.input = this.input
        .then(async () => {
          if (this.ended) return;
          if (typeof data === "string") {
            if (Date.now() - this.windowStart > 10000) {
              this.windowStart = Date.now();
              this.packets = 0;
            }
            if (++this.packets > 260 || this.header || data.length > 2048)
              throw Error();
            const m = JSON.parse(data);
            if (m.t !== "photo") return receive(m);
            if (
              !Number.isInteger(m.size) ||
              m.size <= 0 ||
              m.size > MAX_IMAGE ||
              !["image/webp", "image/jpeg", "image/png"].includes(m.mime) ||
              typeof m.id !== "string" ||
              !/^[a-f0-9]{64}$/.test(m.id)
            )
              throw Error();
            this.header = m;
            this.parts = [];
            this.received = 0;
          } else {
            if (
              !(data instanceof ArrayBuffer) ||
              !this.header ||
              data.byteLength !==
                Math.min(chunk, this.header.size - this.received)
            )
              throw Error();
            this.parts.push(data);
            this.received += data.byteLength;
            if (this.received === this.header.size) {
              const m = this.header;
              const blob = new Blob(this.parts, { type: m.mime });
              this.header = undefined;
              this.parts = [];
              await receive(m, blob);
            }
          }
        })
        .finally(() => {
          this.backlog--;
          this.bytes -= size;
        })
        .catch(() => this.close());
    };
  }
  send(m: Envelope, blob?: Blob) {
    if (this.ended) return;
    if (++this.queued > 180) {
      this.close();
      return;
    }
    this.output = this.output
      .then(async () => {
        if (this.ended) return;
        const dc = this.channel;
        const drain = async () => {
          let loops = 0;
          while (dc.bufferedAmount > 384 * 1024) {
            if (this.ended || dc.readyState !== "open" || ++loops > 1500)
              throw Error();
            await wait(20);
          }
        };
        await drain();
        dc.send(
          JSON.stringify(blob ? { ...m, size: blob.size, mime: blob.type } : m),
        );
        if (blob) {
          const bytes = await blob.arrayBuffer();
          for (let i = 0; i < bytes.byteLength; i += chunk) {
            if (dc.bufferedAmount > 384 * 1024) await drain();
            dc.send(bytes.slice(i, i + chunk));
          }
        }
        this.queued--;
      })
      .catch(() => this.close());
  }
  close() {
    if (this.ended) return;
    this.ended = true;
    this.parts = [];
    this.channel.close();
    this.pc.close();
    this.lost();
  }
}
