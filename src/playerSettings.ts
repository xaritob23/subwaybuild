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
