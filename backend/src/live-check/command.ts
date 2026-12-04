import { resolve } from 'node:path';
import type { FinTSTransport } from 'lib-fints';
import type { AccountStore, BankStore } from '../banking/account-store';
import type { DepotStore } from '../banking/depot-store';
import { type DepotSyncResult, syncDepots } from '../banking/depot-sync';
import { createIngConnection, type IngConnection, type IngDepot } from '../banking/fints/ing-connection';
import {
  type DiagnosticEvent,
  type FrameSummary,
  type HeaderSummary,
  ingBankCode,
  type Mt535FrameSummary,
  type SegmentSummary,
} from '../banking/fints/ing-reader';
import { listLogin } from '../banking/login-listing';
import { type AccountOutcome, type LoginSyncResult, syncLogin } from '../banking/login-sync';
import { withAccountStore } from './account-database';
import { describeAccount } from './account-listing';
import { type BookingsFile, type ImportRefusal, importBookingsFile, parseBookingsFile } from './bookings-import';
import { reportDepots } from './depot-report';
import { readImportFile } from './import-file';
import { type HiddenTerminal, readHidden } from './prompt';
import { checkWindow, type LiveCommand, type LiveConfig, parseCommand, readLiveConfig, setupMessages } from './settings';
import { readStoreSettings } from './store-settings';

export interface LiveCheckIo {
  readonly args: readonly string[];
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly cwd: string;
  readonly terminal: HiddenTerminal;
  readonly stdoutIsTty: boolean;
  readonly out: (line: string) => void;
  readonly err: (text: string) => void;
  readonly exchange: () => FinTSTransport;
  readonly clock: () => Date;
  readonly sleep: (ms: number) => Promise<void>;
}

type Reported = { readonly kind: string; readonly reason?: string };
type Job = (store: BankStore, depots: DepotStore) => Promise<number>;
type ReadCommand = Extract<LiveCommand, { kind: 'read' }>;
type DepotCommand = Extract<LiveCommand, { kind: 'depot' }>;
type Interactive = ReadCommand | DepotCommand | Extract<LiveCommand, { kind: 'accounts' }>;

const waitingForDatabase = 'Waiting up to 30 seconds for the database.';
const notInteractive = (command: Interactive['kind']) =>
  `live-check ${command} needs an interactive terminal. It never reads a login from pipes, files or CI.`;
const savedLine = 'Saved to the database.';
const sessionSaved = 'Saved the FinTS session.';
const cancelled = 'Cancelled. Nothing was sent to ING.';
const noExchange = 'No messages were exchanged with ING.';
const replyFailures = { unreadable: '(unreadable body)', failed: '(no usable FinTS reply)' } as const;
const frameLabels = { mt940Frame: 'mt940', mt942Frame: 'mt942' } as const;

const hints: Readonly<Record<string, string>> = {
  actionRequired: 'ING asked for approval. Nothing was submitted. Stop here.',
  authHalted: 'Login halted. Check your login in online banking, then run reset-auth.',
  deliveryFailed: 'Saving bookings failed. Nothing was saved and the checkpoint did not move.',
  busy: 'Another live check is using this login.',
  recoveryRequired: 'A previous run was interrupted. Run recover.',
};
const unfinished = new Set(['incomplete', 'failed', 'ambiguous']);
const unfinishedRead = 'The read did not finish. Note the reason above.';
const unfinishedDepot = 'The depot read did not finish. Note the reason above.';
const rejectedDepotReasons: ReadonlySet<string> = new Set(['depotInvalid', 'depotIncomplete']);
const unfinishedListing = 'The listing did not finish. Note the reason above.';
const notReset = 'Authentication was not reset. Note the reason above.';
const sessionDiscarded = 'Authentication reset and the saved FinTS session discarded. The next read logs in again.';
const notRecovered = 'Recovery did not finish. Note the reason above.';
const notImported = 'The import did not finish. Note the reason above.';
type HintedReason = 'accountKeyMismatch' | 'sessionUnreadable' | 'sessionFormatUnknown' | 'stateUnreadable';
const reasonHints: Readonly<Record<HintedReason, string>> = {
  accountKeyMismatch:
    'The saved account does not match FINANCE_TRACKER_ACCOUNTS, or FINANCE_TRACKER_ACCOUNT_KEY with FINANCE_TRACKER_IBAN.',
  sessionUnreadable:
    'The saved FinTS session could not be decrypted. If the previous FINANCE_TRACKER_SESSION_KEY cannot be restored, run reset-auth, then try again.',
  sessionFormatUnknown:
    'The saved FinTS session was written by a newer version of this app or is damaged. Update the app; if it is already current, run reset-auth --discard-session. Nothing was changed.',
  stateUnreadable: 'The saved sync state could not be read. If this repeats, restore the database from your latest backup.',
};
const importRefusals: Readonly<Record<ImportRefusal, string>> = {
  importInvalid: 'The file is invalid or has bookings after the saved checkpoint. Nothing was imported.',
  importConflict: 'The file disagrees with bookings already saved for this account. Nothing was imported.',
  importRejected: 'The database refused the import. Nothing was imported.',
  accountKeyMismatch:
    'The file or the saved account does not match FINANCE_TRACKER_ACCOUNTS, or FINANCE_TRACKER_ACCOUNT_KEY with FINANCE_TRACKER_IBAN. Nothing was imported.',
};

