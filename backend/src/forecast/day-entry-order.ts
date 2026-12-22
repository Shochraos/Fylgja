import type { DayEntry, DayEntryKind } from './forecast-types';

const kindOrder: Readonly<Record<DayEntryKind, number>> = { income: 0, payment: 1, transfer: 2, planned: 3, other: 4 };

/** The order of one day's entries: by kind, then name, then source. */
export function compareDayEntries(left: DayEntry, right: DayEntry): number {
  return kindOrder[left.kind] - kindOrder[right.kind] || compareText(left.name, right.name) || compareText(left.sourceId, right.sourceId);
}

function compareText(left: string, right: string): number {
  if (left === right) return 0;
  return left < right ? -1 : 1;
}
