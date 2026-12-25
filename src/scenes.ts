/**
 * Scenes kept in the browser: one autosave slot plus a handful of named saves.
 *
 * The desktop build uses this for its File menu ("new scene", "open a saved scene"), so the
 * user can put the app down and pick the map up again without touching the file system. The
 * web build simply has no menu, but the autosave keeps the site from losing work either.
 *
 * Everything is stored as the very same JSON that the project file uses, so a scene can be
 * exported to a file and a file can be dropped back into the list at any time.
 */

export interface SceneSummary {
  id: string;
  name: string;
  /** ms since epoch */
  savedAt: number;
  /** Size of the stored JSON, bytes */
  bytes: number;
}

export interface SavedScene extends SceneSummary {
  data: string;
}

const STORE_KEY = 'metro.scenes.v1';
export const AUTOSAVE_ID = 'auto';
/** Named saves kept at once; the oldest ones are dropped. */
export const MAX_SCENES = 12;
/** A single scene is not allowed to eat the whole localStorage quota. */
const MAX_SCENE_BYTES = 8 * 1024 * 1024;

type SceneMap = Record<string, SavedScene>;

function readAll(): SceneMap {
  try {
    const raw = localStorage.getItem(STORE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object') return {};
    const out: SceneMap = {};
    for (const [id, value] of Object.entries(parsed as Record<string, unknown>)) {
      const s = value as Partial<SavedScene> | null;
      if (!s || typeof s.data !== 'string' || !s.data) continue;
      out[id] = {
        id,
        name: typeof s.name === 'string' && s.name ? s.name : 'Scene',
        savedAt: typeof s.savedAt === 'number' ? s.savedAt : 0,
        bytes: typeof s.bytes === 'number' ? s.bytes : s.data.length,
        data: s.data,
      };
    }
    return out;
  } catch {
    return {};
  }
}

function writeAll(all: SceneMap): boolean {
  try {
    localStorage.setItem(STORE_KEY, JSON.stringify(all));
    return true;
  } catch {
    return false;
  }
}

const summarize = (s: SavedScene): SceneSummary => ({ id: s.id, name: s.name, savedAt: s.savedAt, bytes: s.bytes });

/** Write a scene under `id`. Returns the summary, or null when the browser refuses (quota). */
export function putScene(id: string, data: string, name: string): SceneSummary | null {
  if (data.length > MAX_SCENE_BYTES) return null;
  const all = readAll();
  all[id] = { id, name, savedAt: Date.now(), bytes: data.length, data };
  if (id !== AUTOSAVE_ID) {
    // Keep the newest named scenes only.
    const named = Object.values(all).filter((s) => s.id !== AUTOSAVE_ID).sort((a, b) => b.savedAt - a.savedAt);
    named.slice(MAX_SCENES).forEach((s) => { delete all[s.id]; });
  }
  if (!writeAll(all)) {
    // Quota: give up the oldest named scenes and try once more, then the autosave.
    const named = Object.values(all).filter((s) => s.id !== AUTOSAVE_ID).sort((a, b) => a.savedAt - b.savedAt);
    for (const s of named) {
      delete all[s.id];
      if (writeAll(all)) return all[id] ? summarize(all[id]) : null;
    }
    delete all[AUTOSAVE_ID];
    if (!writeAll(all)) return null;
  }
  return all[id] ? summarize(all[id]) : null;
}

export const autosaveScene = (data: string) => putScene(AUTOSAVE_ID, data, 'Autosave');

/** Named scenes, newest first (the autosave is not part of the list). */
export function listScenes(): SceneSummary[] {
  return Object.values(readAll())
    .filter((s) => s.id !== AUTOSAVE_ID)
    .sort((a, b) => b.savedAt - a.savedAt)
    .map(summarize);
}

export function readScene(id: string): string | null {
  return readAll()[id]?.data ?? null;
}

export function autosavedScene(): SceneSummary | null {
  const s = readAll()[AUTOSAVE_ID];
  return s ? summarize(s) : null;
}

export function deleteScene(id: string): void {
  const all = readAll();
  delete all[id];
  writeAll(all);
}

export function clearScenes(): void {
  try { localStorage.removeItem(STORE_KEY); } catch { /* ignore */ }
}
