export type FailurePhase = 'synchronization' | 'discovery' | 'statement' | 'balance';
export type StageSource =
  | 'mt940Frame'
  | 'mt940Entry'
  | 'mt940Statement'
  | 'mt940Date'
  | 'mt940Token'
  | 'mt940Other'
  | 'camt'
  | 'library'
  | 'reader';
export type FailureOrigin = 'library' | 'reader';

const mt940Failure = 'MT940 statement parsing failed';
const camtFailure = 'CAMT statement parsing failed';
const tokenPrefix = 'Expected ';
const mt940Causes = new Map<string, StageSource>([
  ['Invalid MT940 statement frame', 'mt940Frame'],
  ['Unexpected MT940 statement field', 'mt940Frame'],
  ['Incomplete MT940 entry', 'mt940Entry'],
  ['Incomplete MT940 statement', 'mt940Statement'],
  ['MT940 transaction has no statement', 'mt940Statement'],
  ['Invalid MT940 date', 'mt940Date'],
]);

function mt940Source(cause: unknown): StageSource {
  if (!(cause instanceof Error)) return 'mt940Other';
  const known = mt940Causes.get(cause.message);
  if (known) return known;
  return cause.message.startsWith(tokenPrefix) ? 'mt940Token' : 'mt940Other';
}

export function failureSource(error: unknown, origin: FailureOrigin): StageSource {
  if (origin === 'reader') return 'reader';
  if (!(error instanceof Error)) return 'library';
  if (error.message === camtFailure) return 'camt';
  return error.message === mt940Failure ? mt940Source(error.cause) : 'library';
}
