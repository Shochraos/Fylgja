import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { type FileHandle, open, rename, unlink } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { isRecord, isUnknownArray } from '../banking/fints/checks';
import { isAccountKey, isCurrency, isDate, isObservationTime } from '../banking/state-store';
import type { DeliverBatch, SyncBatch } from '../banking/sync';
import { readPrivateText } from './private-file';

interface FileBalance {
  readonly amountMinor: string;
  readonly currency: string;
  readonly observedAt: string;
}

interface FileBooking {
  readonly id: string;
  readonly bookingDate: string;
  readonly valueDate: string;
  readonly amountMinor: string;
  readonly currency: string;
  readonly bankReference?: string;
  readonly description?: string;
}

interface BookingsDocument {
  readonly version: 1;
  readonly accountKey: string;
  readonly balance: FileBalance;
  readonly bookings: readonly FileBooking[];
}

const maxFileBytes = 16 * 1024 * 1024;
const minorUnits = /^(?:0|-?[1-9][0-9]*)$/;
const bookingKeys = ['id', 'bookingDate', 'valueDate', 'amountMinor', 'currency', 'bankReference', 'description'];
const requiredBookingKeys = ['id', 'bookingDate', 'valueDate', 'amountMinor', 'currency'];

function isMinorUnits(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 128 && minorUnits.test(value);
}

function hasOnlyKeys(value: Record<string, unknown>, allowed: readonly string[], required: readonly string[]): boolean {
  return Object.keys(value).every((key) => allowed.includes(key)) && required.every((key) => Object.hasOwn(value, key));
}

function readBalance(value: unknown): FileBalance | undefined {
  if (!isRecord(value) || !hasOnlyKeys(value, ['amountMinor', 'currency', 'observedAt'], ['amountMinor', 'currency', 'observedAt'])) return;
  const { amountMinor, currency, observedAt } = value;
  if (!isMinorUnits(amountMinor) || !isCurrency(currency) || !isObservationTime(observedAt)) return;
  return { amountMinor, currency, observedAt };
}

function readBooking(value: unknown): FileBooking | undefined {
  if (!isRecord(value) || !hasOnlyKeys(value, bookingKeys, requiredBookingKeys)) return;
  const { id, bookingDate, valueDate, amountMinor, currency, bankReference, description } = value;
  if (typeof id !== 'string' || !/^[0-9a-f]{64}$/.test(id)) return;
  if (!isDate(bookingDate) || !isDate(valueDate) || !isMinorUnits(amountMinor) || !isCurrency(currency)) return;
  if (bankReference !== undefined && typeof bankReference !== 'string') return;
  if (description !== undefined && typeof description !== 'string') return;
  return {
    id,
    bookingDate,
    valueDate,
    amountMinor,
    currency,
    ...(bankReference === undefined ? {} : { bankReference }),
    ...(description === undefined ? {} : { description }),
  };
}

function parseDocument(text: string, accountKey: string): BookingsDocument {
  const value: unknown = JSON.parse(text);
  if (
    !isRecord(value) ||
    !hasOnlyKeys(value, ['version', 'accountKey', 'balance', 'bookings'], ['version', 'accountKey', 'balance', 'bookings'])
  ) {
    throw new Error('bookings file invalid');
  }
  if (value.version !== 1 || value.accountKey !== accountKey) throw new Error('bookings file does not match');
  const balance = readBalance(value.balance);
  if (balance === undefined || !isUnknownArray(value.bookings)) throw new Error('bookings file invalid');
  const bookings: FileBooking[] = [];
  const seen = new Set<string>();
  for (const row of value.bookings) {
    const booking = readBooking(row);
    if (booking === undefined || seen.has(booking.id)) throw new Error('bookings file invalid');
    seen.add(booking.id);
    bookings.push(booking);
  }
  return { version: 1, accountKey, balance, bookings };
}

function fromBatch(batch: SyncBatch): { balance: FileBalance; bookings: FileBooking[] } {
  const { amountMinor, currency, observedAt } = batch.balance;
  const bookings = batch.bookings.map((row) => ({
    id: row.id,
    bookingDate: row.bookingDate,
    valueDate: row.valueDate,
    amountMinor: row.amountMinor.toString(),
    currency: row.currency,
    ...(row.bankReference === undefined ? {} : { bankReference: row.bankReference }),
    ...(row.description === undefined ? {} : { description: row.description }),
  }));
  return { balance: { amountMinor: amountMinor.toString(), currency, observedAt }, bookings };
}

function compare(left: FileBooking, right: FileBooking): number {
  if (left.bookingDate !== right.bookingDate) return left.bookingDate < right.bookingDate ? -1 : 1;
  if (left.id === right.id) return 0;
  return left.id < right.id ? -1 : 1;
}

async function readExisting(path: string, accountKey: string, committed: ReadonlySet<string>): Promise<readonly FileBooking[]> {
  const file = await readPrivateText(path, maxFileBytes, { closeFailureIsFatal: true });
  if (file.kind === 'missing') {
    if (committed.size > 0) throw new Error('bookings file missing');
    return [];
  }
  if (file.kind !== 'text') throw new Error('bookings file unsafe or unreadable');
  const bookings = parseDocument(file.text, accountKey).bookings;
  const present = new Set(bookings.map((row) => row.id));
  for (const id of committed) if (!present.has(id)) throw new Error('bookings file lacks committed bookings');
  return bookings;
}

async function syncDirectory(path: string): Promise<void> {
  const directory = await open(path, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
  try {
    await directory.sync();
  } finally {
    await directory.close();
  }
}

async function replaceFile(path: string, text: string): Promise<void> {
  const temporary = join(dirname(path), `.${basename(path)}-${randomUUID()}.tmp`);
  const file: FileHandle = await open(temporary, 'wx', 0o600);
  let renamed = false;
  try {
    try {
      await file.chmod(0o600);
      await file.writeFile(text, 'utf8');
      await file.sync();
    } finally {
      await file.close();
    }
    await rename(temporary, path);
    renamed = true;
    await syncDirectory(dirname(path));
  } finally {
    if (!renamed) await unlink(temporary).catch(() => undefined);
  }
}

export function createBookingsFile(path: string, accountKey: string): DeliverBatch {
  return async (batch) => {
    if (!isAccountKey(accountKey)) throw new Error('account key invalid');
    const added = new Set(batch.newBookings.map((row) => row.id));
    const committed = new Set(batch.bookings.map((row) => row.id).filter((id) => !added.has(id)));
    const existing = await readExisting(path, accountKey, committed);
    const delivered = fromBatch(batch);
    const merged = new Map<string, FileBooking>();
    for (const row of existing) merged.set(row.id, row);
    for (const row of delivered.bookings) merged.set(row.id, row);
    const document = { version: 1, accountKey, balance: delivered.balance, bookings: [...merged.values()].sort(compare) };
    const text = `${JSON.stringify(document, null, 2)}\n`;
    if (Buffer.byteLength(text) > maxFileBytes) throw new Error('bookings file too large');
    parseDocument(text, accountKey);
    await replaceFile(path, text);
  };
}
