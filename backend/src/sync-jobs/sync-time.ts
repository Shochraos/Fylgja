export interface SyncTime {
  readonly hour: number;
  readonly minute: number;
}

const defaultSyncTime: SyncTime = { hour: 6, minute: 0 };
const syncTimePattern = /^([01]\d|2[0-3]):[0-5]\d$/;
const dayMs = 86_400_000;

const berlinWall = new Intl.DateTimeFormat('en-US', {
  timeZone: 'Europe/Berlin',
  hourCycle: 'h23',
  year: 'numeric',
  month: 'numeric',
  day: 'numeric',
  hour: 'numeric',
  minute: 'numeric',
  second: 'numeric',
});

export function parseClockTime(text: string): SyncTime | undefined {
  if (!syncTimePattern.test(text)) return undefined;
  return { hour: Number(text.slice(0, 2)), minute: Number(text.slice(3, 5)) };
}

export function formatClockTime(time: SyncTime): string {
  return `${String(time.hour).padStart(2, '0')}:${String(time.minute).padStart(2, '0')}`;
}

export function parseSyncTime(text: string | undefined): SyncTime | 'off' | 'syncTimeInvalid' {
  if (text === undefined || text === '') return { ...defaultSyncTime };
  if (text === 'off') return 'off';
  return parseClockTime(text) ?? 'syncTimeInvalid';
}

function wallAsUtc(instant: number): number {
  const parts = Object.fromEntries(berlinWall.formatToParts(new Date(instant)).map((part) => [part.type, part.value]));
  return Date.UTC(
    Number(parts.year),
    Number(parts.month) - 1,
    Number(parts.day),
    Number(parts.hour),
    Number(parts.minute),
    Number(parts.second),
  );
}

function offsetAt(instant: number): number {
  return wallAsUtc(instant) - Math.floor(instant / 1000) * 1000;
}

function firstAfterGap(from: number, to: number): number {
  const target = offsetAt(to);
  let low = from;
  let high = to;
  while (high - low > 1) {
    const middle = Math.floor((low + high) / 2);
    if (offsetAt(middle) === target) high = middle;
    else low = middle;
  }
  return high;
}

function wallTimeOn(wall: number): number {
  const offsets = [...new Set([offsetAt(wall - dayMs), offsetAt(wall), offsetAt(wall + dayMs)])];
  const matches = offsets.map((offset) => wall - offset).filter((instant) => wallAsUtc(instant) === wall);
  if (matches.length > 0) return Math.min(...matches);
  return firstAfterGap(wall - Math.max(...offsets), wall - Math.min(...offsets));
}

export function nextRunAt(now: Date, time: SyncTime): Date {
  const at = now.getTime();
  const today = new Date(wallAsUtc(at));
  for (let days = 0; ; days++) {
    const wall = Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate() + days, time.hour, time.minute);
    const instant = wallTimeOn(wall);
    if (instant > at) return new Date(instant);
  }
}