function refuse(io: LiveCheckIo, message: string): number {
  io.err(`${message}\n`);
  return 2;
}

function isHintedReason(reason: string | undefined): reason is HintedReason {
  return reason !== undefined && Object.hasOwn(reasonHints, reason);
}

function report(io: LiveCheckIo, result: Reported, unfinishedHint: string, prefix = ''): number {
  io.out(`${prefix}${result.reason === undefined ? result.kind : `${result.kind} (${result.reason})`}`);
  const hint = hints[result.kind] ?? (unfinished.has(result.kind) ? unfinishedHint : undefined);
  if (hint !== undefined) io.out(hint);
  if (isHintedReason(result.reason)) io.out(reasonHints[result.reason]);
  return 1;
}

async function ask(io: LiveCheckIo, label: string): Promise<string | undefined> {
  try {
    return await readHidden(io.terminal, io.err, label);
  } catch {
    return undefined;
  }
}

function needsTerminal(command: LiveCommand): command is Interactive {
  return command.kind === 'read' || command.kind === 'depot' || command.kind === 'accounts';
}

function isInteractive(io: LiveCheckIo): boolean {
  return io.terminal.isTTY && io.stdoutIsTty && io.env.CI === undefined;
}

async function connect(
  io: LiveCheckIo,
  config: LiveConfig,
  events?: DiagnosticEvent[],
  depots?: readonly IngDepot[],
): Promise<IngConnection | undefined> {
  const userId = await ask(io, 'ING username: ');
  const pin = userId === undefined ? undefined : await ask(io, 'ING PIN: ');
  if (userId === undefined || pin === undefined) return undefined;
  const login = { productId: config.productId, userId, pin, accounts: config.accounts };
  const profile = depots === undefined ? login : { ...login, depots };
  if (events === undefined) return createIngConnection(profile, io.exchange(), io.clock);
  return createIngConnection(profile, io.exchange(), io.clock, (event) => {
    events.push(event);
  });
}

function resultReasons(result: LoginSyncResult | DepotSyncResult): readonly string[] {
  if (result.kind !== 'synced') return 'reason' in result ? [result.reason] : [];
  const outcomes = 'accounts' in result ? result.accounts : result.depots;
  return outcomes.flatMap((outcome) => ('reason' in outcome.result ? [outcome.result.reason] : []));
}

function tracedEvents(events: readonly DiagnosticEvent[], reasons: readonly string[]): readonly DiagnosticEvent[] {
  if (reasons.includes('unexpectedError')) return events;
  const depotRejected = reasons.some((reason) => rejectedDepotReasons.has(reason));
  return events.filter((event) => event.kind !== 'stage' && (!isFrameEvent(event) || (depotRejected && event.kind === 'mt535Frame')));
}

async function readPeriod(io: LiveCheckIo, command: ReadCommand, config: LiveConfig, store: BankStore): Promise<number> {
  const events: DiagnosticEvent[] = [];
  const connection = await connect(io, config, command.diagnose ? events : undefined);
  if (connection === undefined) return refuse(io, cancelled);
  const accountKeys = config.accounts.map((account) => account.accountKey);
  const result = await syncLogin(store, ingBankCode, accountKeys, { from: command.from, to: command.to }, connection);
  const code = result.kind === 'synced' ? reportAccounts(io, command, result.accounts) : report(io, result, unfinishedRead);
  if (command.diagnose) for (const line of describeTrace(tracedEvents(events, resultReasons(result)))) io.out(line);
  return code;
}

