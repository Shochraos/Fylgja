import { expect, spyOn, test } from 'bun:test';
import { Dialog, FinTSClient, FinTSConfig, Message } from 'lib-fints';
import type { FrameEndings, FrameLine, FrameRule, FrameSummary } from '../../src/banking/fints/failure-stage';
import type { IngScenario } from '../../src/banking/fints/fake-ing-bank';
import { fakeIng, fakeIngBank, fakeNow, fakeWindow, privateCanary } from '../../src/banking/fints/fake-ing-bank';
import type { DiagnosticEvent } from '../../src/banking/fints/ing-reader';
import { createIngReader } from '../../src/banking/fints/ing-reader';
import { everyObjectFrozen, type Format, frameEvents, json, readWith, stageEvents, trace, type Wrap } from '../fixtures/reader-trace';

const unexpectedStatement = { kind: 'incomplete', reason: 'unexpectedError' } as const;
const unreadableStatement = { kind: 'incomplete', reason: 'statementUnreadable' } as const;
const unexpectedSetup = { kind: 'failed', authRejected: false, reason: 'unexpectedError' } as const;

const frameEvent = (
  statement: number,
  line: number,
  lines: number,
  expected: FrameRule,
  found: FrameLine,
  previous: FrameLine,
  endings: FrameEndings = 'crlf',
): FrameSummary => ({ kind: 'mt940Frame', statement, line, lines, expected, found, previous, endings });
const pendingFrameEvent = (...fields: Parameters<typeof frameEvent>): FrameSummary => ({ ...frameEvent(...fields), kind: 'mt942Frame' });

const editFirstStatement =
  (change: (payload: string) => string): Wrap =>
  (exchange) =>
  async (url, wire) => {
    const reply = await exchange(url, wire);
    const prefix = /'HIKAZ:[^+]+\+@(\d+)@/.exec(reply);
    if (!prefix || wire.includes('PAGE?+2')) return reply;
    const start = prefix.index + prefix[0].length;
    const end = start + Number(prefix[1]);
    const payload = change(reply.slice(start, end));
    if (payload === reply.slice(start, end)) throw new Error('Fixture statement edit did not change data');
    const head = reply.slice(0, start - `@${prefix[1]}@`.length);
    const edited = `${head}@${payload.length}@${payload}${reply.slice(end)}`;
    return edited.replace(/^(HNHBK:1:3\+)\d{12}/, `$1${String(edited.length).padStart(12, '0')}`);
  };
const withCanary = (payload: string) => payload.replace('Fixture merchant', privateCanary);

