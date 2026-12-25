/**
 * Bridge to the desktop shell (see `electron/preload.cjs`).
 *
 * The page stays a normal web page: when it runs inside Electron, the preload script exposes
 * exactly two things — "this is the desktop app" and "quit". In a browser the bridge is null
 * and the app behaves like the website.
 */

export interface DesktopBridge {
  isDesktop: boolean;
  quit: () => void;
  version: () => Promise<string>;
}

export const desktopBridge = (): DesktopBridge | null => {
  if (typeof window === 'undefined') return null;
  const bridge = (window as unknown as { metroDesktop?: DesktopBridge }).metroDesktop;
  return bridge && bridge.isDesktop ? bridge : null;
};
