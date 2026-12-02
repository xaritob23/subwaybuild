import type { LineNode, SharedStretchNode, StationStop, WaypointNode } from './types';

/**
 * Geometry of shared stretches ("this line runs along that line").
 *
 * Stretch resolution & scheduling live in geo.ts (`resolveSharedStretch`,
 * `stretchActiveAt`); this module only knows how to draw two lines side by side.
 */

export const isStationNode = (n: LineNode): n is StationStop => n.type === 'station';
export const isWaypointNode = (n: LineNode): n is WaypointNode => n.type === 'waypoint';
export const isSharedNode = (n: LineNode): n is SharedStretchNode => n.type === 'shared';

/** Normal (screen-space, x right / y down) of a polyline at every point. */
function normalsOf(pts: { x: number; y: number }[]): { tx: number; ty: number; cum: number }[] {
  const out: { tx: number; ty: number; cum: number }[] = [];
  let cum = 0;
  for (let i = 0; i < pts.length; i++) {
    const prev = pts[Math.max(0, i - 1)];
    const next = pts[Math.min(pts.length - 1, i + 1)];
    if (i > 0) cum += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y);
    let tx = next.x - prev.x;
    let ty = next.y - prev.y;
    const len = Math.hypot(tx, ty) || 1;
    out.push({ tx: tx / len, ty: ty / len, cum });
  }
  return out;
}

/**
 * Shift a polyline sideways by `distancePx` screen pixels. The shift fades in and
 * out over the first/last `taperPx` of the path, so parallel tracks merge back
 * into the shared alignment at the ends of the stretch instead of jumping.
 * Positive distance shifts to the right of the direction of travel.
 */
export function offsetPolylinePx(
  pts: { x: number; y: number }[],
  distancePx: number,
  taperPx: number,
): { x: number; y: number }[] {
  if (pts.length < 2 || distancePx === 0) return pts.map((p) => ({ ...p }));
  const ns = normalsOf(pts);
  const total = ns[ns.length - 1].cum || 1;
  const taper = Math.max(1, Math.min(taperPx, total / 2));
  return pts.map((p, i) => {
    const n = ns[i];
    const s = Math.min(1, n.cum / taper, (total - n.cum) / taper);
    const k = distancePx * (s <= 0 ? 0 : s >= 1 ? 1 : s * s * (3 - 2 * s));
    // left normal = (ty, -tx); we shift to the right => (-ty, tx) in y-down space
    return { x: p.x + n.ty * k, y: p.y - n.tx * k };
  });
}

/**
 * Per-vertex lateral offset (in multiples of track width) for a host line that is
 * shared by `others` guest lines. Host takes slot 0 (shifted left), guests are
 * spread to the right in the order they started sharing.
 * Returns 0 where the host is alone.
 */
export function parallelSlots(othersCount: number, trackWidthPx: number): number[] {
  const n = Math.max(1, othersCount + 1);
  const gap = trackWidthPx * 1.05;
  // slots centred on the original alignment: [-gap*(n-1)/2 .. +gap*(n-1)/2]
  return Array.from({ length: n }, (_, i) => (i - (n - 1) / 2) * gap);
}

/** Smoothly blend two offsets (used where a stretch begins/ends mid-segment). */
export function blendOffset(a: number, b: number, t: number): number {
  const c = Math.max(0, Math.min(1, t));
  const s = c * c * (3 - 2 * c);
  return a + (b - a) * s;
}

/** Lateral offsets for a station that is shared by several lines (for gradient rings). */
export function sharedStationColors(colors: string[]): string[] {
  return colors.length ? colors : ['#888888'];
}

export function dedupe<T>(arr: T[]): T[] {
  return arr.filter((v, i) => arr.indexOf(v) === i);
}