test.each([
  [
    'a stray field',
    'mt940',
    'initial',
    editFirstStatement((p) => p.replace(':62M:', `:67:${privateCanary}\r\n:62M:`)),
    'mt940Frame',
    [frameEvent(1, 11, 13, 'closing', ':67:', 'text')],
  ],
  [
    'a statement number with text',
    'mt940',
    'initial',
    editFirstStatement((p) => p.replace(':28C:00001/1', `:28C:00001/1${privateCanary}`)),
    'mt940Frame',
    [frameEvent(1, 4, 12, 'sequence', ':28C:', ':25:')],
  ],
  [
    'line feeds only',
    'mt940',
    'initial',
    editFirstStatement((p) => withCanary(p.replaceAll('\r\n', '\n'))),
    'mt940Frame',
    [frameEvent(1, 1, 1, 'reference', 'text', 'none', 'lf')],
  ],
  [
    'a text line after the terminator',
    'mt940',
    'initial',
    editFirstStatement((p) => p.replace(/\r\n-\r\n/, `\r\n-\r\n${privateCanary}\r\n`)),
    'mt940Frame',
    [frameEvent(2, 13, 13, 'reference', 'text', 'dash')],
  ],
  [
    'an entry the tokenizer cannot fully read',
    'mt940',
    'initial',
    editFirstStatement((p) => p.replace('NMSCNONREF', `NMSCNONREF/${privateCanary}`)),
    'mt940Entry',
    [],
  ],
  [
    'an impossible value date',
    'mt940',
    'initial',
    editFirstStatement((p) => withCanary(p.replace(':61:260107', ':61:260231'))),
    'mt940Date',
    [],
  ],
  [
    'a missing credit/debit mark',
    'mt940',
    'initial',
    editFirstStatement((p) => withCanary(p.replace('0106D12,34', '0106X12,34'))),
    'mt940Token',
    [],
  ],
  ['a malformed continuation', 'mt940', 'malformed', undefined, 'mt940Frame', [frameEvent(1, 5, 12, 'opening', ':67:', ':28C:')]],
  ['a malformed continuation', 'camt', 'malformed', undefined, 'camt', []],
  ['a damaged pending frame', 'mt940', 'pending-frame', undefined, 'mt942Frame', [pendingFrameEvent(1, 12, 11, 'end', 'none', ':90C:')]],
  ['a damaged pending frame', 'camt', 'pending-frame', undefined, 'camtPending', []],
  ['a bad pending date', 'mt940', 'pending-bad-date', undefined, 'mt942Other', []],
  ['a bad pending date', 'camt', 'pending-bad-date', undefined, 'camtPending', []],
  ['a pending sum the library refuses', 'camt', 'pending-sum', undefined, 'camtPending', []],
] as const)('names the statement stage after %s (%s) without its text', async (_name, format, scenario, wrap, source, frames) => {
  const plain = await readWith(scenario, format, undefined, wrap);
  const { result, events } = await trace(scenario, format, wrap);
  expect(result).toEqual(unreadableStatement);
  expect(json(result)).toBe(json(plain.result));
  expect(events.slice(-1 - frames.length)).toEqual([{ kind: 'stage', phase: 'statement', source }, ...frames]);
  expect(stageEvents(events)).toHaveLength(1);
  expect(frameEvents(events)).toEqual([...frames]);
  expect(events.every(everyObjectFrozen)).toBe(true);
  const text = JSON.stringify(events);
  for (const secret of [privateCanary, 'Expected', 'MT940', 'MT942', 'CAMT', 'position', 'Fixture pending', 'Invalid', 'Unexpected']) {
    expect(text).not.toContain(secret);
  }
});

test.each([
  ['mt940', 'pending-wrong-account', 'statementAccountMismatch'],
  ['camt', 'pending-wrong-account', 'statementAccountMismatch'],
  ['mt940', 'pending-sum', 'pendingIncomplete'],
] as const)('%s: a pending list the reader refuses after %s traces no stage', async (format: Format, scenario, reason) => {
  const { result, events } = await trace(scenario, format);
  expect(result).toEqual({ kind: 'incomplete', reason });
  expect(stageEvents(events)).toEqual([]);
  expect(JSON.stringify(events)).not.toContain(privateCanary);
});

function spied(spy: { mockRestore(): void }, scenario: IngScenario = 'initial') {
  return trace(scenario).finally(() => spy.mockRestore());
}

async function withClock(failingCall: number, thrown: unknown) {
  let calls = 0;
  const clock = () => {
    if (++calls === failingCall) throw thrown;
    return fakeNow();
  };
  const events: DiagnosticEvent[] = [];
  const result = await createIngReader(fakeIng, fakeIngBank('initial').exchange, clock, (event) => {
    events.push(event);
  })(fakeWindow);
  return { result, events };
}

async function withThrowingSdkHelper(
  helper: 'isAccountTransactionSupported' | 'matchBankAccount',
  scenario: IngScenario,
  armAfterExchange: number,
  thrown: unknown = new Error(privateCanary),
) {
  const original: (...parameters: never[]) => unknown = FinTSConfig.prototype[helper];
  let armed = armAfterExchange === 0;
  let throws = 0;
  const spy = spyOn(FinTSConfig.prototype, helper).mockImplementation(function (this: FinTSConfig, ...parameters: unknown[]) {
    if (!armed) return Reflect.apply(original, this, parameters);
    throws++;
    throw thrown;
  } as never);
  let exchanges = 0;
  const arm: Wrap = (exchange) => async (url, wire) => {
    const reply = await exchange(url, wire);
    if (++exchanges === armAfterExchange) armed = true;
    return reply;
  };
  try {
    const traced = await trace(scenario, 'mt940', arm);
    expect(throws).toBeGreaterThan(0);
    return traced;
  } finally {
    spy.mockRestore();
  }
}

