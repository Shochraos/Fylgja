import type { Mt535Rule } from './mt535-statement';

export type FailurePhase = 'synchronization' | 'discovery' | 'statement' | 'balance' | 'depot';
export type StageSource =
  | 'mt940Frame'
  | 'mt940Entry'
  | 'mt940Statement'
  | 'mt940Date'
  | 'mt940Token'
  | 'mt940Other'
  | 'mt942Frame'
  | 'mt942Statement'
  | 'mt942Field'
  | 'mt942Other'
  | 'camt'
  | 'camtPending'
  | 'library'
  | 'reader';
export type FailureOrigin = 'library' | 'reader';
export type FrameRule = 'reference' | 'account' | 'sequence' | 'opening' | 'closing' | 'floor' | 'terminator' | 'end';
export type FrameKind = 'mt940Frame' | 'mt942Frame';
export type FrameLine = 'blank' | 'dash' | 'dashText' | 'colonText' | 'text' | 'none' | `:${string}:`;
export type FrameEndings = 'crlf' | 'lf' | 'cr' | 'mixed' | 'none';
type Unknown = 'unknown';
export interface FrameSummary {
  readonly kind: FrameKind;
  readonly statement: number | Unknown;
  readonly line: number | Unknown;
  readonly lines: number | Unknown;
  readonly expected: FrameRule | Unknown;
  readonly found: FrameLine | Unknown;
  readonly previous: FrameLine | Unknown;
  readonly endings: FrameEndings | Unknown;
}

export interface Mt535FrameSummary {
  readonly kind: 'mt535Frame';
  readonly line: number | Unknown;
  readonly lines: number | Unknown;
  readonly expected: Mt535Rule | Unknown;
  readonly found: FrameLine | Unknown;
  readonly previous: FrameLine | Unknown;
  readonly endings: FrameEndings | Unknown;
}

const mt940Failure = 'MT940 statement parsing failed';
const camtFailure = 'CAMT statement parsing failed';
const mt942Failure = 'MT942 statement parsing failed';
const camtPendingFailure = 'CAMT pending parsing failed';
const tokenPrefix = 'Expected ';
const statementParseFailures: ReadonlySet<string> = new Set([mt940Failure, mt942Failure, camtFailure, camtPendingFailure]);
const mt940Causes = new Map<string, StageSource>([
  ['Invalid MT940 statement frame', 'mt940Frame'],
  ['Unexpected MT940 statement field', 'mt940Frame'],
  ['Incomplete MT940 entry', 'mt940Entry'],
  ['Incomplete MT940 statement', 'mt940Statement'],
  ['MT940 transaction has no statement', 'mt940Statement'],
  ['Invalid MT940 date', 'mt940Date'],
]);

const mt942Causes = new Map<string, StageSource>([
  ['Invalid MT942 statement frame', 'mt942Frame'],
  ['Unexpected MT942 statement field', 'mt942Frame'],
  ['Incomplete MT942 statement', 'mt942Statement'],
  ['Invalid MT942 field', 'mt942Field'],
]);

function mt942Source(cause: unknown): StageSource {
  return (cause instanceof Error && mt942Causes.get(cause.message)) || 'mt942Other';
}

function mt940Source(cause: unknown): StageSource {
  if (!(cause instanceof Error)) return 'mt940Other';
  const known = mt940Causes.get(cause.message);
  if (known) return known;
  return cause.message.startsWith(tokenPrefix) ? 'mt940Token' : 'mt940Other';
}

export function isStatementParseFailure(error: unknown): boolean {
  return error instanceof Error && statementParseFailures.has(error.message);
}

export function failureSource(error: unknown, origin: FailureOrigin): StageSource {
  if (origin === 'reader') return 'reader';
  if (!(error instanceof Error)) return 'library';
  if (error.message === camtFailure) return 'camt';
  if (error.message === camtPendingFailure) return 'camtPending';
  if (error.message === mt942Failure) return mt942Source(error.cause);
  return error.message === mt940Failure ? mt940Source(error.cause) : 'library';
}

const frameRules: Readonly<Record<FrameKind, ReadonlySet<string>>> = {
  mt940Frame: new Set<FrameRule>(['reference', 'account', 'sequence', 'opening', 'closing', 'terminator', 'end']),
  mt942Frame: new Set<FrameRule>(['reference', 'account', 'sequence', 'floor', 'terminator', 'end']),
};
const mt535RuleNames: Readonly<Record<Mt535Rule, true>> = {
  genl: true,
  sequence: true,
  page: true,
  safekeeping: true,
  date: true,
  holding: true,
  quantity: true,
  price: true,
  value: true,
  total: true,
  text: true,
  end: true,
};
const mt535Rules: ReadonlySet<string> = new Set(Object.keys(mt535RuleNames));
const frameLines: ReadonlySet<string> = new Set(['blank', 'dash', 'dashText', 'colonText', 'text', 'none']);
const frameEndings: ReadonlySet<string> = new Set<FrameEndings>(['crlf', 'lf', 'cr', 'mixed', 'none']);
const frameTag = /^:\d\d[A-Z]?:$/;

function property(value: unknown, key: string): unknown {
  try {
    return typeof value === 'object' && value !== null ? Reflect.get(value, key) : undefined;
  } catch {
    return undefined;
  }
}

function position(value: unknown, lowest = 1): number | Unknown {
  return typeof value === 'number' && Number.isInteger(value) && value >= lowest && value <= 100000 ? value : 'unknown';
}

function label<T extends string>(value: unknown, allowed: (text: string) => boolean): T | Unknown {
  return typeof value === 'string' && allowed(value) ? (value as T) : 'unknown';
}

function lineLabel(value: unknown): FrameLine | Unknown {
  return label<FrameLine>(value, (text) => frameLines.has(text) || frameTag.test(text));
}

export function frameSummary(error: unknown, kind: FrameKind = 'mt940Frame'): FrameSummary {
  const frame = property(property(error, 'cause'), 'frame');
  const rules = frameRules[kind];
  return Object.freeze({
    kind,
    statement: position(property(frame, 'statement')),
    line: position(property(frame, 'line')),
    lines: position(property(frame, 'lines'), 0),
    expected: label<FrameRule>(property(frame, 'expected'), (text) => rules.has(text)),
    found: lineLabel(property(frame, 'kind')),
    previous: lineLabel(property(frame, 'previous')),
    endings: label<FrameEndings>(property(frame, 'endings'), (text) => frameEndings.has(text)),
  });
}

export function mt535FrameSummary(frame: unknown): Mt535FrameSummary {
  return Object.freeze({
    kind: 'mt535Frame',
    line: position(property(frame, 'line'), 0),
    lines: position(property(frame, 'lines'), 0),
    expected: label<Mt535Rule>(property(frame, 'expected'), (text) => mt535Rules.has(text)),
    found: lineLabel(property(frame, 'found')),
    previous: lineLabel(property(frame, 'previous')),
    endings: label<FrameEndings>(property(frame, 'endings'), (text) => frameEndings.has(text)),
  });
}
