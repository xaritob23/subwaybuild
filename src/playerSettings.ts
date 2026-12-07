export const TRACK_GROWTH_SPEED_MIN = 0.1;
export const TRACK_GROWTH_SPEED_MAX = 3;
export const DEFAULT_TRACK_GROWTH_SPEED = 0.5;

/** Normalize the saved multiplier without changing its slower-is-smaller meaning. */
export function normalizeTrackGrowthSpeed(value: unknown): number {
  const speed = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(speed) || speed <= 0) return DEFAULT_TRACK_GROWTH_SPEED;
  return Math.round(Math.min(TRACK_GROWTH_SPEED_MAX, Math.max(TRACK_GROWTH_SPEED_MIN, speed)) * 100) / 100;
}