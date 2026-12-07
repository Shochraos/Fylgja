import type { ManualEntryFigures } from './figures';

function newestOf(entries: readonly ManualEntryFigures[]): ManualEntryFigures | null {
  return entries.reduce<ManualEntryFigures | null>((newest, entry) => (newest === null || entry.day > newest.day ? entry : newest), null);
}

export function entryAt(entries: readonly ManualEntryFigures[], day: string): ManualEntryFigures | null {
  return newestOf(entries.filter((entry) => entry.day <= day));
}

export function newestEntry(entries: readonly ManualEntryFigures[]): ManualEntryFigures | null {
  return newestOf(entries);
}
