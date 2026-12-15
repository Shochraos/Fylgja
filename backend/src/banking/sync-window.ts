import { daysBefore } from './fints/checks';
import { earliestRequestDay } from './lookback-limit';

export const syncLookbackDays = 90;

export interface SyncWindow {
  readonly from: string;
  readonly to: string;
}

export function syncWindow(through: string | null, today: string): SyncWindow {
  const limit = earliestRequestDay(today, syncLookbackDays);
  return { from: through === null || through < limit ? limit : through, to: daysBefore(today, 1) };
}
