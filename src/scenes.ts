/**
 * Scenes kept in the browser: one autosave slot plus a handful of named saves.
 *
 * The desktop build uses this for its File menu ("new scene", "open a saved scene"), so the user
 * can put the app down and pick the map up again without touching the file system. The web build
 * simply has no menu, but the autosave keeps the site from losing work either.
 *
 * A scene is a whole `.metromap` file — photos of the rolling stock and uploaded music included —
 * so the data lives in IndexedDB, where a project of tens of megabytes is fine. Only the small
 * metadata (id, name, date, size) is kept in `localStorage`, so the list of scenes can be drawn
 * without waiting for the database. Where IndexedDB is not available the bytes fall back to
 * `localStorage`, which is fine for a map without photos but has a quota.
 */

export interface SceneSummary {
  id: string;
  name: string;
  /** ms since epoch */
  savedAt: number;
  /** Size of the stored file, bytes */
  bytes: number;
}

const META_KEY = 'metro.scenes.v2.meta';
const FALLBACK_KEY = 'metro.scenes.v2.data';
/** Projects made before the `.metromap` container: JSON in one localStorage key. */
const LEGACY_KEY = 'metro.scenes.v1';

export const AUTOSAVE_ID = 'auto';
/** Named saves kept at once; the oldest ones are dropped. */
export const MAX_SCENES = 12;
/** A fallback (localStorage) save must not eat the whole quota. */
const MAX_FALLBACK_BYTES = 4 * 1024 * 1024;

const DB_NAME = 'metro.scenes';
const DB_VERSION = 1;
const STORE = 'files';

type MetaMap = Record<string, SceneSummary>;

// ---------------------------------------------------------------- metadata

function readMeta(): MetaMap {
  try {
    const raw = localStorage.getItem(META_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object') return {};
    const out: MetaMap = {};
    for (const [id, value] of Object.entries(parsed as Record<string, unknown>)) {
      const s = value as Partial<SceneSummary> | null;
      if (!s || typeof s !== 'object') continue;
      out[id] = {
        id,
        name: typeof s.name === 'string' && s.name ? s.name : 'Scene',
        savedAt: typeof s.savedAt === 'number' ? s.savedAt : 0,
        bytes: typeof s.bytes === 'number' ? s.bytes : 0,
      };
    }
    return out;
  } catch {
    return {};
  }
}

function writeMeta(meta: MetaMap): void {
  try {
    localStorage.setItem(META_KEY, JSON.stringify(meta));
  } catch { /* the list is a nicety: losing it does not lose a scene */ }
}

// ---------------------------------------------------------------- IndexedDB

let dbPromise: Promise<IDBDatabase | null> | null = null;

function openDb(): Promise<IDBDatabase | null> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve) => {
    const factory = (globalThis as { indexedDB?: IDBFactory }).indexedDB;
    if (!factory) { resolve(null); return; }
    let request: IDBOpenDBRequest;
    try {
      request = factory.open(DB_NAME, DB_VERSION);
    } catch {
      resolve(null);
      return;
    }
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE);
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => resolve(null);
    request.onblocked = () => resolve(null);
  });
  return dbPromise;
}

function tx<T>(mode: IDBTransactionMode, run: (store: IDBObjectStore) => IDBRequest<T>): Promise<T | null> {
  return openDb().then((db) => {
    if (!db) return null;
    return new Promise<T | null>((resolve) => {
      let request: IDBRequest<T>;
      try {
        const transaction = db.transaction(STORE, mode);
        request = run(transaction.objectStore(STORE));
      } catch {
        resolve(null);
        return;
      }
      request.onsuccess = () => resolve(request.result ?? null);
      request.onerror = () => resolve(null);
    });
  });
}

// ---------------------------------------------------------------- fallback

type FallbackMap = Record<string, string>;

function readFallback(): FallbackMap {
  try {
    const raw = localStorage.getItem(FALLBACK_KEY);
    const parsed = raw ? (JSON.parse(raw) as unknown) : null;
    return parsed && typeof parsed === 'object' ? (parsed as FallbackMap) : {};
  } catch {
    return {};
  }
}

function writeFallback(map: FallbackMap): boolean {
  try {
    localStorage.setItem(FALLBACK_KEY, JSON.stringify(map));
    return true;
  } catch {
    return false;
  }
}

