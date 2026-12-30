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
 * True while a card belongs on the frame.
 *
 * A card goes up on its own date and stays there — it does not vanish when the film moves on to
 * the next date. It leaves when the model was withdrawn (`to`), and a model without an end date
 * stays on the frame for the rest of the film.
 */
export function vehicleOnStage(vehicle: Pick<Vehicle, 'date' | 'to'>, ts: number): boolean {
  const from = parseDate(vehicle.date);
  // Strictly from its own date: the flight that arrives there must not flash the card a frame early.
  if (from === null || ts < from) return false;
  const to = parseDate(vehicle.to);
  // The whole withdrawal day still counts: the card leaves the day after.
  return to === null || ts <= to + DAY_MS - 1;
}

/** The rolling stock on the frame at `ts`, in no particular order. */
export function vehiclesOnStage<T extends Pick<Vehicle, 'date' | 'to'>>(vehicles: readonly T[], ts: number): T[] {
  return vehicles.filter((v) => vehicleOnStage(v, ts));
}
