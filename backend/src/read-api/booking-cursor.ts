import { isCalendarDate } from '../banking/fints/checks';

export interface BookingCursor {
  readonly bookingDate: string;
  readonly id: string;
}

const cursorPattern = /^[A-Za-z0-9_-]{1,256}$/;
const bookingIdPattern = /^[0-9a-f]{64}$/;

export function encodeBookingCursor({ bookingDate, id }: BookingCursor): string {
  return Buffer.from(JSON.stringify({ d: bookingDate, i: id }), 'utf8').toString('base64url');
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function cursorOf(value: unknown): BookingCursor | 'invalidRequest' {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return 'invalidRequest';
  const keys = Object.keys(value).sort();
  if (keys.length !== 2 || keys[0] !== 'd' || keys[1] !== 'i') return 'invalidRequest';
  const { d, i } = value as { readonly d: unknown; readonly i: unknown };
  if (!isCalendarDate(d) || typeof i !== 'string' || !bookingIdPattern.test(i)) return 'invalidRequest';
  return { bookingDate: d, id: i };
}

export function decodeBookingCursor(text: string): BookingCursor | 'invalidRequest' {
  if (!cursorPattern.test(text)) return 'invalidRequest';
  const bytes = Buffer.from(text, 'base64url');
  if (bytes.toString('base64url') !== text) return 'invalidRequest';
  return cursorOf(parseJson(bytes.toString('utf8')));
}
