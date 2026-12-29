export type Admission = { url: string; ticket: string };
const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });

// A fresh pair of keys per retry. Public keys travel only in authenticated
// signaling boxes. No secret, room code or invitation goes to the relay.
export async function exchange() {
  const algorithm = { name: "ECDH", namedCurve: "P-256" };
  const keys = await crypto.subtle.generateKey(algorithm, false, ["deriveKey"]);
  const raw = await crypto.subtle.exportKey("raw", keys.publicKey);
  return {
    publicKey: btoa(String.fromCharCode(...new Uint8Array(raw))),
    async agree(value: string) {
      if (typeof value !== "string" || value.length !== 88) throw Error();
      const peer = await crypto.subtle.importKey(
        "raw",
        Uint8Array.from(atob(value), (c) => c.charCodeAt(0)),
        algorithm,
        false,
        [],
      );
      return crypto.subtle.deriveKey(
        { name: "ECDH", public: peer },
        keys.privateKey,
        { name: "AES-GCM", length: 256 },
        false,
        ["encrypt", "decrypt"],
      );
    },
  };
}

// Each direction has its own IV space. The ordered stream authenticates the
// implicit sequence number, so lost, replayed and reordered frames fail closed.
function nonce(host: boolean, sequence: number) {
  if (sequence > 0xffffffff) throw Error();
  const iv = new Uint8Array(12);
  iv[0] = host ? 1 : 0;
  new DataView(iv.buffer).setUint32(8, sequence);
  return iv;
}

export class Relay {
  readonly channel = this;
  readyState: RTCDataChannelState = "connecting";
  binaryType = "arraybuffer";
  onmessage: ((e: { data: string | ArrayBuffer }) => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onopen: (() => void) | null = null;
  private socket: WebSocket;
  private written = 0;
  private read = 0;
  private pending = 0;
  private receiving = 0;
  private output = Promise.resolve();
  private input = Promise.resolve();
  private deadline: ReturnType<typeof setTimeout>;
  private heartbeat?: ReturnType<typeof setInterval>;
  private lastSeen = Date.now();
  get bufferedAmount() {
    return this.pending + this.socket.bufferedAmount;
  }
  constructor(
    ticket: Admission,
    private key: CryptoKey,
    private host: boolean,
  ) {
    if (!ticket?.url.startsWith("wss://")) throw Error();
    const ws = (this.socket = new WebSocket(ticket.url, [
      "pd1",
      ticket.ticket,
    ]));
    ws.binaryType = "arraybuffer";
    this.deadline = setTimeout(() => this.close(), 18000);
    ws.onclose = ws.onerror = () => this.close();
    ws.onmessage = ({ data }) => {
      if (this.readyState === "connecting" && data === "ready") {
        this.readyState = "open";
        clearTimeout(this.deadline);
        this.lastSeen = Date.now();
        this.heartbeat = setInterval(() => {
          if (Date.now() - this.lastSeen > 95000) this.close();
          else this.send("");
        }, 30000);
        this.onopen?.();
        return;
      }
      if (
        this.readyState !== "open" ||
        !(data instanceof ArrayBuffer) ||
        data.byteLength < 17 ||
        data.byteLength > 16401 ||
        ++this.receiving > 5000
      )
        return this.close();
      this.input = this.input
        .then(async () => {
          if (this.readyState !== "open") return;
          const bytes = await crypto.subtle.decrypt(
            { name: "AES-GCM", iv: nonce(!host, this.read++) },
            key,
            data,
          );
          if (this.readyState !== "open") return;
          const type = new Uint8Array(bytes)[0];
          this.lastSeen = Date.now();
          if (type === 0 && bytes.byteLength === 1) return;
          if (type !== 1 && type !== 2) throw Error();
          this.onmessage?.({
            data:
              type === 1
                ? decoder.decode(new Uint8Array(bytes, 1))
                : bytes.slice(1),
          });
        })
        .catch(() => this.close())
        .finally(() => {
          this.receiving--;
        });
    };
  }
  send(value: string | ArrayBuffer) {
    if (this.readyState !== "open") return;
    const data =
      typeof value === "string" ? encoder.encode(value) : new Uint8Array(value);
    if (data.byteLength > 16384 || this.bufferedAmount > 1024 * 1024)
      return this.close();
    const frame = new Uint8Array(1 + data.byteLength);
    frame[0] = value === "" ? 0 : typeof value === "string" ? 1 : 2;
    frame.set(data, 1);
    this.pending += frame.byteLength;
    this.output = this.output
      .then(async () => {
        if (this.readyState !== "open") return;
        const encrypted = await crypto.subtle.encrypt(
          { name: "AES-GCM", iv: nonce(this.host, this.written++) },
          this.key,
          frame,
        );
        if (this.readyState === "open") this.socket.send(encrypted);
      })
      .catch(() => this.close())
      .finally(() => {
        this.pending -= frame.byteLength;
      });
  }
  close() {
    if (this.readyState === "closed") return;
    this.readyState = "closed";
    clearTimeout(this.deadline);
    clearInterval(this.heartbeat);
    this.socket.onmessage = this.socket.onclose = this.socket.onerror = null;
    this.socket.close();
    this.onclose?.();
  }
}
