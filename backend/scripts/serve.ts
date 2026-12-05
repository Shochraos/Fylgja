import { createAppContext } from '../src/http/app-context';
import { startServer } from '../src/http/server';
import { type ServerProblem, serverMessages } from '../src/http/server-messages';
import { readServerSettings, type ServerSettings } from '../src/http/server-settings';
import { retryUntilReady, waitingForDatabase } from '../src/live-check/database-wait';
import { closeDatabase, type Database } from '../src/storage/database';
import { openMigratedDatabase } from '../src/storage/migrated-database';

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
  await signal.stopped;
  await server.stop();
  await context.runner.settle(runSettleMs);
  return 0;
}

async function main(): Promise<number> {
  const settings = await readServerSettings(process.env);
  if (typeof settings === 'string') {
    report(settings);
    return 2;
  }
  const signal = listenForStop();
  const clock = { now: () => Date.now(), sleep: (ms: number) => Promise.race([Bun.sleep(ms), signal.stopped]) };
  const db = await retryUntilReady(
    () => openMigratedDatabase(settings.databaseUrl),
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
