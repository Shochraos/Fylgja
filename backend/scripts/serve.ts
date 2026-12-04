import { createAppContext } from '../src/http/app-context';
import { startServer } from '../src/http/server';
import { type ServerProblem, serverMessages } from '../src/http/server-messages';
import { readServerSettings, type ServerSettings } from '../src/http/server-settings';
import { retryUntilReady } from '../src/live-check/database-wait';
import { closeDatabase, type Database, openDatabase } from '../src/storage/database';
import { migrateDatabase } from '../src/storage/migrate';

const connectionTimeoutSeconds = 5;
const waitingForDatabase = 'Waiting up to 30 seconds for the database.';

function report(problem: ServerProblem): void {
  process.stderr.write(`${serverMessages[problem]}\n`);
}

async function prepare(databaseUrl: string): Promise<Database | undefined> {
  let db: Database;
  try {
    db = openDatabase(databaseUrl, { connectionTimeoutSeconds });
  } catch {
    return undefined;
  }
  try {
    await migrateDatabase(db);
    return db;
  } catch {
    await closeDatabase(db).catch(() => {});
    return undefined;
  }
}

function stopSignal(): Promise<void> {
  return new Promise((resolve) => {
    const stop = () => {
      process.off('SIGTERM', stop);
      process.off('SIGINT', stop);
      resolve();
    };
    process.on('SIGTERM', stop);
    process.on('SIGINT', stop);
  });
}

async function serve(db: Database, settings: ServerSettings): Promise<number> {
  const stopped = stopSignal();
  let server: ReturnType<typeof startServer>;
  try {
    server = startServer(
      createAppContext(db, settings, () => new Date()),
      { port: settings.port, hostname: '0.0.0.0' },
    );
  } catch {
    report('startFailed');
    return 1;
  }
  process.stdout.write(`Listening on port ${settings.port}.\n`);
  await stopped;
  await server.stop();
  return 0;
}

async function main(): Promise<number> {
  const settings = await readServerSettings(process.env);
  if (typeof settings === 'string') {
    report(settings);
    return 2;
  }
  const clock = { now: () => Date.now(), sleep: (ms: number) => Bun.sleep(ms) };
  const db = await retryUntilReady(
    () => prepare(settings.databaseUrl),
    clock,
    () => process.stderr.write(`${waitingForDatabase}\n`),
  );
  if (db === undefined) {
    report('databaseUnavailable');
    return 1;
  }
  try {
    return await serve(db, settings);
  } finally {
    await closeDatabase(db);
  }
}

if (import.meta.main) {
  try {
    process.exitCode = await main();
  } catch {
    report('startFailed');
    process.exitCode = 1;
  }
}