async function withThrowingLookup(segmentId: string) {
  const original = Message.prototype.findAllSegments;
  let throws = 0;
  const spy = spyOn(Message.prototype, 'findAllSegments').mockImplementation(function (this: Message, id: string) {
    if (id !== segmentId || throws > 0) return original.call(this, id);
    throws++;
    throw new Error(privateCanary);
  } as never);
  try {
    const traced = await trace('initial');
    expect(throws).toBe(1);
    return traced;
  } finally {
    spy.mockRestore();
  }
}

const shared = new Error(privateCanary);

test.each([
  [
    'a library failure in the synchronization',
    () => spied(spyOn(FinTSClient.prototype, 'synchronize').mockRejectedValue(new Error(privateCanary))),
    unexpectedSetup,
    'synchronization',
    'library',
    undefined,
  ],
  [
    'a library failure in the discovery',
    () => {
      const start = Dialog.prototype.start;
      let calls = 0;
      const spy = spyOn(Dialog.prototype, 'start').mockImplementation(function (this: Dialog) {
        return ++calls === 2 ? Promise.reject(new Error(privateCanary)) : start.call(this);
      });
      return spied(spy, 'sepa-iban-only');
    },
    unexpectedSetup,
    'discovery',
    'library',
    undefined,
  ],
  [
    'a library failure in the balance',
    () => spied(spyOn(FinTSClient.prototype, 'getAccountBalance').mockRejectedValue(new Error(privateCanary))),
    unexpectedSetup,
    'balance',
    'library',
    undefined,
  ],
  [
    'a statement parse failure outside the statement',
    () => spied(spyOn(FinTSClient.prototype, 'getAccountBalance').mockRejectedValue(new Error('MT940 statement parsing failed'))),
    unexpectedSetup,
    'balance',
    'mt940Other',
    undefined,
  ],
  [
    'a reader failure at the first clock call',
    () => withClock(1, new Error(privateCanary)),
    unexpectedSetup,
    'synchronization',
    'reader',
    undefined,
  ],
  [
    'a reader failure at the second clock call',
    () => withClock(2, new Error(privateCanary)),
    unexpectedSetup,
    'balance',
    'reader',
    undefined,
  ],
  [
    'a throwing SDK helper during account selection',
    () => withThrowingSdkHelper('isAccountTransactionSupported', 'initial', 2),
    unexpectedSetup,
    'synchronization',
    'library',
    ['HKSYN', 'HKEND'],
  ],
  [
    'a throwing SDK helper inside the statement order check',
    () => withThrowingSdkHelper('isAccountTransactionSupported', 'type-absent', 3),
    unexpectedStatement,
    'statement',
    'library',
    ['HKSYN', 'HKEND', 'HKIDN'],
  ],
  [
    'a primitive thrown by an SDK helper',
    () => withThrowingSdkHelper('isAccountTransactionSupported', 'initial', 2, privateCanary),
    unexpectedSetup,
    'synchronization',
    'library',
    undefined,
  ],
  [
    'a throwing account lookup during discovery',
    () => withThrowingSdkHelper('matchBankAccount', 'sepa-iban-only', 5),
    unexpectedSetup,
    'discovery',
    'library',
    undefined,
  ],
  [
    'a throwing account lookup during the statement',
    () => withThrowingSdkHelper('matchBankAccount', 'sepa-refresh', 0),
    unexpectedStatement,
    'statement',
    'library',
    undefined,
  ],
  ['a throwing trailer lookup', () => withThrowingLookup('HNHBS'), unexpectedSetup, 'synchronization', 'library', []],
  [
    'a throwing statement lookup',
    () => withThrowingLookup('HIKAZ'),
    unexpectedStatement,
    'statement',
    'library',
    ['HKSYN', 'HKEND', 'HKIDN', 'HKKAZ'],
  ],
  [
    'an error object the library threw before',
    () => withThrowingSdkHelper('isAccountTransactionSupported', 'initial', 2, shared),
    unexpectedSetup,
    'synchronization',
    'library',
    undefined,
  ],
  ['the same error object thrown by the reader', () => withClock(1, shared), unexpectedSetup, 'synchronization', 'reader', undefined],
] as const)('names the stage and origin of %s without its text', async (_name, act, expected, phase, source, seen) => {
  const traced: { result: unknown; events: readonly DiagnosticEvent[]; seen?: readonly string[] } = await act();
  expect(traced.result).toEqual(expected);
  expect(stageEvents(traced.events)).toEqual([{ kind: 'stage', phase, source }]);
  if (seen) expect(traced.seen).toEqual([...seen]);
  expect(JSON.stringify(traced.events)).not.toContain(privateCanary);
});

