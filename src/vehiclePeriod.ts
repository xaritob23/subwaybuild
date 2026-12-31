import { parseDate } from './geo';
import { t } from './i18n';
import type { Vehicle } from './types';

const DAY_MS = 86_400_000;

/**
 * Years a model spent in service.
 *
 * A card carries two dates — the day the model entered service and the day it was withdrawn —
 * and prints the years, which is what a viewer needs: "1935 — 1968" or "с 1935" while the cars
 * still run. Only the year is printed, so only the year is kept here.
 */
export interface ServicePeriod {
  /** Year it entered service, if the date is known. */
  from?: number;
  /** Year it was withdrawn, if the date is known. */
  to?: number;
}

const yearOf = (iso?: string | null): number | undefined => {
  const ts = parseDate(iso);
  if (ts === null) return undefined;
  return new Date(ts).getFullYear();
};

/** The years in service of a card, in order: a mistyped pair still reads as a period. */
export function servicePeriod(vehicle?: Pick<Vehicle, 'from' | 'to'> | null): ServicePeriod {
  const from = yearOf(vehicle?.from);
  const to = yearOf(vehicle?.to);
  if (from !== undefined && to !== undefined && to < from) return { from: to, to: from };
  return { from, to };
}

/**
 * The line a card prints under its name: "1935 — 1968", "с 1935" while the end date is open,
 * "по 1968" when only the withdrawal is known, and nothing when neither date is set.
 */
export function servicePeriodText(vehicle?: Pick<Vehicle, 'from' | 'to'> | null): string {
  const { from, to } = servicePeriod(vehicle);
  if (from !== undefined && to !== undefined) return from === to ? String(from) : `${from} — ${to}`;
  if (from !== undefined) return t('since {year}', { year: from });
  if (to !== undefined) return t('until {year}', { year: to });
  return '';
}

/** True when both dates are set and the earlier one is after the later one. */
export function servicePeriodReversed(vehicle?: Pick<Vehicle, 'from' | 'to'> | null): boolean {
  const from = yearOf(vehicle?.from);
  const to = yearOf(vehicle?.to);
  return from !== undefined && to !== undefined && to < from;
}

/**
 * A card takes the stage on the day its model entered service until it is placed somewhere else.
 *
 * Changing the start date moves the card with it, but only while the two still agree (or the card
 * has no date yet) and the user is not typing the card date in the same step — so a card that was
 * deliberately put on another day stays there.
 */
export function followedCardDate(
  prev: Pick<Vehicle, 'date' | 'from'>,
  patch: Pick<Partial<Vehicle>, 'date' | 'from'>,
): string | undefined {
  if (!patch.from || patch.date !== undefined) return undefined;
  if (!prev.from || prev.date === prev.from) return patch.from;
  return undefined;
}

/**
 * A camera flight between two dates: the film is moving from `fromTs` to `toTs`, and `simT` sweeps
 * that span on the way. Used to fade a card out over the very flight that carries the film past the
 * day its model was withdrawn — a card that simply vanished between two frames looked broken.
 */
export interface FilmFlight {
  fromTs: number;
  toTs: number;
  /** Wall-clock progress of the flight, 0..1. Without it the progress in dates is used. */
  p?: number;
}

/** The day a card has gone up: strictly from its own date, never a frame early in the flight in. */
export function vehicleArrived(vehicle: Pick<Vehicle, 'date'>, ts: number): boolean {
  const from = parseDate(vehicle.date);
  return from !== null && ts >= from;
}

/**
 * Opacity of a card that is being withdrawn.
 *
 * 1 while the model is in service (the whole withdrawal day still counts), then a fade that lasts
 * exactly as long as the flight carrying the film past that day, and 0 after it. A card with no end
 * date never fades — it stays for the rest of the film.
 */
export function vehicleRetireFade(vehicle: Pick<Vehicle, 'to'>, ts: number, flight: FilmFlight | null): number {
  const to = parseDate(vehicle.to);
  if (to === null) return 1;
  const end = to + DAY_MS - 1;
  if (ts <= end) return 1;
  // The flight has to have started while the model was still in service, otherwise the card is long
  // gone and must not come back for the ride.
  if (!flight || flight.fromTs > end) return 0;
  // Where in the flight the withdrawal falls, and how much of the flight is left after it: the fade
  // lasts exactly that long, so it reads as a dissolve while the camera flies, never as a cut.
  const span = Math.max(1, flight.toTs - flight.fromTs);
  const cross = Math.max(0, Math.min(1, (end - flight.fromTs) / span));
  const p = Math.max(0, Math.min(1, flight.p ?? (ts - flight.fromTs) / span));
  if (p <= cross) return 1;
  return Math.max(0, Math.min(1, 1 - (p - cross) / Math.max(1e-6, 1 - cross)));
}

/**
 * True while a card belongs on the frame at all: from its own date, and only while the model has
 * not faded away yet.
 */
/**
 * How visible the badge of a line is on a card.
 *
 * A line that has not opened yet is not on the map and not in the legend, so it must not be in the
 * card's badge row either. `live` is that presence on this frame; `travel` is the same 0..1 travel
 * the line's stripe and its legend row go through on the beat it opens, so the badge arrives with
 * them — never in one frame — and leaves the same way if the line is closed as a whole later.
 */
export function lineBadgeAlpha(liveNow: boolean, liveBefore: boolean, travel: number): number {
  const t = Math.max(0, Math.min(1, travel));
  if (liveNow) return liveBefore ? 1 : t;
  return liveBefore ? 1 - t : 0;
}
export function vehicleOnStage(vehicle: Pick<Vehicle, 'date' | 'to'>, ts: number): boolean {
  return vehicleArrived(vehicle, ts) && vehicleRetireFade(vehicle, ts, null) > 0;
}

/** The rolling stock on the frame at `ts`, in no particular order. */
export function vehiclesOnStage<T extends Pick<Vehicle, 'date' | 'to'>>(vehicles: readonly T[], ts: number): T[] {
  return vehicles.filter((v) => vehicleOnStage(v, ts));
}