const toBase64 = (bytes: Uint8Array): string => {
  if (typeof btoa === 'function') {
    let bin = '';
    const chunk = 0x8000;
    for (let i = 0; i < bytes.length; i += chunk) bin += String.fromCharCode(...bytes.subarray(i, i + chunk));
    return btoa(bin);
  }
  const buf = (globalThis as { Buffer?: { from: (b: Uint8Array) => { toString: (enc: string) => string } } }).Buffer;
  return buf ? buf.from(bytes).toString('base64') : '';
};

const fromBase64 = (b64: string): Uint8Array => {
  if (typeof atob === 'function') {
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }
  const buf = (globalThis as { Buffer?: { from: (s: string, enc: string) => Uint8Array } }).Buffer;
  return buf ? new Uint8Array(buf.from(b64, 'base64')) : new Uint8Array();
};

// ---------------------------------------------------------------- public API

/** Named scenes, newest first (the autosave is not part of the list). */
export function listScenes(): SceneSummary[] {
  return Object.values(readMeta())
    .filter((s) => s.id !== AUTOSAVE_ID)
    .sort((a, b) => b.savedAt - a.savedAt);
}

export function autosavedScene(): SceneSummary | null {
  return readMeta()[AUTOSAVE_ID] ?? null;
}

/** Write a scene under `id`. Returns the summary, or null when the browser refuses (quota). */
export async function putScene(id: string, bytes: Uint8Array, name: string): Promise<SceneSummary | null> {
  const summary: SceneSummary = { id, name, savedAt: Date.now(), bytes: bytes.length };
  const stored = await tx('readwrite', (store) => store.put(bytes.slice(), id) as IDBRequest<unknown>);
  if (stored === null && bytes.length <= MAX_FALLBACK_BYTES) {
    const fallback = readFallback();
    fallback[id] = toBase64(bytes);
    if (!writeFallback(fallback)) return null;
  }
  const meta = readMeta();
  meta[id] = summary;
  if (id !== AUTOSAVE_ID) {
    const named = Object.values(meta).filter((s) => s.id !== AUTOSAVE_ID).sort((a, b) => b.savedAt - a.savedAt);
    for (const old of named.slice(MAX_SCENES)) {
      delete meta[old.id];
      void tx('readwrite', (store) => store.delete(old.id) as IDBRequest<unknown>);
    }
  }
  writeMeta(meta);
  return summary;
}

export const autosaveScene = (bytes: Uint8Array) => putScene(AUTOSAVE_ID, bytes, 'Autosave');

/** The project bytes of a scene — or of a project saved by an older version of the app. */
export async function readScene(id: string): Promise<Uint8Array | null> {
  const stored = await tx<Uint8Array>('readonly', (store) => store.get(id) as IDBRequest<Uint8Array>);
  if (stored && stored.length) {
    const bytes = stored instanceof Uint8Array ? stored : new Uint8Array(stored as ArrayBuffer);
    if (bytes.length) return bytes;
  }
  const fallback = readFallback()[id];
  if (fallback) {
    const bytes = fromBase64(fallback);
    if (bytes.length) return bytes;
  }
  return legacyScene(id);
}

/** Scenes written before the binary container: plain JSON in one `localStorage` key. */
function legacyScene(id: string): Uint8Array | null {
  try {
    const raw = localStorage.getItem(LEGACY_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Record<string, { data?: unknown }>;
    const data = parsed?.[id]?.data;
    if (typeof data !== 'string' || !data) return null;
    return new TextEncoder().encode(data);
  } catch {
    return null;
  }
}

export async function deleteScene(id: string): Promise<void> {
  await tx('readwrite', (store) => store.delete(id) as IDBRequest<unknown>);
  const fallback = readFallback();
  if (id in fallback) {
    delete fallback[id];
    writeFallback(fallback);
  }
  const meta = readMeta();
  delete meta[id];
  writeMeta(meta);
}

export async function clearScenes(): Promise<void> {
  await tx('readwrite', (store) => store.clear() as IDBRequest<unknown>);
  try {
    localStorage.removeItem(FALLBACK_KEY);
    localStorage.removeItem(META_KEY);
    localStorage.removeItem(LEGACY_KEY);
  } catch { /* ignore */ }
}

/** Test helper: forget the open database handle (so a fresh environment starts clean). */
export function resetSceneStoreForTests(): void {
  dbPromise = null;
}
