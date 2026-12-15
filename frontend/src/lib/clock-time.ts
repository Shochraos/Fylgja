// A daily time as the API takes it: `HH:MM`, 00:00 to 23:59
// (`clockTimePattern` in backend/src/sync-jobs/sync-time.ts).

const clockTime = /^([01]\d|2[0-3]):[0-5]\d$/;

export function isClockTime(text: string): boolean {
  return clockTime.test(text);
}