const unknownFrame = {
  kind: 'mt940Frame',
  statement: 'unknown',
  line: 'unknown',
  lines: 'unknown',
  expected: 'unknown',
  found: 'unknown',
  previous: 'unknown',
  endings: 'unknown',
} as const;
const unknownPendingFrame = { ...unknownFrame, kind: 'mt942Frame' } as const;
const wrapped = (cause?: unknown) => new Error('MT940 statement parsing failed', cause === undefined ? undefined : { cause });
const wrappedPending = (cause?: unknown) => new Error('MT942 statement parsing failed', cause === undefined ? undefined : { cause });
const framed = (frame: unknown, message = 'Unexpected MT940 statement field') =>
  wrapped(Object.assign(new SyntaxError(message), { frame }));
const framedPending = (frame: unknown, message = 'Unexpected MT942 statement field') =>
  wrappedPending(Object.assign(new SyntaxError(message), { frame }));
const textFrame = {
  statement: privateCanary,
  line: privateCanary,
  lines: privateCanary,
  expected: privateCanary,
  kind: privateCanary,
  previous: privateCanary,
  endings: privateCanary,
};
const validFrame = { statement: 1, line: 1, lines: 1, expected: 'end', kind: 'none', previous: 'none', endings: 'none' };
const validSummary = {
  kind: 'mt940Frame',
  statement: 1,
  line: 1,
  lines: 1,
  expected: 'end',
  found: 'none',
  previous: 'none',
  endings: 'none',
} as const;
const throwingFields = new Proxy(
  {},
  {
    get: () => {
      throw new Error(privateCanary);
    },
  },
);
const throwingFrame = Object.defineProperty(new SyntaxError('Unexpected MT940 statement field'), 'frame', {
  get: () => {
    throw new Error(privateCanary);
  },
});
const pendingRule = (expected: string) => ({
  statement: 1,
  line: 6,
  lines: 11,
  expected,
  kind: ':13D:',
  previous: ':28C:',
  endings: 'crlf',
});
const pendingSummary = (expected: string) => ({
  kind: 'mt942Frame',
  statement: 1,
  line: 6,
  lines: 11,
  expected,
  found: ':13D:',
  previous: ':28C:',
  endings: 'crlf',
});