async function readDepots(
  io: LiveCheckIo,
  command: DepotCommand,
  config: LiveConfig,
  store: BankStore,
  depots: DepotStore,
): Promise<number> {
  const events: DiagnosticEvent[] = [];
  const connection = await connect(io, config, command.diagnose ? events : undefined, config.depots);
  if (connection === undefined) return refuse(io, cancelled);
  const depotKeys = config.depots.map((depot) => depot.depotKey);
  const result = await syncDepots(store, depots, ingBankCode, depotKeys, connection);
  const code =
    result.kind === 'synced'
      ? reportDepots(result.depots, io.out, (failure, prefix) => report(io, failure, unfinishedDepot, prefix))
      : report(io, result, unfinishedDepot);
  if (command.diagnose) for (const line of describeTrace(tracedEvents(events, resultReasons(result)))) io.out(line);
  return code;
}

function reportAccounts(io: LiveCheckIo, command: ReadCommand, outcomes: readonly AccountOutcome[]): number {
  let completed = 0;
  for (const { accountKey, result } of outcomes) {
    const prefix = `${accountKey}: `;
    if (result.kind === 'notRead') io.out(`${prefix}not read`);
    else if (result.kind !== 'complete') report(io, result, unfinishedRead, prefix);
    else {
      completed += 1;
      io.out(
        `${prefix}complete: ${result.bookings.length} bookings from ${command.from} to ${command.to}, ${result.added} new, ${result.pending.length} pending.`,
      );
    }
  }
  if (completed > 0) io.out(savedLine);
  return completed === outcomes.length ? 0 : 1;
}

async function listConfigured(io: LiveCheckIo, config: LiveConfig, store: BankStore): Promise<number> {
  const connection = await connect(io, config);
  if (connection === undefined) return refuse(io, cancelled);
  const result = await listLogin(store, ingBankCode, connection);
  if (result.kind !== 'listed') return report(io, result, unfinishedListing);
  for (const labels of result.accounts) io.out(describeAccount(labels));
  io.out(sessionSaved);
  return 0;
}

export function describeTrace(events: readonly DiagnosticEvent[]): readonly string[] {
  const lines = events.some((event) => event.kind === 'exchange') ? [] : [noExchange];
  let account: string | undefined;
  for (const event of events) {
    const line = describeDiagnostic(event);
    if (event.kind === 'account') {
      if (line === account) continue;
      account = line;
    }
    lines.push(line);
  }
  return lines;
}

function refuseImport(io: LiveCheckIo, reason: ImportRefusal): number {
  io.out(`refused (${reason})`);
  io.out(importRefusals[reason]);
  return 1;
}

async function importFile(io: LiveCheckIo, file: BookingsFile, store: AccountStore): Promise<number> {
  const result = await importBookingsFile(store, file);
  if (result.kind === 'imported') {
    io.out(`imported: ${result.added} new, ${result.kept} already saved.`);
    io.out(`Start the next read on or before ${result.through}.`);
    return 0;
  }
  return result.kind === 'refused' ? refuseImport(io, result.reason) : report(io, result, notImported);
}

async function maintain(
  io: LiveCheckIo,
  command: Extract<LiveCommand, { kind: 'reset-auth' | 'recover' }>,
  store: BankStore,
): Promise<number> {
  if (command.kind === 'reset-auth') {
    const result = await store.resetAuth(ingBankCode, command.discardSession ? { discardSession: true } : undefined);
    if (result.kind !== 'reset') return report(io, result, notReset);
    io.out(command.discardSession ? sessionDiscarded : 'Authentication reset. The next read logs in again.');
    return 0;
  }
  const result = await store.recoverInterruptedRun(ingBankCode, { acknowledgeUnknownOutcome: true });
  if (result.kind === 'recovered') io.out('Recovered. Authentication is halted; run reset-auth before the next read.');
  else if (result.kind === 'notNeeded') io.out('Nothing to recover.');
  else return report(io, result, notRecovered);
  return 0;
}

