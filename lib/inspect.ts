// Read image structure before handing untrusted bytes to a decoder. Do not
// trust the extension, MIME type or a peer's claimed canvas dimensions.
const broken = "Choose a valid, still JPEG, PNG or WebP image.";
const reject = (): never => {
  throw Error(broken);
};
export async function inspect(file: Blob, peer = false) {
  if (file.size > (peer ? 8 : 32) * 1024 * 1024)
    throw Error("Photo is too large.");
  if (file.size < 24) reject();
  const b = new Uint8Array(await file.arrayBuffer());
  const v = new DataView(b.buffer);
  const tag = (i: number) => String.fromCharCode(...b.subarray(i, i + 4));
  let width = 0,
    height = 0,
    mime = "";
  if (b[0] === 255 && b[1] === 216 && b[2] === 255) {
    mime = "image/jpeg";
    let p = 2;
    for (let n = 0; n < 512 && p + 4 < b.length; n++) {
      if (b[p++] !== 255) reject();
      while (b[p] === 255) p++;
      const marker = b[p++];
      if (p + 2 > b.length) reject();
      const len = v.getUint16(p);
      if (len < 2 || p + len > b.length) reject();
      if ([192, 193, 194].includes(marker)) {
        if (len < 8 || width) reject();
        height = v.getUint16(p + 3);
        width = v.getUint16(p + 5);
      }
      if (marker === 218) break;
      p += len;
    }
    if (b.at(-2) !== 255 || b.at(-1) !== 217) reject();
  } else if (v.getUint32(0) === 0x89504e47 && v.getUint32(4) === 0x0d0a1a0a) {
    mime = "image/png";
    if (v.getUint32(8) !== 13 || tag(12) !== "IHDR") reject();
    width = v.getUint32(16);
    height = v.getUint32(20);
    let p = 8,
      end = false,
      hasData = false;
    for (let n = 0; n < 8192 && p + 12 <= b.length; n++) {
      const len = v.getUint32(p),
        kind = tag(p + 4);
      if (
        kind === "acTL" ||
        kind === "fcTL" ||
        kind === "fdAT" ||
        (kind === "IHDR" && p !== 8)
      )
        reject();
      p += 12 + len;
      if (kind === "IDAT") hasData = true;
      if (kind === "IEND") {
        end = p === b.length;
        break;
      }
    }
    if (!end || !hasData) reject();
  } else if (
    tag(0) === "RIFF" &&
    tag(8) === "WEBP" &&
    v.getUint32(4, true) + 8 === b.length
  ) {
    mime = "image/webp";
    let p = 12,
      canvasW = 0,
      canvasH = 0;
    for (let n = 0; n < 512 && p + 8 <= b.length; n++) {
      const kind = tag(p),
        len = v.getUint32(p + 4, true),
        k = p + 8;
      if (k + len > b.length || kind === "ANIM" || kind === "ANMF") reject();
      if (kind === "VP8X") {
        if (len !== 10 || b[k] & 2 || p !== 12) reject();
        canvasW = 1 + b[k + 4] + 256 * b[k + 5] + 65536 * b[k + 6];
        canvasH = 1 + b[k + 7] + 256 * b[k + 8] + 65536 * b[k + 9];
      } else if (kind === "VP8 ") {
        if (
          width ||
          len < 10 ||
          b[k + 3] !== 157 ||
          b[k + 4] !== 1 ||
          b[k + 5] !== 42
        )
          reject();
        width = v.getUint16(k + 6, true) & 16383;
        height = v.getUint16(k + 8, true) & 16383;
      } else if (kind === "VP8L") {
        if (width || len < 5 || b[k] !== 47) reject();
        const packed = v.getUint32(k + 1, true);
        width = (packed & 16383) + 1;
        height = ((packed >> 14) & 16383) + 1;
      }
      p = k + len + (len & 1);
    }
    if (
      p !== b.length ||
      (canvasW && (width !== canvasW || height !== canvasH))
    )
      reject();
  } else reject();
  if (
    !width ||
    !height ||
    (file.type &&
      file.type.toLowerCase().replace("image/jpg", "image/jpeg") !== mime)
  )
    reject();
  if (
    width * height > 50_000_000 ||
    Math.max(width, height) > (peer ? 3072 : 16384)
  )
    throw Error("Dimensions too large. Choose a photo under 50 megapixels.");
  return { mime, width, height };
}
