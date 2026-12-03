import type { FinTSTransport } from 'lib-fints';
import type { AccountStore } from '../banking/account-store';
import { createIngReader, type DiagnosticEvent, type HeaderSummary, type SegmentSummary } from '../banking/fints/ing-reader';
import { type SyncResult, syncAccount } from '../banking/sync';
import { withAccountStore } from './account-database';
import { type HiddenTerminal, readHidden } from './prompt';
import { checkWindow, isInsideDirectory, type LiveCommand, type LiveConfig, loadConfig, parseCommand, setupMessages } from './settings';
import { readStoreSettings } from './store-settings';

export interface LiveCheckIo {
  readonly args: readonly string[];
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly home: string;
  readonly cwd: string;
  readonly repoRoot: string;
  readonly terminal: HiddenTerminal;
  readonly stdoutIsTty: boolean;
  readonly out: (line: string) => void;
  readonly err: (text: string) => void;
  readonly exchange: () => FinTSTransport;
  readonly clock: () => Date;
}

type Reported = { readonly kind: string; readonly reason?: string };

const notInteractive = 'live-check read needs an interactive terminal. It never reads a login from pipes, files or CI.';
const cancelled = 'Cancelled. Nothing was sent to ING.';
const noExchange = 'No messages were exchanged with ING.';
const replyFailures = { unreadable: '(unreadable body)', failed: '(no usable FinTS reply)' } as const;

const hints: Readonly<Record<string, string>> = {
  actionRequired: 'ING asked for approval. Nothing was submitted. Stop here.',
  authHalted: 'Login halted. Check your login in online banking, then run bun run live-check reset-auth with the same --dir.',
  deliveryFailed: 'Saving bookings failed. Nothing was saved and the checkpoint did not move.',
  busy: 'Another live check is using this account.',
  recoveryRequired: 'A previous run was interrupted. Run bun run live-check recover with the same --dir as this read.',
};
const unfinished = new Set(['incomplete', 'failed', 'ambiguous']);
const unfinishedRead = 'The read did not finish. Note the reason above.';
const notReset = 'Authentication was not reset. Note the reason above.';
const notRecovered = 'Recovery did not finish. Note the reason above.';

function refuse(io: LiveCheckIo, message: string): number {
  io.err(`${message}\n`);
  return 2;
}

function report(io: LiveCheckIo, result: Reported, unfinishedHint: string): number {
  io.out(result.reason === undefined ? result.kind : `${result.kind} (${result.reason})`);
  const hint = hints[result.kind] ?? (unfinished.has(result.kind) ? unfinishedHint : undefined);
  if (hint !== undefined) io.out(hint);
  return 1;
}

async function ask(io: LiveCheckIo, label: string): Promise<string | undefined> {
  try {
    return await readHidden(io.terminal, io.err, label);
  } catch {
    return undefined;
  }
}

function isInteractive(io: LiveCheckIo): boolean {
  return io.terminal.isTTY && io.stdoutIsTty && io.env.CI === undefined;
}

async function readPeriod(
  io: LiveCheckIo,
  command: Extract<LiveCommand, { kind: 'read' }>,
  config: LiveConfig,
  store: AccountStore,
): Promise<number> {
  const userId = await ask(io, 'ING username: ');
  const pin = userId === undefined ? undefined : await ask(io, 'ING PIN: ');
  if (userId === undefined || pin === undefined) return refuse(io, cancelled);
  const events: DiagnosticEvent[] = [];
  const reader = command.diagnose
    ? createIngReader({ ...config, userId, pin }, io.exchange(), io.clock, (event) => {
        events.push(event);
      })
    : createIngReader({ ...config, userId, pin }, io.exchange(), io.clock);
  const result: SyncResult = await syncAccount(store, { accountKey: config.accountKey, from: command.from, to: command.to }, reader);
  const code = result.kind === 'complete' ? reportComplete(io, command, result) : report(io, result, unfinishedRead);
  const unexpected = 'reason' in result && result.reason === 'unexpectedError';
  const traced = unexpected ? events : events.filter((event) => event.kind !== 'stage' && event.kind !== 'mt940Frame');
  if (command.diagnose) for (const line of describeTrace(traced)) io.out(line);
  return code;
}

function reportComplete(
  io: LiveCheckIo,
  command: Extract<LiveCommand, { kind: 'read' }>,
  result: Extract<SyncResult, { kind: 'complete' }>,
) {
  io.out(`complete: ${result.bookings.length} bookings from ${command.from} to ${command.to}, ${result.added} new.`);
  io.out('Saved to the database.');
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

async function maintain(
  io: LiveCheckIo,
  command: Exclude<LiveCommand, { kind: 'read' }>,
  config: LiveConfig,
  store: AccountStore,
): Promise<number> {
  if (command.kind === 'reset-auth') {
    const result = await store.resetAuth(config.accountKey);
    if (result.kind !== 'reset') return report(io, result, notReset);
    io.out('Authentication reset. The next read logs in again.');
    return 0;
  }
  const result = await store.recoverInterruptedRun(config.accountKey, { acknowledgeUnknownOutcome: true });
  if (result.kind === 'recovered') io.out('Recovered. Authentication is halted; run reset-auth with the same --dir before the next read.');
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

export function describeDiagnostic(event: DiagnosticEvent): string {
  if (event.kind === 'failure') return `failed check: ${event.detail}`;
  if (event.kind === 'stage') return `failed stage: ${event.phase} ${event.source}`;
  if (event.kind === 'mt940Frame')
    return `mt940 statement=${event.statement} line=${event.line} of=${event.lines} expected=${event.expected} kind=${event.found} previous=${event.previous} endings=${event.endings}`;
  if (event.kind === 'account')
    return `account type=${event.type} iban=${event.iban} currency=${event.currency} bank=${event.bank} national=${event.national} orders=${event.orders}`;
  const { index, sent, reply, header } = event;
  const unusable = event.transport ? replyFailures[event.transport] : reply.length === 0 ? '(undecodable)' : undefined;
  const flags = `messageNumber=${flag(header.messageNumber)} dialog=${flag(header.dialog)} reference=${referenceFlag(header.reference)}`;
  return `#${index} sent ${describeSegments(sent)} | reply ${unusable ?? describeSegments(reply)} | header ${unusable ? 'unavailable' : flags}`;
}

export async function runLiveCheck(io: LiveCheckIo): Promise<number> {
  if (io.args.includes('--dir=')) return refuse(io, setupMessages.directoryEmpty);
  const command = parseCommand(io.args, io.env, io.home, io.cwd);
  if (command === undefined) return refuse(io, setupMessages.usage);
  if (isInsideDirectory(command.dir, io.repoRoot)) return refuse(io, setupMessages.directoryInsideRepository);
  if (command.kind === 'read' && !checkWindow(command.from, command.to, io.clock())) return refuse(io, setupMessages.windowInvalid);
  const config = await loadConfig(command.dir);
  if (typeof config === 'string') return refuse(io, setupMessages[config]);
  const settings = await readStoreSettings(io.env);
  if (typeof settings === 'string') return refuse(io, setupMessages[settings]);
  if (command.kind === 'read' && !isInteractive(io)) return refuse(io, notInteractive);
  const code = await withAccountStore(settings, config, (store) =>
    command.kind === 'read' ? readPeriod(io, command, config, store) : maintain(io, command, config, store),
  );
  return code === 'databaseUnavailable' ? refuse(io, setupMessages.databaseUnavailable) : code;
}
