/**
 * Settings of the application itself — not of the map and not of the animation.
 *
 * They describe how the editor looks and remembers things: the UI theme, whether the work is
 * kept in this browser, whether the tutorial opens on start. None of them can change how the
 * animation looks (that lives in the project's design, so a dark UI never darkens the film).
 */

import { resolveBasemapId, type BasemapId } from './mapTiles';

export type AppTheme = 'light' | 'dark' | 'system';

export interface AppSettings {
  theme: AppTheme;
  /** Interface language (the animation itself is never translated). */
  lang: 'ru' | 'en';
  /** Open the tutorial on first start. */
  showTutorial: boolean;
  /** Keep the current scene in this browser while working. */
  autosave: boolean;
  /** Reopen the last scene when the app starts. */
  restoreLast: boolean;
  /**
   * Base map of the editor. The animation has its own basemap in the project design, so the
   * drawing surface can stay on a detailed OSM map while the film keeps the pale one.
   */
  editorBasemap: BasemapId;
}

const KEY = 'metro.appSettings.v1';

export const DEFAULT_APP_SETTINGS: AppSettings = {
  theme: 'light',
  lang: 'ru',
  showTutorial: true,
  autosave: false,
  restoreLast: false,
  editorBasemap: 'osm',
};

export const prefersDark = (): boolean => {
  try { return window.matchMedia('(prefers-color-scheme: dark)').matches; } catch { return false; }
};

export function loadAppSettings(defaults: Partial<AppSettings> = {}): AppSettings {
  const base = { ...DEFAULT_APP_SETTINGS, ...defaults };
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return base;
    const r = JSON.parse(raw) as Record<string, unknown>;
    const theme = r.theme === 'dark' || r.theme === 'light' || r.theme === 'system' ? r.theme : base.theme;
    const lang = r.lang === 'en' || r.lang === 'ru' ? r.lang : base.lang;
    return {
      theme,
      lang,
      showTutorial: typeof r.showTutorial === 'boolean' ? r.showTutorial : base.showTutorial,
      autosave: typeof r.autosave === 'boolean' ? r.autosave : base.autosave,
      restoreLast: typeof r.restoreLast === 'boolean' ? r.restoreLast : base.restoreLast,
      editorBasemap: resolveBasemapId(r.editorBasemap) ?? base.editorBasemap,
    };
  } catch {
    return base;
  }
}

export function saveAppSettings(settings: AppSettings): void {
  try { localStorage.setItem(KEY, JSON.stringify(settings)); } catch { /* quota — settings are not critical */ }
}

export const themeIsDark = (theme: AppTheme): boolean => (theme === 'dark' ? true : theme === 'light' ? false : prefersDark());
