import { inspect } from "../lib/inspect.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
const valid = await readFile("public/river.webp");
const wrap = (data, type = "image/webp") => new Blob([data], { type });
test("accept a full still raster and reject forged or truncated files", async () => {
  const a = await inspect(wrap(valid), true);
  assert.equal(a.mime, "image/webp");
  assert(a.width > 0 && a.height > 0);
  await assert.rejects(inspect(wrap(valid, "image/jpeg")));
  for (const v of [
    valid.slice(0, -10),
    Buffer.alloc(0),
    Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'/>"),
    Buffer.alloc(1024),
  ])
    await assert.rejects(inspect(wrap(v)));
});
test("refuse animated and oversized containers before decoding", async () => {
  const header = Buffer.alloc(30);
  header.write("RIFF");
  header.writeUInt32LE(22, 4);
  header.write("WEBPVP8 ", 8);
  header.writeUInt32LE(10, 16);
  header.set([157, 1, 42], 23);
  header.writeUInt16LE(16000, 26);
  header.writeUInt16LE(16000, 28);
  await assert.rejects(inspect(wrap(header)), /Dimensions/);
  header.writeUInt16LE(3800, 26);
  header.writeUInt16LE(2100, 28);
  await assert.rejects(inspect(wrap(header), true), /Dimensions/);
  header.write("ANIM", 12);
  await assert.rejects(inspect(wrap(header)));
  await assert.rejects(inspect({ size: 33 * 1024 * 1024 }), /too large/);
});
