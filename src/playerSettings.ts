import { DEFAULT_VEHICLE_STYLE, type VehicleStyle } from './types';

export const TRACK_GROWTH_SPEED_MIN = 0.1;
export const TRACK_GROWTH_SPEED_MAX = 3;
export const DEFAULT_TRACK_GROWTH_SPEED = 0.5;

/** Normalize the saved multiplier without changing its slower-is-smaller meaning. */
export function normalizeTrackGrowthSpeed(value: unknown): number {
  const speed = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(speed) || speed <= 0) return DEFAULT_TRACK_GROWTH_SPEED;
  return Math.round(Math.min(TRACK_GROWTH_SPEED_MAX, Math.max(TRACK_GROWTH_SPEED_MIN, speed)) * 100) / 100;
}

/** Per-event travel time (seconds). Missing or 0 = the automatic time. */
export const EVENT_DURATION_MIN = 0.6;
export const EVENT_DURATION_MAX = 30;

export const clampEventDuration = (v: number) =>
  Math.round(Math.min(EVENT_DURATION_MAX, Math.max(EVENT_DURATION_MIN, v)) * 10) / 10;

/**
 * Per-event travel times, keyed by the stage's timestamp (`String(beat.ts)`), so a stage keeps
 * its time even when other events are added before it.
 */
export function normalizeEventDurations(value: unknown): Record<string, number> {
  if (!value || typeof value !== 'object') return {};
  const out: Record<string, number> = {};
  for (const [key, raw] of Object.entries(value as Record<string, unknown>)) {
    const n = typeof raw === 'number' ? raw : Number(raw);
    if (!Number.isFinite(n) || n <= 0) continue;
    out[key] = clampEventDuration(n);
  }
  return out;
}

/* ------------------------------------------------------------------ rolling stock cards */

const VEHICLE_CORNERS = ['top-left', 'top-right', 'bottom-left', 'bottom-right'] as const;
const HEX = /^#[0-9a-f]{3,8}$/i;

/**
 * Clamp a stored card look, field by field, to what the settings panel can produce. Anything
 * missing or out of range falls back to the default, so an older project keeps working.
 */
export function cleanVehicleStyle(raw: unknown): VehicleStyle {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const d = DEFAULT_VEHICLE_STYLE;
  const num = (v: unknown, lo: number, hi: number, fb: number) => {
    const n = typeof v === 'number' ? v : Number(v);
    if (!Number.isFinite(n)) return fb;
    return Math.round(Math.min(hi, Math.max(lo, n)) * 100) / 100;
  };
  const bool = (v: unknown, fb: boolean) => (typeof v === 'boolean' ? v : fb);
  const color = (v: unknown, fb: string) => (typeof v === 'string' && HEX.test(v) ? v : fb);
  const anchor = (typeof r.anchor === 'string' && (VEHICLE_CORNERS as readonly string[]).includes(r.anchor)
    ? (r.anchor as VehicleStyle['anchor'])
    : d.anchor);
  return {
    anchor,
    width: num(r.width, 0.08, 0.6, d.width),
    aspect: num(r.aspect, 0.3, 1.4, d.aspect),
    radius: num(r.radius, 0, 64, d.radius),
    gap: num(r.gap, 0, 64, d.gap),
    scrim: num(r.scrim, 0, 1, d.scrim),
    nameColor: color(r.nameColor, d.nameColor),
    nameScale: num(r.nameScale, 0.4, 2.5, d.nameScale),
    nameUppercase: bool(r.nameUppercase, d.nameUppercase),
    showDetail: bool(r.showDetail, d.showDetail),
    detailColor: color(r.detailColor, d.detailColor),
    detailScale: num(r.detailScale, 0.4, 2.5, d.detailScale),
    badges: r.badges === 'outline' || r.badges === 'none' ? r.badges : d.badges,
    badgeScale: num(r.badgeScale, 0.4, 2.5, d.badgeScale),
    shadow: num(r.shadow, 0, 1, d.shadow),
    maxCards: Math.round(num(r.maxCards, 1, 6, d.maxCards)),
    entrance: num(r.entrance, 0, 0.5, d.entrance),
  };
}

/** The look of one card: the global style with the card's own overrides on top. */
export function resolveVehicleStyle(base: VehicleStyle | undefined, override?: Partial<VehicleStyle>): VehicleStyle {
  return cleanVehicleStyle({ ...(base ?? DEFAULT_VEHICLE_STYLE), ...(override ?? {}) });
}