const library = 'library';
const reader = 'reader';
test.each([
  ['an MT942 frame cause', library, wrappedPending(new SyntaxError('Invalid MT942 statement frame')), 'mt942Frame', unknownPendingFrame],
  [
    'an unexpected MT942 field',
    library,
    wrappedPending(new SyntaxError('Unexpected MT942 statement field')),
    'mt942Frame',
    unknownPendingFrame,
  ],
  ['an incomplete MT942 statement', library, wrappedPending(new SyntaxError('Incomplete MT942 statement')), 'mt942Statement', undefined],
  ['an invalid MT942 field', library, wrappedPending(new SyntaxError('Invalid MT942 field')), 'mt942Field', undefined],
  ['an MT940 date cause in the MT942 wrapper', library, wrappedPending(new SyntaxError('Invalid MT940 date')), 'mt942Other', undefined],
  [
    'an MT940 entry cause in the MT942 wrapper',
    library,
    wrappedPending(new SyntaxError('Incomplete MT940 entry')),
    'mt942Other',
    undefined,
  ],
  [
    'an MT940 frame cause in the MT942 wrapper',
    library,
    wrappedPending(new SyntaxError('Invalid MT940 statement frame')),
    'mt942Other',
    undefined,
  ],
  [
    'a token cause in the MT942 wrapper',
    library,
    wrappedPending(new SyntaxError(`Expected Decimal token at position 7, after '${privateCanary}'...`)),
    'mt942Other',
    undefined,
  ],
  ['a near-miss MT942 cause', library, wrappedPending(new SyntaxError('Invalid MT942 statement frame ')), 'mt942Other', undefined],
  ['free text in the MT942 wrapper', library, wrappedPending(new SyntaxError(privateCanary)), 'mt942Other', undefined],
  ['the MT942 wrapper without a cause', library, wrappedPending(), 'mt942Other', undefined],
  ['the MT942 wrapper with a text cause', library, wrappedPending('Invalid MT942 statement frame'), 'mt942Other', undefined],
  ['an MT940 frame cause', library, wrapped(new SyntaxError('Invalid MT940 statement frame')), 'mt940Frame', unknownFrame],
  ['an unexpected MT940 field', library, wrapped(new SyntaxError('Unexpected MT940 statement field')), 'mt940Frame', unknownFrame],
  ['an incomplete MT940 entry', library, wrapped(new SyntaxError('Incomplete MT940 entry')), 'mt940Entry', undefined],
  ['an incomplete MT940 statement', library, wrapped(new SyntaxError('Incomplete MT940 statement')), 'mt940Statement', undefined],
  [
    'a transaction without a statement',
    library,
    wrapped(new SyntaxError('MT940 transaction has no statement')),
    'mt940Statement',
    undefined,
  ],
  ['an invalid MT940 date', library, wrapped(new SyntaxError('Invalid MT940 date')), 'mt940Date', undefined],
  [
    'a token cause',
    library,
    wrapped(new SyntaxError(`Expected Decimal token at position 7, after '${privateCanary}'...`)),
    'mt940Token',
    undefined,
  ],
  ['a bare token prefix', library, wrapped(new SyntaxError('Expected ')), 'mt940Token', undefined],
  ['a near-miss MT940 frame cause', library, wrapped(new SyntaxError('Invalid MT940 statement frame ')), 'mt940Other', undefined],
  ['a lower-case MT940 date cause', library, wrapped(new SyntaxError('invalid MT940 date')), 'mt940Other', undefined],
  ['a lower-case token cause', library, wrapped(new SyntaxError('expected Decimal token')), 'mt940Other', undefined],
  ['an indented token cause', library, wrapped(new SyntaxError(' Expected Decimal token')), 'mt940Other', undefined],
  ['free text in the MT940 wrapper', library, wrapped(new SyntaxError(privateCanary)), 'mt940Other', undefined],
  ['the MT940 wrapper without a cause', library, wrapped(), 'mt940Other', undefined],
  ['the MT940 wrapper with a text cause', library, wrapped('Invalid MT940 date'), 'mt940Other', undefined],
  ['the MT940 wrapper with a non-error cause', library, wrapped({ message: 'Invalid MT940 date' }), 'mt940Other', undefined],
  ['the CAMT wrapper', library, new Error('CAMT statement parsing failed'), 'camt', undefined],
  ['the CAMT pending wrapper', library, new Error('CAMT pending parsing failed'), 'camtPending', undefined],
  ['an unwrapped MT942 parser error', library, new SyntaxError('Invalid MT942 statement frame'), 'library', undefined],
  ['a near-miss pending wrapper', library, new Error('CAMT pending parsing failed.'), 'library', undefined],
  ['an unwrapped MT940 parser error', library, new SyntaxError('Invalid MT940 date'), 'library', undefined],
  ['an unwrapped token error', library, new SyntaxError('Expected Decimal token'), 'library', undefined],
  [
    'a near-miss wrapper',
    library,
    new Error('MT940 statement parsing failed.', { cause: new SyntaxError('Invalid MT940 date') }),
    'library',
    undefined,
  ],
  ['another library error', library, new Error(privateCanary), 'library', undefined],
  ['a thrown text', library, privateCanary, 'library', undefined],
  ['a forged frame with free text in every field', library, framed(textFrame), 'mt940Frame', unknownFrame],
  [
    'a forged frame with near-miss values',
    library,
    framed({
      statement: 0,
      line: 100001,
      lines: 1.5,
      expected: 'Closing',
      kind: `:86:${privateCanary}`,
      previous: ':86:\n',
      endings: 'crlf ',
    }),
    'mt940Frame',
    unknownFrame,
  ],
  [
    'a forged frame with numbers as text and labels with values',
    library,
    framed({ statement: '2', line: -1, lines: Number.NaN, expected: 'end ', kind: ':6:', previous: 'blank\n', endings: 'CRLF' }),
    'mt940Frame',
    unknownFrame,
  ],
  [
    'a forged frame with wrapped values',
    library,
    framed({ statement: [1], line: { valueOf: () => 1 }, lines: 2n, expected: ['end'], kind: [':20:'], previous: null }),
    'mt940Frame',
    unknownFrame,
  ],
  ['a frame that is no object', library, framed(privateCanary), 'mt940Frame', unknownFrame],
  ['a frame whose fields throw', library, framed(throwingFields), 'mt940Frame', unknownFrame],
  ['a cause whose frame throws', library, wrapped(throwingFrame), 'mt940Frame', unknownFrame],
  ['a forged MT942 frame', library, framedPending(textFrame, 'Invalid MT942 statement frame'), 'mt942Frame', unknownPendingFrame],
  [
    'a partly forged frame',
    library,
    framed({ ...textFrame, statement: 100000, line: 1, lines: 0, kind: ':62F:', previous: 'dashText', endings: 'mixed' }),
    'mt940Frame',
    { ...unknownFrame, statement: 100000, line: 1, lines: 0, found: ':62F:', previous: 'dashText', endings: 'mixed' },
  ],
  [
    'a frame of colon text lines',
    library,
    framed({ ...validFrame, kind: 'colonText', previous: 'colonText' }),
    'mt940Frame',
    { ...validSummary, found: 'colonText', previous: 'colonText' },
  ],
  ['a frame at line 0', library, framed({ ...validFrame, line: 0 }), 'mt940Frame', { ...validSummary, line: 'unknown' }],
  ['a frame of statement 0', library, framed({ ...validFrame, statement: 0 }), 'mt940Frame', { ...validSummary, statement: 'unknown' }],
  ['a frame of negative lines', library, framed({ ...validFrame, lines: -1 }), 'mt940Frame', { ...validSummary, lines: 'unknown' }],
  ['a frame of too many lines', library, framed({ ...validFrame, lines: 100001 }), 'mt940Frame', { ...validSummary, lines: 'unknown' }],
  [
    'an MT940 frame expecting the floor',
    library,
    framed(pendingRule('floor')),
    'mt940Frame',
    { ...pendingSummary('unknown'), kind: 'mt940Frame' },
  ],
  [
    'an MT940 frame expecting the opening',
    library,
    framed(pendingRule('opening')),
    'mt940Frame',
    { ...pendingSummary('opening'), kind: 'mt940Frame' },
  ],
  ['an MT942 frame expecting the floor', library, framedPending(pendingRule('floor')), 'mt942Frame', pendingSummary('floor')],
  ['an MT942 frame expecting the opening', library, framedPending(pendingRule('opening')), 'mt942Frame', pendingSummary('unknown')],
  ['an MT942 frame expecting the closing', library, framedPending(pendingRule('closing')), 'mt942Frame', pendingSummary('unknown')],
  ['an MT942 frame expecting the end', library, framedPending(pendingRule('end')), 'mt942Frame', pendingSummary('end')],
  ['an entry cause that carries a frame', library, framed(validFrame, 'Incomplete MT940 entry'), 'mt940Entry', undefined],
  ['a date cause that carries a frame', library, framed(validFrame, 'Invalid MT940 date'), 'mt940Date', undefined],
  ['a reader error', reader, new Error(privateCanary), 'reader', undefined],
  ['an MT940 wrapper from the reader', reader, wrapped(new SyntaxError('Invalid MT940 date')), 'reader', undefined],
  ['an MT942 wrapper from the reader', reader, wrappedPending(new SyntaxError('Invalid MT942 statement frame')), 'reader', undefined],
  ['a frame error from the reader', reader, framed(validFrame), 'reader', undefined],
] as const)('reports %s thrown by the %s as its stage source with frame labels only', async (_name, origin, error, source, frame) => {
  const { result, events } =
    origin === library
      ? await spied(spyOn(FinTSClient.prototype, 'getAccountStatements').mockRejectedValue(error))
      : await withClock(2, error);
  const phase = origin === library ? 'statement' : 'balance';
  const libraryResult = source === 'library' ? unexpectedStatement : unreadableStatement;
  expect(result).toEqual(origin === library ? libraryResult : unexpectedSetup);
  const frames: unknown[] = frame ? [frame] : [];
  expect(events.slice(-1 - frames.length) as unknown[]).toEqual([{ kind: 'stage', phase, source }, ...frames]);
  expect(stageEvents(events)).toHaveLength(1);
  expect(frameEvents(events) as unknown[]).toEqual(frames);
  expect(events.every(everyObjectFrozen)).toBe(true);
  expect(JSON.stringify(events)).not.toContain(privateCanary);
});
