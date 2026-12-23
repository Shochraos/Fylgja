import { loadAppConfig } from '../src/config/config-loader';
import { configProblemMessage } from '../src/config/config-messages';
import { ConfigStore } from '../src/config/config-store';
import { type AppContext, createAppContext } from '../src/http/app-context';
import { type FrontendHandler, loadFrontend } from '../src/http/frontend-pages';
import { startServer } from '../src/http/server';
import { type ServerProblem, serverMessages } from '../src/http/server-messages';
import { readServerSettings, type ServerSettings } from '../src/http/server-settings';
import { closeDatabase, type Database } from '../src/storage/database';
import { clearDatabaseClientEnvironment } from '../src/storage/database-client-environment';
import { retryUntilReady, waitingForDatabase } from '../src/storage/database-wait';
import { openMigratedDatabase } from '../src/storage/migrated-database';
import { PostgresScheduledLogins } from '../src/storage/postgres-scheduled-logins';
import { ScheduledSync, type SyncTimer } from '../src/sync-jobs/scheduled-sync';

export const serverPort = 8080;

const modelSettleMs = 5_000;
const runSettleMs = 30_000;
const debugFlag = '--debug';
const usage = 'Usage: serve.ts [--debug]';
const debugOn = 'Debug trace on: every bank run prints a FinTS trace to this log.';

export type DebugSink = (block: string) => void;

export interface StopSignal {
  readonly stopped: Promise<void>;
  readonly requested: () => boolean;
}

function report(problem: ServerProblem): void {
  process.stderr.write(`${serverMessages[problem]}\n`);
}

export function parseServeArgs(args: readonly string[]): { readonly debug: boolean } | 'usage' {
  if (args.length === 0) return { debug: false };
  return args.length === 1 && args[0] === debugFlag ? { debug: true } : 'usage';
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

const realTimer: SyncTimer = {
  set: (callback: () => void, ms: number) => {
    const timer = setTimeout(callback, ms);
    return () => clearTimeout(timer);
  },
};

export function startScheduler(context: AppContext, timer: SyncTimer = realTimer): () => Promise<void> {
  const scheduler = new ScheduledSync({
    runner: context.runner,
    logins: new PostgresScheduledLogins(context.db),
    clock: context.clock,
    timer,
    log: (line) => process.stdout.write(`${line}\n`),
  });
  scheduler.start();
  return () => scheduler.stop();
}

export async function serve(
  db: Database,
  settings: ServerSettings,
  config: ConfigStore,
  signal: StopSignal,
  port: number = serverPort,
  frontend?: FrontendHandler,
  debug?: DebugSink,
): Promise<number> {
  if (signal.requested()) return 0;
  const options = debug === undefined ? {} : { debug };
  const context = createAppContext(db, settings, config, () => new Date(), undefined, undefined, options);
  let server: ReturnType<typeof startServer>;
  try {
    server = startServer(context, { port, hostname: '0.0.0.0', ...(frontend === undefined ? {} : { frontend }) });
  } catch {
    report('startFailed');
    return 1;
  }
  if (debug !== undefined) process.stdout.write(`${debugOn}\n`);
  process.stdout.write(`Listening on port ${port}.\n`);
  const stopScheduler = startScheduler(context);
  await signal.stopped;
  await stopScheduler();
  await server.stop();
  await context.modelRuns.stop(modelSettleMs);
  await context.runner.stop(runSettleMs);
  return 0;
}

async function main(): Promise<number> {
  const args = parseServeArgs(process.argv.slice(2));
  if (args === 'usage') {
    process.stderr.write(`${usage}\n`);
    return 2;
  }
  clearDatabaseClientEnvironment();
  const settings = await readServerSettings(process.env);
  if (typeof settings === 'string') {
    report(settings);
    return 2;
  }
  const frontend = settings.frontendDir === undefined ? undefined : await loadFrontend(settings.frontendDir);
  if (frontend === 'frontendUnavailable') {
    report(frontend);
    return 2;
  }
  const loaded = await loadAppConfig(settings.configPath, 'createDefault');
  if ('kind' in loaded) {
    process.stderr.write(`${configProblemMessage(loaded)}\n`);
    return 2;
  }
  const config = new ConfigStore(settings.configPath, loaded);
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
    const debug: DebugSink | undefined = args.debug ? (block) => process.stdout.write(block) : undefined;
    return await serve(db, settings, config, signal, serverPort, frontend, debug);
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
