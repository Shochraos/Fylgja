import { type AppContext, createAppContext } from '../src/http/app-context';
import { startServer } from '../src/http/server';
import { type ServerProblem, serverMessages } from '../src/http/server-messages';
import { readServerSettings, type ServerSettings } from '../src/http/server-settings';
import { retryUntilReady, waitingForDatabase } from '../src/live-check/database-wait';
import { closeDatabase, type Database } from '../src/storage/database';
import { clearDatabaseClientEnvironment } from '../src/storage/database-client-environment';
import { openMigratedDatabase } from '../src/storage/migrated-database';
import { PostgresScheduledLogins } from '../src/storage/postgres-scheduled-logins';
import { ScheduledSync } from '../src/sync-jobs/scheduled-sync';

const runSettleMs = 30_000;

interface StopSignal {
  readonly stopped: Promise<void>;
  readonly requested: () => boolean;
}

function report(problem: ServerProblem): void {
  process.stderr.write(`${serverMessages[problem]}\n`);
}

function listenForStop(): StopSignal {
  let requested = false;
  const stopped = new Promise<void>((resolve) => {
    const stop = () => {
      process.off('SIGTERM', stop);
      process.off('SIGINT', stop);
      requested = true;
      resolve();
    };
    process.on('SIGTERM', stop);
    process.on('SIGINT', stop);
  });
  return { stopped, requested: () => requested };
}

const realTimer = {
  set: (callback: () => void, ms: number) => {
    const timer = setTimeout(callback, ms);
    return () => clearTimeout(timer);
  },
};

function startScheduler(context: AppContext, settings: ServerSettings): ScheduledSync | undefined {
  if (settings.syncTime === undefined) return undefined;
  const scheduler = new ScheduledSync({
    runner: context.runner,
    logins: new PostgresScheduledLogins(context.db),
    time: settings.syncTime,
    clock: context.clock,
    timer: realTimer,
    log: (line) => process.stdout.write(`${line}\n`),
  });
  scheduler.start();
  return scheduler;
}

async function serve(db: Database, settings: ServerSettings, signal: StopSignal): Promise<number> {
  if (signal.requested()) return 0;
  const context = createAppContext(db, settings, () => new Date());
  let server: ReturnType<typeof startServer>;
  try {
    server = startServer(context, { port: settings.port, hostname: '0.0.0.0' });
  } catch {
    report('startFailed');
    return 1;
  }
  process.stdout.write(`Listening on port ${settings.port}.\n`);
  const scheduler = startScheduler(context, settings);
  await signal.stopped;
  await scheduler?.stop();
  await server.stop();
  await context.runner.settle(runSettleMs);
  return 0;
}

async function main(): Promise<number> {
  clearDatabaseClientEnvironment();
  const settings = await readServerSettings(process.env);
  if (typeof settings === 'string') {
    report(settings);
    return 2;
  }
  const signal = listenForStop();
  const clock = { now: () => Date.now(), sleep: (ms: number) => Promise.race([Bun.sleep(ms), signal.stopped]) };
  const db = await retryUntilReady(
    () => openMigratedDatabase(settings.database),
    clock,
    () => process.stderr.write(`${waitingForDatabase}\n`),
    signal.requested,
  );
  if (db === undefined) {
    if (signal.requested()) return 0;
    report('databaseUnavailable');
    return 1;
  }
  try {
    return await serve(db, settings, signal);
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
