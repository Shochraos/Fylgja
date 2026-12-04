import type { Segment } from 'lib-fints';
import { Message } from 'lib-fints';
import { isRecord, isUnknownArray, type MismatchDetail } from './checks';
import type { FailurePhase, FrameSummary, Mt535FrameSummary, StageSource } from './failure-stage';
import type { AccountSummary } from './ing-account-match';
import type { FailureReason } from './types';

export interface SegmentSummary {
  readonly id: string;
  readonly nr: number | null;
  readonly ref?: number;
  readonly codes?: readonly number[];
}

export interface ReferenceSummary {
  readonly messageNumber: boolean;
  readonly dialog: boolean;
}

export interface HeaderSummary {
  readonly messageNumber: boolean;
  readonly dialog: boolean;
  readonly reference: 'absent' | ReferenceSummary;
}

export type DiagnosticEvent =
  | {
      readonly kind: 'exchange';
      readonly index: number;
      readonly sent: readonly SegmentSummary[];
      readonly reply: readonly SegmentSummary[];
      readonly header: HeaderSummary;
      readonly transport?: 'unreadable' | 'failed';
    }
  | AccountSummary
  | { readonly kind: 'failure'; readonly reason: FailureReason; readonly detail: MismatchDetail }
  | { readonly kind: 'stage'; readonly phase: FailurePhase; readonly source: StageSource }
  | FrameSummary
  | Mt535FrameSummary;

export type Diagnostics = (event: DiagnosticEvent) => void;

export type SentHeader = { readonly msgNr: number; readonly dialogId: string; readonly initializes: boolean };

function isFeedbackAnswer(answer: unknown): answer is { code: number; params?: unknown } {
  return isRecord(answer) && typeof answer.code === 'number' && Number.isInteger(answer.code);
}

export function feedbackAnswers(segment: unknown) {
  if (!isRecord(segment) || !isUnknownArray(segment.answers)) return { answers: [], malformed: true };
  const answers = segment.answers.filter(isFeedbackAnswer);
  return { answers, malformed: answers.length !== segment.answers.length };
}

function boundedInteger(value: unknown, min: number, max: number): number | undefined {
  return typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max ? value : undefined;
}

function wireId(segment: Segment): unknown {
  const fields: unknown = segment;
  return isRecord(fields) && fields.originalId !== undefined ? fields.originalId : segment.header.segId;
}

function summarizeSegment(segment: Segment): SegmentSummary {
  const { header } = segment;
  const original = wireId(segment);
  const id = typeof original === 'string' && /^H[IKN][A-Z]{3}S?$/.test(original) ? original : '?';
  const ref = boundedInteger(header.refSegNr, 1, 999);
  const codes = feedbackAnswers(segment).answers.flatMap((answer) => boundedInteger(answer.code, 0, 9999) ?? []);
  return Object.freeze({
    id,
    nr: boundedInteger(header.segNr, 1, 999) ?? null,
    ...(ref === undefined ? {} : { ref }),
    ...(id === 'HIRMG' || id === 'HIRMS' ? { codes: Object.freeze(codes) } : {}),
  });
}

function encryptionEnvelope(wire: string): { index: number; wrappers: Segment[] } | undefined {
  let segments: Segment[];
  try {
    segments = Message.decode(wire, 'HNVSD').segments;
  } catch {
    return undefined;
  }
  const index = segments.findIndex((segment) => segment.header.segId === 'HNVSK');
  const data = segments.findIndex((segment) => wireId(segment) === 'HNVSD');
  return index !== -1 && data === index + 1 ? { index, wrappers: segments.slice(index, data + 1) } : undefined;
}

export function summarizeMessage(message: Message, wire?: string): readonly SegmentSummary[] {
  const segments = [...message.segments];
  const envelope = wire === undefined ? undefined : encryptionEnvelope(wire);
  if (envelope) segments.splice(envelope.index, 0, ...envelope.wrappers);
  return Object.freeze(segments.map(summarizeSegment));
}

const unmatchedReference: ReferenceSummary = Object.freeze({ messageNumber: false, dialog: false });

export function referencesDialog(reference: unknown, sent: SentHeader, received: unknown): boolean {
  return reference === sent.dialogId || (sent.initializes && sent.dialogId === '0' && reference === received);
}

function summarizeReference(refMsg: unknown, sent: SentHeader, dialogId: unknown): ReferenceSummary {
  if (!isRecord(refMsg)) return unmatchedReference;
  return Object.freeze({
    messageNumber: refMsg.msgNr === sent.msgNr,
    dialog: referencesDialog(refMsg.dialogId, sent, dialogId),
  });
}

function summarizeHeader(reply: Message | undefined, sent: SentHeader): HeaderSummary {
  const first = reply?.segments[0];
  const header: unknown = first?.header.segId === 'HNHBK' ? first : undefined;
  if (!isRecord(header)) return Object.freeze({ messageNumber: false, dialog: false, reference: unmatchedReference });
  const { msgNr, dialogId, refMsg } = header;
  return Object.freeze({
    messageNumber: msgNr === sent.msgNr,
    dialog: sent.dialogId === '0' || dialogId === sent.dialogId,
    reference: refMsg === undefined ? 'absent' : summarizeReference(refMsg, sent, dialogId),
  });
}

export function exchangeEvent(
  index: number,
  sent: SentHeader & { message: Message; wire: string },
  reply?: { message: Message; wire: string },
  transport?: 'unreadable' | 'failed',
): DiagnosticEvent {
  return Object.freeze({
    kind: 'exchange',
    index,
    sent: summarizeMessage(sent.message, sent.wire),
    reply: reply ? summarizeMessage(reply.message, reply.wire) : Object.freeze([]),
    header: summarizeHeader(reply?.message, sent),
    ...(transport === undefined ? {} : { transport }),
  });
}

export function report(diagnostics: Diagnostics | undefined, event: () => DiagnosticEvent) {
  if (!diagnostics) return;
  try {
    diagnostics(event());
  } catch {}
}
