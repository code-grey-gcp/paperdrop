// One isolated, hibernating socket pair per failed direct connection.
// No photo storage, general-purpose proxying, or outgoing network requests.
const deny = (status = 403) => new Response(null, { status });
const decode = (s) =>
  Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (c) =>
    c.charCodeAt(0),
  );
const MAX_PACKET = 16384 + 17; // frame type + AES-GCM tag
const MAX_BYTES = 144 * 1024 * 1024; // per direction, including framing
export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    if (url.pathname === "/healthz" && req.method === "GET")
      return new Response("ok");
    if (
      url.pathname !== "/" ||
      req.method !== "GET" ||
      req.headers.get("Upgrade")?.toLowerCase() !== "websocket"
    )
      return deny(404);
    if (!env.ORIGIN || req.headers.get("Origin") !== env.ORIGIN) return deny();
    const header = req.headers.get("Sec-WebSocket-Protocol") || "";
    const match =
      /^pd1,\s*(pd1\.([a-f0-9]{32})\.([hg])\.(\d{10})\.(\d{10}))\.([A-Za-z0-9_-]{86})$/.exec(
        header,
      );
    if (!match) return deny();
    const [, ticket, id, role, openBy, expires, sig] = match;
    const now = Math.floor(Date.now() / 1000);
    if (
      +openBy < now ||
      +openBy > now + 60 ||
      +expires <= now ||
      +expires > now + 28900
    )
      return deny();
    try {
      const key = await crypto.subtle.importKey(
        "raw",
        decode(env.PUBLIC_KEY),
        "Ed25519",
        false,
        ["verify"],
      );
      if (
        !(await crypto.subtle.verify(
          "Ed25519",
          key,
          decode(sig),
          new TextEncoder().encode(ticket),
        ))
      )
        return deny();
    } catch {
      return deny();
    }
    const stub = env.PAIRS.get(env.PAIRS.idFromName(id));
    return stub.fetch("https://pair/" + role + "/" + expires, {
      headers: { Upgrade: "websocket", "Sec-WebSocket-Protocol": "pd1" },
    });
  },
};
export class Pair {
  constructor(ctx) {
    this.ctx = ctx;
  }
  async fetch(req) {
    const [, role, expires] = new URL(req.url).pathname.split("/");
    const current = this.ctx.getWebSockets();
    if (
      current.length >= 2 ||
      this.ctx.getWebSockets(role).length ||
      current.some((ws) => ws.deserializeAttachment().paired)
    )
      return deny(409);
    const [client, socket] = Object.values(new WebSocketPair());
    this.ctx.acceptWebSocket(socket, [role]);
    const now = Date.now();
    const info = {
      until: Math.min(+expires * 1000, now + 30000),
      paired: false,
      bytes: 0,
      count: 0,
    };
    socket.serializeAttachment(info);
    if (current.length) {
      for (const ws of [current[0], socket]) {
        ws.serializeAttachment({
          ...info,
          paired: true,
          until: +expires * 1000,
        });
        ws.send("ready");
      }
    }
    await this.ctx.storage.setAlarm(
      current.length ? +expires * 1000 : info.until,
    );
    return new Response(null, {
      status: 101,
      webSocket: client,
      headers: { "Sec-WebSocket-Protocol": "pd1" },
    });
  }
  webSocketMessage(ws, data) {
    const info = ws.deserializeAttachment();
    const other = this.ctx.getWebSockets().find((s) => s !== ws);
    if (
      !other ||
      !info.paired ||
      info.until <= Date.now() ||
      !(data instanceof ArrayBuffer) ||
      data.byteLength < 17 ||
      data.byteLength > MAX_PACKET ||
      ++info.count > 24000 ||
      (info.bytes += data.byteLength) > MAX_BYTES
    )
      return this.close(4001);
    ws.serializeAttachment(info);
    try {
      other.send(data);
    } catch {
      this.close(4002);
    }
  }
  close(code = 1000) {
    for (const ws of this.ctx.getWebSockets()) {
      try {
        ws.close(code, "Pair closed");
      } catch {}
    }
  }
  webSocketClose() {
    this.close();
  }
  webSocketError() {
    this.close(4002);
  }
  alarm() {
    this.close(4003);
  }
}
