/**
 * Photos of the rolling stock.
 *
 * A card shows one picture, so the picture is what a project gets heavy with. Files picked in the
 * editor are scaled down to a sensible printing size and re-encoded, which keeps a whole depot in
 * a few megabytes instead of tens. The data URL is what the project stores — the `.metromap`
 * container then writes the same bytes uncompressed, so nothing is paid twice.
 */

/** Longest side of a stored photo, in pixels — plenty for a card a quarter of the frame wide. */
export const PHOTO_MAX_SIDE = 1280;
/** JPEG quality for a re-encoded photo. */
const QUALITY = 0.86;

const loadImage = (src: string): Promise<HTMLImageElement | null> =>
  new Promise((resolve) => {
    const ImageCtor = (globalThis as { Image?: typeof Image }).Image;
    if (!ImageCtor) { resolve(null); return; }
    const image = new ImageCtor();
    image.onload = () => resolve(image);
    image.onerror = () => resolve(null);
    image.src = src;
  });

/** Read a picture the user picked: scaled down, re-encoded, ready to be stored in the project. */
export async function readPhotoFile(file: File, maxSide = PHOTO_MAX_SIDE): Promise<string | null> {
  const dataUrl = await new Promise<string | null>((resolve) => {
    const reader = new FileReader();
    reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : null);
    reader.onerror = () => resolve(null);
    reader.readAsDataURL(file);
  });
  if (!dataUrl) return null;
  const image = await loadImage(dataUrl);
  if (!image || !image.width || !image.height) return dataUrl;
  const scale = Math.min(1, maxSide / Math.max(image.width, image.height));
  if (scale >= 1 && dataUrl.length < 400_000) return dataUrl;
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(image.width * scale));
  canvas.height = Math.max(1, Math.round(image.height * scale));
  const ctx = canvas.getContext('2d');
  if (!ctx) return dataUrl;
  ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
  // A photo is re-encoded as JPEG; a flat drawing keeps its PNG (and its transparency).
  const keepPng = /^data:image\/(png|gif|svg)/i.test(dataUrl) && dataUrl.length < 250_000;
  try {
    return keepPng ? canvas.toDataURL('image/png') : canvas.toDataURL('image/jpeg', QUALITY);
  } catch {
    return dataUrl;
  }
}

/** Rough size of a data URL in bytes — shown next to the photo in the editor. */
export function photoBytes(dataUrl: string): number {
  const comma = dataUrl.indexOf(',');
  if (comma < 0) return 0;
  return Math.round(((dataUrl.length - comma - 1) * 3) / 4);
}
