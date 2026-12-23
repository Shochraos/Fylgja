import { serverMessages } from '../src/http/server-messages';
import { pythonBalanceModel } from '../src/ml/balance-model';
import { closeDatabase, openDatabase } from '../src/storage/database';
import { clearDatabaseClientEnvironment } from '../src/storage/database-client-environment';
import { type DatabaseSettings, readDatabaseSettings } from '../src/storage/database-settings';
import { type ForecastCheck, forecastCheck, type Method, type Misses } from './support/forecast-check';
import { type ForecastHistory, forecastHistory } from './support/forecast-history';

const usage = 'Usage: check-forecast.ts <username>';

const messages = {
  databaseUnreadable: 'Could not read the database at DATABASE_HOST. Check that it is running and reachable.',
  unknownUser: 'There is no user with this name.',
  tooFew: 'The cash accounts of this user have no day with 3 complete months before it and 30 known days after it.',
  unavailable: 'The model did not answer. Set ML_PYTHON to the Python interpreter of the image and try again.',
  failed: 'The check failed.',
} as const;

const connectionTimeoutSeconds = 5;

/** Of fewer days than this, a single one moves a percentage a lot. */
const few = 5;

const millionthsPerPercent = 10_000n;

function refused(message: string, code: number): number {
  process.stderr.write(`${message}\n`);
  return code;
}

/** The mean miss as a whole percentage: the model's rounded up and the others' down, so that the model never reads better than it is. */
function percent({ days, sums }: Misses, method: Method): string {
  const divisor = BigInt(days) * millionthsPerPercent;
  return `${(sums[method] + (method === 'model' ? divisor - 1n : 0n)) / divisor} %`;
}

function missLine(label: string, misses: Misses): string {
  const { days } = misses;
  if (days === 0) return `${label}: not enough history`;
  const shares = `model ${percent(misses, 'model')}, rules ${percent(misses, 'rules')}, unchanged balance ${percent(misses, 'unchanged')}`;
  return `${label}: ${shares}${days < few ? ` (fewer than ${few} days)` : ''}`;
}

function checkLines({ days, lowest, ahead }: ForecastCheck): readonly string[] {
  return [
    `Compared on ${days} ${days === 1 ? 'day' : 'days'} of your history. A miss is given in percent of a month's spending.`,
    missLine('Lowest balance in 30 days', lowest),
    ...[...ahead].map(([horizon, misses]) => missLine(`Balance in ${horizon} days`, misses)),
  ];
}

/** Reads without migrating, so that the check changes nothing in the database of an earlier release. */
async function historyFrom(settings: DatabaseSettings, username: string): Promise<ForecastHistory | 'databaseUnreadable' | 'unknownUser'> {
  const db = openDatabase(settings, { connectionTimeoutSeconds });
  try {
    return (await forecastHistory(db, username)) ?? 'unknownUser';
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
  const check = await forecastCheck(history, pythonBalanceModel(process.env.ML_PYTHON || undefined, { log: () => undefined }));
  if (typeof check === 'string') return refused(messages[check], 1);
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
