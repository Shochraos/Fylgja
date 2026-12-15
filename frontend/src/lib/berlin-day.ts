// Today as the API counts days: the calendar day in Europe/Berlin, `YYYY-MM-DD`.

const berlinDay = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Berlin', year: 'numeric', month: '2-digit', day: '2-digit' });

export function todayInBerlin(now: Date = new Date()): string {
  return berlinDay.format(now);
}

/** The earliest day a manual balance may have (`earliestEntryDay` in backend/src/manual-accounts/manual-input.ts). */
export const earliestEntryDay = '1900-01-01';
