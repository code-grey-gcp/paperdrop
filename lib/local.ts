// Same-origin tabs on one device can communicate without ICE. All other
// devices use the normal encrypted WebRTC offer/answer path.
export class LocalPeer {
  connectionState: RTCPeerConnectionState = "connected";
  onconnectionstatechange: (() => void) | null = null;
  channel: LocalChannel;
  constructor(key: string) {
    this.channel = new LocalChannel(key);
  }
  close() {
    this.connectionState = "closed";
    this.channel.close();
  }
}
export class LocalChannel {
  bufferedAmount = 0;
  readyState: RTCDataChannelState = "open";
  binaryType = "arraybuffer";
  onmessage: ((e: { data: any }) => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onopen: (() => void) | null = null;
  private bc: BroadcastChannel;
  private timer: ReturnType<typeof setInterval>;
  private last = Date.now();
  constructor(key: string) {
    this.bc = new BroadcastChannel(key);
    this.bc.onmessage = (e) => {
      this.last = Date.now();
      if (e.data === null) {
        this.close();
        return;
      }
      if (e.data === true) return;
      if (typeof e.data === "number") {
        this.bufferedAmount = Math.max(0, this.bufferedAmount - e.data);
        return;
      }
      if (e.data instanceof ArrayBuffer) this.bc.postMessage(e.data.byteLength);
      this.onmessage?.(e);
    };
    this.timer = setInterval(() => {
      if (Date.now() - this.last > 65000) {
        this.close();
        return;
      }
      this.bc.postMessage(true);
    }, 12000);
  }
  send(value: string | ArrayBuffer) {
    if (typeof value !== "string") this.bufferedAmount += value.byteLength;
    this.bc.postMessage(value);
  }
  close() {
    if (this.readyState === "closed") return;
    this.readyState = "closed";
    clearInterval(this.timer);
    this.bc.postMessage(null);
    this.bc.close();
    this.onclose?.();
  }
}
