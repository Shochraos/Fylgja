import type { DepotSyncResult } from '../banking/depot-sync';
import type { DiagnosticEvent, FrameSummary, HeaderSummary, Mt535FrameSummary, SegmentSummary } from '../banking/fints/ing-reader';
import type { LoginSyncResult } from '../banking/login-sync';

const noExchange = 'No messages were exchanged with ING.';
const replyFailures = { unreadable: '(unreadable body)', failed: '(no usable FinTS reply)' } as const;
const frameLabels = { mt940Frame: 'mt940', mt942Frame: 'mt942' } as const;
const rejectedDepotReasons: ReadonlySet<string> = new Set(['depotInvalid', 'depotIncomplete']);
const stagedReasons: ReadonlySet<string> = new Set(['unexpectedError', 'statementUnreadable']);

function isFrameEvent(event: DiagnosticEvent): event is FrameSummary | Mt535FrameSummary {
  return event.kind === 'mt940Frame' || event.kind === 'mt942Frame' || event.kind === 'mt535Frame';
}

function resultReasons(result: LoginSyncResult | DepotSyncResult): readonly string[] {
  if (result.kind !== 'synced') return 'reason' in result ? [result.reason] : [];
  const outcomes = 'accounts' in result ? result.accounts : result.depots;
  return outcomes.flatMap((outcome) => ('reason' in outcome.result ? [outcome.result.reason] : []));
}

function tracedEvents(events: readonly DiagnosticEvent[], reasons: readonly string[]): readonly DiagnosticEvent[] {
  if (reasons.some((reason) => stagedReasons.has(reason))) return events;
  const depotRejected = reasons.some((reason) => rejectedDepotReasons.has(reason));
  return events.filter((event) => event.kind !== 'stage' && (!isFrameEvent(event) || (depotRejected && event.kind === 'mt535Frame')));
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

export function diagnosticTrace(events: readonly DiagnosticEvent[], result: LoginSyncResult | DepotSyncResult): readonly string[] {
  return describeTrace(tracedEvents(events, resultReasons(result)));
}
