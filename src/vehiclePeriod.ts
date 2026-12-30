import { parseDate } from './geo';
import { t } from './i18n';
import type { Vehicle } from './types';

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
