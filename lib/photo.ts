import { inspect } from "./inspect";
import { MAX_IMAGE, MB } from "./transport";
export type Photo = {
  id: string;
  blob: Blob;
  url: string;
  mine: boolean;
  from: string;
};
const unsupported = "Couldn’t open this image. Try a JPEG, PNG or WebP file.";
async function decode(file: Blob) {
  const url = URL.createObjectURL(file);
  const img = new Image();
  try {
    img.src = url;
    await img.decode();
    if (
      !img.naturalWidth ||
      !img.naturalHeight ||
      img.naturalWidth * img.naturalHeight > 65e6
    )
      throw new Error();
    return img;
  } catch {
    throw Error(unsupported);
  } finally {
    URL.revokeObjectURL(url);
  }
}
// Re-render to remove EXIF/GPS, filenames and other metadata. Preserve alpha.
export async function prepare(file: File) {
  if (file.size > 32 * MB) throw Error("Choose a photo under 32 MB.");
  const { mime } = await inspect(file);
  const img = await decode(file);
  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d");
  if (!ctx) throw Error("This browser couldn’t prepare the photo.");
  const alpha = mime !== "image/jpeg";
  try {
    for (const edge of [3072, 2304, 1536, 1200]) {
      const scale = Math.min(
        1,
        edge / Math.max(img.naturalWidth, img.naturalHeight),
      );
      canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
      canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
      ctx.imageSmoothingQuality = "high";
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      const blob = await new Promise<Blob | null>((resolve) =>
        canvas.toBlob(resolve, alpha ? "image/webp" : "image/jpeg", 0.92),
      );
      if (blob && blob.size <= MAX_IMAGE) return blob;
    }
    throw Error("Image too large. Try a smaller copy.");
  } finally {
    canvas.width = canvas.height = 0;
  }
}

export async function checkPhoto(blob: Blob) {
  await inspect(blob, true);
  const img = await decode(blob);
  if (Math.max(img.naturalHeight, img.naturalWidth) > 3072)
    throw Error(unsupported);
}