function describeSegments(segments: readonly SegmentSummary[]): string {
  return segments
    .map(({ id, nr, ref, codes }) => {
      const reference = ref === undefined ? '' : `→${ref}`;
      const answers = codes === undefined || codes.length === 0 ? '' : ` [${codes.map((code) => String(code).padStart(4, '0')).join(',')}]`;
      return `${id}:${nr ?? '?'}${reference}${answers}`;
    })
    .join(' ');
}

function flag(value: boolean): string {
  return value ? 'ok' : 'mismatch';
}

function referenceFlag(reference: HeaderSummary['reference']): string {
  if (reference === 'absent') return 'absent';
  const failed = (['messageNumber', 'dialog'] as const).filter((check) => !reference[check]);
  return failed.length === 0 ? 'ok' : `mismatch(${failed.join(',')})`;
}

function isFrameEvent(event: DiagnosticEvent): event is FrameSummary | Mt535FrameSummary {
  return event.kind === 'mt940Frame' || event.kind === 'mt942Frame' || event.kind === 'mt535Frame';
}

export function describeDiagnostic(event: DiagnosticEvent): string {
  if (event.kind === 'failure') return `failed check: ${event.detail}`;
  if (event.kind === 'stage') return `failed stage: ${event.phase} ${event.source}`;
  if (event.kind === 'mt535Frame')
    return `mt535 line=${event.line} of=${event.lines} expected=${event.expected} kind=${event.found} previous=${event.previous} endings=${event.endings}`;
  if (isFrameEvent(event))
    return `${frameLabels[event.kind]} statement=${event.statement} line=${event.line} of=${event.lines} expected=${event.expected} kind=${event.found} previous=${event.previous} endings=${event.endings}`;
  if (event.kind === 'account')
    return `account type=${event.type} typeRule=${event.typeRule} iban=${event.iban} currency=${event.currency} bank=${event.bank} national=${event.national} orders=${event.orders}`;
  const { index, sent, reply, header } = event;
  const unusable = event.transport ? replyFailures[event.transport] : reply.length === 0 ? '(undecodable)' : undefined;
  const flags = `messageNumber=${flag(header.messageNumber)} dialog=${flag(header.dialog)} reference=${referenceFlag(header.reference)}`;
  return `#${index} sent ${describeSegments(sent)} | reply ${unusable ?? describeSegments(reply)} | header ${unusable ? 'unavailable' : flags}`;
}

async function prepareJob(io: LiveCheckIo, command: LiveCommand, config: LiveConfig): Promise<Job | number> {
  if (command.kind === 'read') return (store) => readPeriod(io, command, config, store);
  if (command.kind === 'accounts') return (store) => listConfigured(io, config, store);
  if (command.kind === 'depot') return (store, depots) => readDepots(io, command, config, store, depots);
  if (command.kind !== 'import') return (store) => maintain(io, command, store);
  const text = await readImportFile(resolve(io.cwd, command.file));
  if (text === undefined) return refuse(io, setupMessages.importFileUnreadable);
  const file = parseBookingsFile(text);
  return file === undefined ? refuseImport(io, 'importInvalid') : (store) => importFile(io, file, store);
}

export async function runLiveCheck(io: LiveCheckIo): Promise<number> {
  const command = parseCommand(io.args);
  if (command === undefined) return refuse(io, setupMessages.usage);
  if (command.kind === 'read' && !checkWindow(command.from, command.to, io.clock())) return refuse(io, setupMessages.windowInvalid);
  const config = readLiveConfig(io.env, {
    requireAccounts: command.kind !== 'accounts' && command.kind !== 'depot',
    requireDepots: command.kind === 'depot',
  });
  if (typeof config === 'string') return refuse(io, setupMessages[config]);
  const settings = await readStoreSettings(io.env);
  if (typeof settings === 'string') return refuse(io, setupMessages[settings]);
  if (needsTerminal(command) && !isInteractive(io)) return refuse(io, notInteractive(command.kind));
  const job = await prepareJob(io, command, config);
  if (typeof job === 'number') return job;
  const code = await withAccountStore(settings, config.accounts, config.depots, job, {
    clock: { now: () => io.clock().getTime(), sleep: io.sleep },
    onWaiting: () => io.err(`${waitingForDatabase}\n`),
  });
  return code === 'databaseUnavailable' ? refuse(io, setupMessages.databaseUnavailable) : code;
}
