import { serverMessages } from '../src/http/server-messages';
import { pythonCategoryModel } from '../src/ml/category-model';
import { closeDatabase, openDatabase } from '../src/storage/database';
import { clearDatabaseClientEnvironment } from '../src/storage/database-client-environment';
import { type DatabaseSettings, readDatabaseSettings } from '../src/storage/database-settings';
import { type CategoryCheck, categoryCheck, type Sorted } from './support/category-check';
import { type CategoryHistory, categoryHistory } from './support/category-history';

const usage = 'Usage: check-categories.ts <username>';

const messages = {
  databaseUnreadable: 'Could not read the database at DATABASE_HOST. Check that it is running and reachable.',
  unknownUser: 'There is no user with this name.',
  tooFew: 'This user has not sorted bookings by hand in two months or more.',
  modelUnavailable: 'The model did not answer. Set ML_PYTHON to the Python interpreter of the image and try again.',
  failed: 'The check failed.',
} as const;

const connectionTimeoutSeconds = 5;

/** Of fewer payees or bookings than this, a single one moves a percentage a lot. */
const few = 20;

function refused(message: string, code: number): number {
  process.stderr.write(`${message}\n`);
  return code;
}

/** A whole percentage, rounded half up. */
function percent(part: number, whole: number): string {
  return `${Math.floor((200 * part + whole) / (2 * whole))} %`;
}

/** A whole percentage, rounded down, so that it never reads better than it is. */
function percentRight({ count, right }: Sorted): string {
  return `${Math.floor((100 * right) / count)} %`;
}

function fewNote(count: number, text: string): string {
  return count < few ? ` (${text})` : '';
}

function sortedLine(label: string, sorted: Sorted, total: number): string {
  const { count, payees } = sorted;
  if (count === 0) return `${label}: none`;
  const share = `${percent(count, total)} of bookings, ${percentRight(sorted)} right`;
  return `${label}: ${share}${fewNote(payees, `fewer than ${few} payees`)}`;
}

/** Also warns when the model sorted nothing but was hardly asked, because that says little about it. */
function modelLine(label: string, sorted: Sorted, total: number, askedPayees: number): string {
  const line = sortedLine(label, sorted, total);
  return sorted.count === 0 ? `${line}${fewNote(askedPayees, `asked about fewer than ${few} payees`)}` : line;
}

function checkLines({ total, askedPayees, payee, model, suggested }: CategoryCheck): readonly string[] {
  const left = total - payee.count - model.count - suggested.count;
  const modelLines = [
    modelLine('Model, sorted by itself', model, total, askedPayees),
    modelLine('Suggestions', suggested, total, askedPayees),
  ];
  return [
    sortedLine('Known payees', payee, total),
    ...(askedPayees > 0 ? modelLines : ['Model: not asked in any month']),
    left === 0 ? 'Not sorted: none' : `Not sorted: ${percent(left, total)} of bookings${fewNote(total, `fewer than ${few} bookings`)}`,
  ];
}

/** Reads without migrating, so that the check changes nothing in the database of an earlier release. */
async function historyFrom(settings: DatabaseSettings, username: string): Promise<CategoryHistory | 'databaseUnreadable' | 'unknownUser'> {
  const db = openDatabase(settings, { connectionTimeoutSeconds });
  try {
    return (await categoryHistory(db, username)) ?? 'unknownUser';
  } catch {
    return 'databaseUnreadable';
  } finally {
    await closeDatabase(db).catch(() => undefined);
  }
}

async function main(args: readonly string[]): Promise<number> {
  const [username, ...others] = args;
  if (username === undefined || username.startsWith('-') || others.length > 0) return refused(usage, 2);
  clearDatabaseClientEnvironment();
  const settings = readDatabaseSettings(process.env);
  if (typeof settings === 'string') return refused(serverMessages[settings], 2);
  const history = await historyFrom(settings, username);
  if (typeof history === 'string') return refused(messages[history], 1);
  const check = await categoryCheck(history, pythonCategoryModel(process.env.ML_PYTHON || undefined, { log: () => undefined }));
  if (check === 'unavailable') return refused(messages.modelUnavailable, 1);
  if (check.total === 0) return refused(messages.tooFew, 1);
  process.stdout.write(`${checkLines(check).join('\n')}\n`);
  return 0;
}

if (import.meta.main) {
  try {
    process.exitCode = await main(process.argv.slice(2));
  } catch {
    process.exitCode = refused(messages.failed, 1);
  }
}
