import test from "node:test";
import assert from "node:assert/strict";
import { exchange, Relay } from "../lib/relay.ts";

test("relay exchanges ordered encrypted frames and rejects a replay", async (t) => {
  const sent = [];
  const sockets = [];
  const previous = globalThis.WebSocket;
  globalThis.WebSocket = class {
    bufferedAmount = 0;
    constructor() {
      sockets.push(this);
    }
    send(data) {
      sent.push(data);
      sockets.find((s) => s !== this).onmessage({ data });
    }
    close() {}
  };
  const a = await exchange(),
    b = await exchange();
  const ticket = { url: "wss://example.org", ticket: "pd1.example" };
  const host = new Relay(ticket, await a.agree(b.publicKey), true);
  const guest = new Relay(ticket, await b.agree(a.publicKey), false);
  t.after(() => {
    host.close();
    guest.close();
    globalThis.WebSocket = previous;
  });
  sockets.forEach((s) => s.onmessage({ data: "ready" }));
  const data = new Uint8Array(16384).fill(12);
  const msg = "This message belongs to the two browsers.";
  const received = [];
  const done = new Promise((resolve) => {
    guest.onmessage = (e) => {
      received.push(e.data);
      if (received.length === 2) resolve();
    };
  });
  host.send(msg);
  host.send(data.buffer);
  await done;
  assert.deepEqual(received, [msg, data.buffer]);
  assert.equal(Buffer.from(sent[0]).includes(msg), false);
  assert.equal(sent[1].byteLength, 16401);
  const closed = new Promise((resolve) => {
    guest.onclose = resolve;
  });
  sockets[1].onmessage({ data: sent[0] });
  await closed;
  assert.equal(guest.readyState, "closed");
  assert.equal(received.length, 2);
});
