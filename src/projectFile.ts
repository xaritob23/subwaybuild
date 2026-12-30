/**
 * The `.metromap` project file.
 *
 * A project carries photos of the rolling stock and uploaded music, and those are megabytes wide.
 * Written as plain JSON they would be base64 (a third larger than the bytes they hold) and would
 * have to be parsed as one huge string. So the file is a tiny container instead:
 *
 *     0       8 bytes   "METROMAP"
 *     8       4 bytes   format version (uint32, little endian)
 *     12      4 bytes   header length in bytes (uint32, little endian)
 *     16      n bytes   header: UTF-8 JSON — the project itself plus a table of assets
 *     16 + n  …         the assets, raw, one after another
 *
 * Inside the header every `data:` URL is replaced by `{ "$asset": "<id>" }`, so the JSON stays
 * small and the bytes stay bytes. Opening a file puts the data URLs back, which is what the image
 * and audio code in the app already understands.
 *
 * The old `.json` projects are still readable: anything that does not start with the magic bytes is
 * parsed as plain JSON.
 */

export const METROMAP_MAGIC = 'METROMAP';
export const METROMAP_VERSION = 1;
const MAGIC_BYTES = 8;
const PREFIX_BYTES = 16;

export interface ProjectAsset {
  id: string;
  mime: string;
  data: Uint8Array;
}

interface AssetRef {
  $asset: string;
  mime?: string;
}

const isAssetRef = (v: unknown): v is AssetRef =>
  Boolean(v && typeof v === 'object' && typeof (v as AssetRef).$asset === 'string');

const DATA_URL = /^data:([^;,]+);base64,([A-Za-z0-9+/=\s]*)$/;

/** Incremental id that is stable inside one file: `a1`, `a2`, … */
const nextAssetId = (() => {
  let n = 0;
  return () => `a${++n}`;
})();

const base64ToBytes = (b64: string): Uint8Array => {
  const clean = b64.replace(/\s+/g, '');
  // `atob` exists in browsers; the tests run in Node, which has `Buffer`.
  if (typeof atob === 'function') {
    const bin = atob(clean);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }
  const buf = (globalThis as { Buffer?: { from: (s: string, enc: string) => Uint8Array } }).Buffer;
  if (!buf) throw new Error('Cannot decode a data URL in this environment');
  return new Uint8Array(buf.from(clean, 'base64'));
};

const bytesToBase64 = (bytes: Uint8Array): string => {
  if (typeof btoa === 'function') {
    let bin = '';
    const chunk = 0x8000;
    for (let i = 0; i < bytes.length; i += chunk) {
      bin += String.fromCharCode(...bytes.subarray(i, i + chunk));
    }
    return btoa(bin);
  }
  const buf = (globalThis as { Buffer?: { from: (b: Uint8Array) => { toString: (enc: string) => string } } }).Buffer;
  if (!buf) throw new Error('Cannot encode a data URL in this environment');
  return buf.from(bytes).toString('base64');
};

/** Turn every embedded `data:` URL of a project into an asset and leave a reference behind. */
export function extractAssets(project: unknown, assets: ProjectAsset[] = []): { project: unknown; assets: ProjectAsset[] } {
  const walk = (value: unknown): unknown => {
    if (typeof value === 'string') {
      const m = DATA_URL.exec(value);
      if (!m) return value;
      const id = nextAssetId();
      assets.push({ id, mime: m[1], data: base64ToBytes(m[2]) });
      return { $asset: id } satisfies AssetRef;
    }
    if (Array.isArray(value)) return value.map(walk);
    if (value && typeof value === 'object') {
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(value as Record<string, unknown>)) out[k] = walk(v);
      return out;
    }
    return value;
  };
  return { project: walk(project), assets };
}

/** Put the bytes of every asset back where the reference sits, as a `data:` URL. */
export function restoreAssets(project: unknown, assets: readonly ProjectAsset[]): unknown {
  const byId = new Map(assets.map((a) => [a.id, a]));
  const walk = (value: unknown): unknown => {
    if (isAssetRef(value)) {
      const asset = byId.get(value.$asset);
      if (!asset) return '';
      const mime = value.mime || asset.mime || 'application/octet-stream';
      return `data:${mime};base64,${bytesToBase64(asset.data)}`;
    }
    if (Array.isArray(value)) return value.map(walk);
    if (value && typeof value === 'object') {
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(value as Record<string, unknown>)) out[k] = walk(v);
      return out;
    }
    return value;
  };
  return walk(project);
}

/** Pack a project into the binary `.metromap` layout. */
export function packMetromap(project: unknown): Uint8Array {
  const { project: lean, assets } = extractAssets(project);
  const table = assets.map((a) => ({ id: a.id, mime: a.mime, length: a.data.length }));
  const header = JSON.stringify({ version: METROMAP_VERSION, project: lean, assets: table });
  const headerBytes = new TextEncoder().encode(header);
  const bodyLength = assets.reduce((sum, a) => sum + a.data.length, 0);
  const out = new Uint8Array(PREFIX_BYTES + headerBytes.length + bodyLength);
  for (let i = 0; i < MAGIC_BYTES; i++) out[i] = METROMAP_MAGIC.charCodeAt(i);
  const view = new DataView(out.buffer);
  view.setUint32(8, METROMAP_VERSION, true);
  view.setUint32(12, headerBytes.length, true);
  out.set(headerBytes, PREFIX_BYTES);
  let at = PREFIX_BYTES + headerBytes.length;
  for (const asset of assets) {
    out.set(asset.data, at);
    at += asset.data.length;
  }
  return out;
}

/** True when the bytes start with the `.metromap` magic. */
export function isMetromap(bytes: Uint8Array): boolean {
  if (bytes.length < PREFIX_BYTES) return false;
  for (let i = 0; i < MAGIC_BYTES; i++) if (bytes[i] !== METROMAP_MAGIC.charCodeAt(i)) return false;
  return true;
}

/**
 * Read a project file — a `.metromap` container or the older plain `.json`.
 * Asset references are resolved back into the data URLs the rest of the app expects.
 */
export function parseProjectFile(bytes: Uint8Array): unknown {
  if (!isMetromap(bytes)) {
    // Plain JSON (an older project, or a hand-written one).
    return JSON.parse(new TextDecoder().decode(bytes));
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const headerLength = view.getUint32(12, true);
  const headerStart = PREFIX_BYTES;
  const headerEnd = headerStart + headerLength;
  if (headerEnd > bytes.length) throw new Error('Damaged .metromap file');
  const header = JSON.parse(new TextDecoder().decode(bytes.subarray(headerStart, headerEnd))) as {
    project?: unknown;
    assets?: { id: string; mime?: string; length?: number }[];
  };
  const project = header.project;
  const table = Array.isArray(header.assets) ? header.assets : [];
  const assets: ProjectAsset[] = [];
  let at = headerEnd;
  for (const entry of table) {
    if (!entry || typeof entry.id !== 'string') continue;
    // Asset lengths live in the JSON table so a damaged tail cannot shift the offsets silently.
    const length = Number((entry as { length?: number }).length ?? 0);
    if (length > 0 && at + length <= bytes.length) {
      assets.push({ id: entry.id, mime: entry.mime ?? 'application/octet-stream', data: bytes.subarray(at, at + length) });
      at += length;
    }
  }
  return restoreAssets(project, assets);
}

/** The file name a project is offered under. */
export const metromapFileName = (date: Date = new Date()): string => {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `metro-${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}.metromap`;
};
