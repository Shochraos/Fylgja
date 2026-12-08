import { expect, spyOn, test } from 'bun:test';
import type { BankAccount, FinTSTransport, Segment } from 'lib-fints';
import { CustomerMessage, Dialog, FinTSClient, FinTSConfig, finTsAccountTypeToEnum, Message } from 'lib-fints';
import {
  type FailureOrigin,
  type FrameEndings,
  type FrameLine,
  type FrameRule,
  type FrameSummary,
  failureSource,
  frameSummary,
} from '../../src/banking/fints/failure-stage';
import type { IngScenario } from '../../src/banking/fints/fake-ing-bank';
import {
  fakeExtraAccounts,
  fakeIng,
  fakeIngBank,
  fakeNow,
  fakeWindow,
  foreignCurrency,
  lastDayWindow,
  otherBankCode,
  privateCanary,
} from '../../src/banking/fints/fake-ing-bank';
import type { AccountSummary, DiagnosticEvent, Diagnostics } from '../../src/banking/fints/ing-reader';
import { createIngReader, summarizeAccount, summarizeMessage } from '../../src/banking/fints/ing-reader';
import { createIngTransport, ingFinTsUrl } from '../../src/banking/fints/ing-transport';
import { businessOrderBundledIntoSynchronization, headerOf, orderInSynchronizationDialog } from '../fixtures/sync-dialog';

const scenarioNames = {
  initial: true,
  repeat: true,
  empty: true,
  'empty-period': true,
  'empty-period-booking': true,
  'empty-period-continued': true,
  'empty-period-balance': true,
  challenge: true,
  interrupted: true,
  malformed: true,
  rejected: true,
  'init-rejected': true,
  'login-refusal-undecodable': true,
  'init-garbage': true,
  'statement-undecodable': true,
  'login-rejected-with-zero-system-id': true,
  'init-rejected-with-zero-system-id': true,
  'uncorrelated-message-refusal': true,
  missing: true,
  'repeated-mark': true,
  uncorrelated: true,
  unclosed: true,
  'unclear-empty': true,
  'bad-amount': true,
  'bad-booking-date': true,
  'wrong-account': true,
  'wrong-balance': true,
  'stale-balance': true,
  'redirect-bpd': true,
  'early-close': true,
  'duplicate-report': true,
  'uncorrelated-auth': true,
  'wrong-message-ref': true,
  'literal-message-ref': true,
  'unrequested-system-id': true,
  'wrong-system-ref': true,
  'sepa-refresh': true,
  'sepa-conflict': true,
  'sepa-iban-only': true,
  'sepa-iban-absent': true,
  savings: true,
  'savings-without-orders': true,
  'fixed-deposit': true,
  'foreign-currency': true,
  'other-bank': true,
  'type-absent': true,
  'type-other': true,
  'type-absent-without-statements': true,
  'type-absent-without-balance': true,
  'type-absent-withdrawn': true,
  'checking-without-statements': true,
  'several-accounts': true,
  'no-pending': true,
  'pending-wrong-account': true,
  'pending-floor': true,
  'pending-sum': true,
  'pending-frame': true,
  'pending-bad-date': true,
} satisfies Record<IngScenario, true>;
const isScenario = (name: string): name is IngScenario => Object.hasOwn(scenarioNames, name);
const scenarios = Object.keys(scenarioNames).filter(isScenario);
const formatsFor = (scenario: IngScenario) => (scenario === 'duplicate-report' ? (['mt940'] as const) : (['mt940', 'camt'] as const));

const json = (value: unknown) => JSON.stringify(value, (_key, item: unknown) => (typeof item === 'bigint' ? `${item}n` : item));

async function run(
  scenario: IngScenario,
  format: 'mt940' | 'camt',
  diagnostics?: Diagnostics,
  wrap?: (exchange: FinTSTransport) => FinTSTransport,
) {
  const bank = fakeIngBank(scenario, format);
  const window = scenario === 'duplicate-report' ? lastDayWindow : fakeWindow;
  const exchange = wrap ? wrap(bank.exchange) : bank.exchange;
  const result = await createIngReader(fakeIng, exchange, fakeNow, diagnostics)(window);
  return { result, seen: bank.seen };
}

async function trace(scenario: IngScenario, format: 'mt940' | 'camt' = 'mt940', wrap?: (exchange: FinTSTransport) => FinTSTransport) {
  const events: DiagnosticEvent[] = [];
  const { result } = await run(
    scenario,
    format,
    (event) => {
      events.push(event);
    },
    wrap,
  );
  return { result, events };
}

const exchangeEvents = (events: readonly DiagnosticEvent[]) => events.flatMap((event) => (event.kind === 'exchange' ? [event] : []));

test('traces every exchange of a complete read with matching headers', async () => {
  const { result, events } = await trace('initial');
  expect(result.kind).toBe('complete');
  expect(events.length).toBeGreaterThan(0);
  expect(events.every((event) => event.kind === 'exchange' || event.kind === 'account')).toBe(true);
  const exchanges = exchangeEvents(events);
  expect(exchanges.map((event) => event.index)).toEqual(exchanges.map((_event, index) => index + 1));
  expect(exchanges[0]?.sent.map((segment) => segment.id)).toEqual(expect.arrayContaining(['HKIDN', 'HKVVB', 'HKSYN']));
  for (const event of exchanges) {
    expect(event.header).toEqual({ messageNumber: true, dialog: true, reference: { messageNumber: true, dialog: true } });
  }
  const general = exchanges.flatMap((event) => event.reply.filter((segment) => segment.id === 'HIRMG'));
  expect(general.some((segment) => segment.codes?.includes(20) || segment.codes?.includes(10))).toBe(true);
});

test('summarizes segment numbers, references and answer codes only for feedback segments', async () => {
  const { events } = await trace('initial');
  const exchanges = exchangeEvents(events);
  const statementReply = exchanges.find((event) => event.sent.some((segment) => segment.id === 'HKKAZ'));
  const order = statementReply?.sent.find((segment) => segment.id === 'HKKAZ');
  const ref = order?.nr;
  expect(ref).toBeNumber();
  if (typeof ref !== 'number') return;
  expect(statementReply?.reply).toContainEqual({ id: 'HIRMS', nr: 3, ref, codes: [3040] });
  expect(statementReply?.reply).toContainEqual({ id: 'HIKAZ', nr: 4, ref });
  expect(statementReply?.reply).toContainEqual({ id: 'HIRMG', nr: 2, codes: [10] });
  for (const event of exchanges) {
    for (const segment of [...event.sent, ...event.reply]) {
      expect(Object.hasOwn(segment, 'codes')).toBe(segment.id === 'HIRMG' || segment.id === 'HIRMS');
    }
  }
});

test.each([
  ['uncorrelated', { kind: 'incomplete', reason: 'replyUncorrelated' }, 'orderReplyReference'],
  ['wrong-message-ref', { kind: 'incomplete', reason: 'replyUncorrelated' }, 'messageReference'],
  ['uncorrelated-auth', { kind: 'incomplete', reason: 'replyUncorrelated' }, 'feedbackReference'],
  ['uncorrelated-message-refusal', { kind: 'failed', authRejected: false, reason: 'replyUncorrelated' }, 'feedbackReference'],
  ['unrequested-system-id', { kind: 'incomplete', reason: 'replyUncorrelated' }, 'synchronizationUnrequested'],
  ['wrong-system-ref', { kind: 'failed', authRejected: false, reason: 'replyUncorrelated' }, 'synchronizationReference'],
] as const)('names the failed correlation check for %s', async (scenario, expected, detail) => {
  const { result, events } = await trace(scenario);
  expect(result).toEqual(expected);
  expect(events.at(-1)).toEqual({ kind: 'failure', reason: 'replyUncorrelated', detail });
  expect(events.filter((event) => event.kind === 'failure')).toHaveLength(1);
});

test('marks the mismatched reference message in the exchange before the failure', async () => {
  const { events } = await trace('wrong-message-ref');
  const previous = events.at(-2);
  expect(previous?.kind).toBe('exchange');
  if (previous?.kind !== 'exchange') return;
  expect(previous.header).toEqual({ messageNumber: true, dialog: true, reference: { messageNumber: false, dialog: true } });
});

test('emits no failure event for a failure without a correlation detail', async () => {
  const { result, events } = await trace('missing');
  expect(result).toEqual({ kind: 'incomplete', reason: 'statementSequenceBroken' });
  expect(events.length).toBeGreaterThan(0);
  expect(events.every((event) => event.kind !== 'failure')).toBe(true);
});

test('returns the same results and exchanges with and without diagnostics for every scenario', async () => {
  for (const scenario of scenarios) {
    for (const format of formatsFor(scenario)) {
      const plain = await run(scenario, format);
      const traced = await run(scenario, format, () => undefined);
      expect(json(traced.result)).toBe(json(plain.result));
      expect(traced.seen).toEqual(plain.seen);
    }
  }
});

test('a throwing diagnostics callback never changes the result', async () => {
  for (const scenario of ['initial', 'uncorrelated'] as const) {
    const plain = await run(scenario, 'mt940');
    let calls = 0;
    const throwing = await run(scenario, 'mt940', () => {
      calls++;
      throw new Error(privateCanary);
    });
    expect(calls).toBeGreaterThan(0);
    expect(json(throwing.result)).toBe(json(plain.result));
    expect(throwing.seen).toEqual(plain.seen);
  }
});

test('diagnostic events never carry private data', async () => {
  const secrets = [
    fakeIng.pin,
    fakeIng.userId,
    fakeIng.iban,
    fakeIng.productId,
    privateCanary,
    'INGFAKE',
    'FAKE-ING-SYSTEM',
    '0000000042',
    '0000000043',
    '0000000044',
    fakeExtraAccounts.listed.iban,
    fakeExtraAccounts.discovered.iban,
    foreignCurrency,
    otherBankCode,
  ];
  let traced = 0;
  for (const scenario of scenarios) {
    for (const format of formatsFor(scenario)) {
      const { events } = await trace(scenario, format);
      traced += events.length;
      const text = JSON.stringify(events);
      for (const secret of secrets) {
        expect(text).not.toContain(secret);
      }
    }
  }
  expect(traced).toBeGreaterThan(scenarios.length);
});

const renameSegment =
  (from: string, to: string) =>
  (exchange: FinTSTransport): FinTSTransport =>
  async (url, wire) =>
    (await exchange(url, wire)).replace(`${from}:`, `${to}:`);

test('summarizes a reply segment ID outside the FinTS pattern as ?', async () => {
  const { events } = await trace('initial', 'mt940', renameSegment('HIKIM', 'HIxyz'));
  const replies = exchangeEvents(events).flatMap((event) => event.reply);
  expect(replies).toContainEqual({ id: '?', nr: 11 });
  expect(JSON.stringify(events)).not.toContain('HIxyz');
});

test('shows six-letter parameter segment IDs', async () => {
  const mt940 = exchangeEvents((await trace('initial')).events).flatMap((event) => event.reply.map((segment) => segment.id));
  expect(mt940).toEqual(expect.arrayContaining(['HIKAZS', 'HISALS', 'HIPINS']));
  expect(mt940).not.toContain('?');
  const camt = exchangeEvents((await trace('initial', 'camt')).events).flatMap((event) => event.reply.map((segment) => segment.id));
  expect(camt).toContain('HICAZS');
});

test.each(['HIkazs', 'HIKAZSX', 'HI1AZ', 'MAIER', 'HXABC', 'DIPINS', 'HIkaz'])('summarizes the reply segment ID %s as ?', async (id) => {
  const { events } = await trace('initial', 'mt940', renameSegment('HIKIM', id));
  const replies = exchangeEvents(events).flatMap((event) => event.reply);
  expect(replies).toContainEqual({ id: '?', nr: 11 });
  expect(JSON.stringify(events)).not.toContain(id);
});

async function unreadableBodyError(): Promise<unknown> {
  const transport = createIngTransport(async () => new Response('not base64!', { status: 200 }));
  return transport(ingFinTsUrl, 'HNHBK:1:3').then(
    () => {
      throw new Error('fixture transport accepted an unreadable body');
    },
    (error: unknown) => error,
  );
}

const failingAt =
  (failure: () => Promise<unknown>, call: number) =>
  (exchange: FinTSTransport): FinTSTransport => {
    let calls = 0;
    return async (url, wire) => {
      if (++calls === call) throw await failure();
      return exchange(url, wire);
    };
  };

test.each([
  ['unreadable', 1, unreadableBodyError, 'loginReplyUnreadable'],
  ['failed', 1, async () => new Error(privateCanary), 'transportFailed'],
  ['unreadable', 4, unreadableBodyError, 'transportFailed'],
  ['failed', 4, async () => new Error(privateCanary), 'transportFailed'],
] as const)('traces the transport failure %p at exchange %p without changing the result', async (transport, call, failure, reason) => {
  const plain = await run('initial', 'mt940', undefined, failingAt(failure, call));
  const { result, events } = await trace('initial', 'mt940', failingAt(failure, call));
  expect(json(result)).toBe(json(plain.result));
  expect(result).toMatchObject({ reason });
  const exchanges = exchangeEvents(events);
  expect(exchanges).toHaveLength(call);
  expect(exchanges.filter((event) => event.transport !== undefined)).toHaveLength(1);
  const last = exchanges.at(-1);
  expect(last?.index).toBe(call);
  expect(last?.transport).toBe(transport);
  expect(last?.reply).toEqual([]);
  expect(last?.header).toEqual({ messageNumber: false, dialog: false, reference: { messageNumber: false, dialog: false } });
  expect(last?.sent.length).toBeGreaterThan(0);
  expect(JSON.stringify(events)).not.toContain(privateCanary);
  expect(events.every(everyObjectFrozen)).toBe(true);
});

test('summarizes a segment unknown to the decoder by its wire ID', async () => {
  const { events } = await trace('initial', 'mt940', renameSegment('HIKIM', 'HIXYZ'));
  const replies = exchangeEvents(events).flatMap((event) => event.reply);
  expect(replies).toContainEqual({ id: 'HIXYZ', nr: 11 });
});

function vandalize(value: unknown) {
  if (value === null || typeof value !== 'object') return;
  for (const key of Reflect.ownKeys(value)) {
    const item: unknown = Reflect.get(value, key);
    vandalize(item);
    const replacement =
      typeof item === 'boolean'
        ? !item
        : item === 'absent'
          ? true
          : typeof item === 'number'
            ? 0
            : typeof item === 'string'
              ? 'HKIDN'
              : item;
    Reflect.set(value, key, replacement);
  }
}

function everyObjectFrozen(value: unknown): boolean {
  if (value === null || typeof value !== 'object') return true;
  return Object.isFrozen(value) && Object.values(value).every(everyObjectFrozen);
}

test('a callback that mutates every event and throws never changes the result', async () => {
  for (const scenario of scenarios) {
    for (const format of formatsFor(scenario)) {
      const plain = await run(scenario, format);
      let calls = 0;
      const vandalized = await run(scenario, format, (event) => {
        calls++;
        vandalize(event);
        throw new Error(privateCanary);
      });
      expect(calls).toBeGreaterThan(0);
      expect(json(vandalized.result)).toBe(json(plain.result));
      expect(vandalized.seen).toEqual(plain.seen);
    }
  }
});

test('every reported event is deeply frozen', async () => {
  for (const scenario of ['initial', 'uncorrelated'] as const) {
    const { events } = await trace(scenario);
    expect(events.length).toBeGreaterThan(0);
    expect(events.every(everyObjectFrozen)).toBe(true);
  }
});

const breakFirstTrailer =
  (exchange: FinTSTransport): FinTSTransport =>
  async (url, wire) => {
    const reply = await exchange(url, wire);
    if (!wire.includes('HKSYN:')) return reply;
    const broken = reply.replace(/(HNHBS:\d+:1\+)(\d)'$/, (_match, head: string, nr: string) => `${head}${(Number(nr) % 9) + 1}'`);
    if (broken === reply) throw new Error('fixture trailer not found');
    return broken;
  };

test('traces a decoded reply that fails the envelope check without changing the rejection', async () => {
  const plain = await run('initial', 'mt940', undefined, breakFirstTrailer);
  expect(plain.result).toEqual({ kind: 'failed', authRejected: true, reason: 'loginReplyUnreadable' });
  const { result, events } = await trace('initial', 'mt940', breakFirstTrailer);
  expect(json(result)).toBe(json(plain.result));
  expect(events).toHaveLength(1);
  const [event] = exchangeEvents(events);
  expect(event?.index).toBe(1);
  expect(event?.header).toEqual({ messageNumber: true, dialog: true, reference: { messageNumber: true, dialog: true } });
  expect(event?.reply.map((segment) => segment.id)).toEqual(expect.arrayContaining(['HNHBK', 'HIRMG', 'HISYN', 'HNHBS']));
});

test('traces an undecodable reply as an empty reply with failed header checks', async () => {
  const { result, events } = await trace('init-garbage');
  expect(result).toEqual({ kind: 'failed', authRejected: true, reason: 'loginReplyUnreadable' });
  const last = events.at(-1);
  expect(last?.kind).toBe('exchange');
  if (last?.kind !== 'exchange') return;
  expect(last.index).toBe(exchangeEvents(events).length);
  expect(last.sent.map((segment) => segment.id)).toContain('HKIDN');
  expect(last.reply).toEqual([]);
  expect(last.header).toEqual({ messageNumber: false, dialog: false, reference: { messageNumber: false, dialog: false } });
});

test('projects only bounded integers from decoded segment numbers and answer codes', () => {
  const feedback = {
    header: { segId: 'HIRMS', segNr: Number.NaN, version: 2, refSegNr: 1000 },
    answers: [{ code: 10000 }, { code: 20 }, { code: -1 }, { code: 12.5 }],
  };
  const general = { header: { segId: 'HIRMG', segNr: 1000, version: 2, refSegNr: -1 }, answers: [{ code: 9999 }, { code: 0 }] };
  const negative = { header: { segId: 'HIKAZ', segNr: -1, version: 6, refSegNr: 12.5 } };
  const fraction = { header: { segId: 'HIKAZ', segNr: 12.5, version: 6, refSegNr: Number.NaN } };
  const zero = { header: { segId: 'HIKAZ', segNr: 0, version: 6, refSegNr: 0 } };
  const bounds = { header: { segId: 'HISAL', segNr: 999, version: 6, refSegNr: 1 } };
  const segments: Segment[] = [feedback, general, negative, fraction, zero, bounds];
  expect(summarizeMessage(new Message(segments))).toStrictEqual([
    { id: 'HIRMS', nr: null, codes: [20] },
    { id: 'HIRMG', nr: null, codes: [9999, 0] },
    { id: 'HIKAZ', nr: null },
    { id: 'HIKAZ', nr: null },
    { id: 'HIKAZ', nr: null },
    { id: 'HISAL', nr: 999, ref: 1 },
  ]);
});

const segmentWith = (segId: string): Segment => ({ header: { segId, segNr: 5, version: 1 } });

test.each(['HIKAZS', 'HISALS', 'HIPINS', 'HITANS', 'HNVSK', 'HKKAZ', 'HNSHK'])('shows the FinTS segment ID %s', (id) => {
  expect(summarizeMessage(new Message([segmentWith(id)]))).toStrictEqual([{ id, nr: 5 }]);
});

test.each(['MAIER', 'HXABC', 'HIKAZSX', 'HIkaz', 'DIPINS', 'HIKAZT', 'HKAZ'])('summarizes the segment ID %s as ?', (id) => {
  const unknown = { header: { segId: 'UNKNOW', segNr: 5, version: 1 }, originalId: id };
  expect(summarizeMessage(new Message([segmentWith(id), unknown]))).toStrictEqual([
    { id: '?', nr: 5 },
    { id: '?', nr: 5 },
  ]);
});

function encryptedMessage() {
  const message = new CustomerMessage('SYNTHETIC-DIALOG', 3);
  message.sign(280, '50010517', 'synthetic-user', 'synthetic-pin', 'synthetic-system');
  const general = { header: { segId: 'HIRMG', segNr: 0, version: 2 }, answers: [{ code: 10, text: 'Fixture' }] };
  const feedback = { header: { segId: 'HIRMS', segNr: 0, version: 2, refSegNr: 3 }, answers: [{ code: 20, text: 'Fixture' }] };
  message.addSegment(general);
  message.addSegment(feedback);
  return message.encode();
}

test('lists the encryption envelope of an encrypted reply with its segment numbers', () => {
  const wire = encryptedMessage();
  expect(wire).toContain("'HNVSK:998:");
  expect(wire).toContain("'HNVSD:999:");
  expect(summarizeMessage(Message.decode(wire), wire)).toStrictEqual([
    { id: 'HNHBK', nr: 1 },
    { id: 'HNVSK', nr: 998 },
    { id: 'HNVSD', nr: 999 },
    { id: 'HNSHK', nr: 2 },
    { id: 'HIRMG', nr: 3, codes: [10] },
    { id: 'HIRMS', nr: 4, ref: 3, codes: [20] },
    { id: 'HNSHA', nr: 5 },
    { id: 'HNHBS', nr: 6 },
  ]);
  const summary = JSON.stringify(summarizeMessage(Message.decode(wire), wire));
  for (const secret of ['synthetic-user', 'synthetic-pin', 'synthetic-system', 'SYNTHETIC-DIALOG', 'Fixture']) {
    expect(summary).not.toContain(secret);
  }
});

test('lists no envelope for an unencrypted message or an HNVSK not followed by HNVSD', () => {
  const plain = "HNHBK:1:3+000000000000+300+0+1'HIRMG:2:2+0010::Fixture'HNHBS:3:1+1'";
  expect(summarizeMessage(Message.decode(plain), plain).map((segment) => segment.id)).toEqual(['HNHBK', 'HIRMG', 'HNHBS']);
  const wire = encryptedMessage();
  const split = wire.replace("'HNVSD:999:", "'HIRMG:997:2+0010::Fixture'HNVSD:999:");
  const decoded = Message.decode(split);
  expect(summarizeMessage(decoded, split)).toStrictEqual(summarizeMessage(decoded));
});

test('lists the encryption envelope of every sent message', async () => {
  const { events } = await trace('initial');
  const exchanges = exchangeEvents(events);
  expect(exchanges.length).toBeGreaterThan(0);
  for (const event of exchanges) {
    expect(event.sent.slice(0, 4).map((segment) => [segment.id, segment.nr])).toEqual([
      ['HNHBK', 1],
      ['HNVSK', 998],
      ['HNVSD', 999],
      ['HNSHK', 2],
    ]);
    expect(event.sent.filter((segment) => segment.id === 'HNVSK' || segment.id === 'HNVSD')).toHaveLength(2);
    expect(event.reply.some((segment) => segment.id === 'HNVSK' || segment.id === 'HNVSD')).toBe(false);
  }
});

const withLength = (wire: string) =>
  wire.replace(/^(HNHBK:1:3\+)\d{12}/, (_match, head: string) => `${head}${String(wire.length).padStart(12, '0')}`);

const encryptReplies =
  (exchange: FinTSTransport): FinTSTransport =>
  async (url, wire) => {
    const reply = await exchange(url, wire);
    const envelope = wire.match(/'(HNVSK:998:3\+.*?')HNVSD:999:/s)?.[1];
    const parts = reply.match(/^(HNHBK:[^']*')(.*)(HNHBS:[^']*')$/s);
    if (!envelope || !parts) throw new Error('fixture envelope not found');
    const [, header, inner, trailer] = parts;
    return withLength(`${header}${envelope}HNVSD:999:1+@${inner?.length}@${inner}'${trailer}`);
  };

test('lists the encryption envelope of encrypted replies without changing the result', async () => {
  const plain = await run('initial', 'mt940');
  const encrypted = await run('initial', 'mt940', undefined, encryptReplies);
  expect(json(encrypted.result)).toBe(json(plain.result));
  const { result, events } = await trace('initial', 'mt940', encryptReplies);
  expect(json(result)).toBe(json(plain.result));
  const exchanges = exchangeEvents(events);
  expect(exchanges).toHaveLength(plain.seen.length);
  for (const event of exchanges) {
    expect(event.reply.slice(0, 4).map((segment) => [segment.id, segment.nr])).toEqual([
      ['HNHBK', 1],
      ['HNVSK', 998],
      ['HNVSD', 999],
      ['HIRMG', 2],
    ]);
  }
  expect(JSON.stringify(events)).not.toContain(fakeIng.userId);
});

const alterReply =
  (call: number, edit: (reply: string) => string) =>
  (exchange: FinTSTransport): FinTSTransport => {
    let calls = 0;
    return async (url, wire) => {
      const reply = await exchange(url, wire);
      if (++calls !== call) return reply;
      const altered = edit(reply);
      if (altered === reply) throw new Error('fixture edit not applied');
      return withLength(altered);
    };
  };

type Reference = readonly [dialogId: string, msgNr: string];
const headerFields = /^(HNHBK:1:3\+\d{12}\+300\+)([^+']+)\+(\d+)(?:\+([^:+']+):(\d+))?'/;
const headerText = (dialogId: string, msgNr: string, reference: Reference | undefined) =>
  `${dialogId}+${msgNr}${reference ? `+${reference[0]}:${reference[1]}` : ''}`;
const editHeader = (edit: (dialogId: string, msgNr: string, reference: Reference | undefined) => string) => (reply: string) =>
  reply.replace(
    headerFields,
    (_match, head: string, dialogId: string, msgNr: string, refDialog: string | undefined, refNr: string | undefined) =>
      `${head}${edit(dialogId, msgNr, refDialog === undefined || refNr === undefined ? undefined : [refDialog, refNr])}'`,
  );
const withDialog = (dialogId: string) => editHeader((_dialog, msgNr, reference) => headerText(dialogId, msgNr, reference));
const withMessageNumber = (msgNr: number) => (reply: string) =>
  editHeader((dialogId, _msgNr, reference) => headerText(dialogId, String(msgNr), reference))(reply).replace(
    /(HNHBS:\d+:1\+)\d+'$/,
    (_match, head: string) => `${head}${msgNr}'`,
  );
const withReference = (edit: (reference: Reference) => Reference | undefined) =>
  editHeader((dialogId, msgNr, reference) => {
    if (!reference) throw new Error('fixture reference not found');
    return headerText(dialogId, msgNr, edit(reference));
  });
const referenceDialog = (dialogId: string) => withReference(([_dialogId, msgNr]) => [dialogId, msgNr]);
const withoutReference = withReference(() => undefined);
const unreferenced = (edit: (reply: string) => string) => (reply: string) => edit(withoutReference(reply));
const beforeTrailer = (segment: string) => (reply: string) =>
  reply.replace(/'(HNHBS:\d+:1\+\d+')$/, (_match, trailer: string) => `'${segment}'${trailer}`);
const extraMark = (reply: string) => reply.replace("HIRMG:2:2+0010::Received'", "HIRMG:2:2+0010::Received+3040::More:PAGE?+3'");
const setupFailure = { kind: 'failed', authRejected: false, reason: 'replyUncorrelated' } as const;
const statementFailure = { kind: 'incomplete', reason: 'replyUncorrelated' } as const;

test.each([
  ['orderReplyMissing', 2, beforeTrailer('HISPA:3:3+J:DE43500105170000000041:INGDDEFFXXX:0000000041::280:50010517'), setupFailure],
  ['messageNumber', 1, withMessageNumber(2), setupFailure],
  ['dialogId', 2, unreferenced(withDialog('INGFAKE-02')), setupFailure],
  ['challengeReference', 1, beforeTrailer('HITAN:12:7:777+4'), setupFailure],
  ['dialogNotOpened', 1, unreferenced(withDialog('0')), setupFailure],
  ['continuationCount', 4, extraMark, statementFailure],
] as const)('names the failed check %s for a reply altered at exchange %p', async (detail, call, edit, expected) => {
  const plain = await run('initial', 'mt940', undefined, alterReply(call, edit));
  const events: DiagnosticEvent[] = [];
  const traced = await run(
    'initial',
    'mt940',
    (event) => {
      events.push(event);
    },
    alterReply(call, edit),
  );
  expect(plain.result).toEqual(expected);
  expect(json(traced.result)).toBe(json(plain.result));
  expect(traced.seen).toEqual(plain.seen);
  expect(events.at(-1)).toEqual({ kind: 'failure', reason: 'replyUncorrelated', detail });
  expect(events.filter((event) => event.kind === 'failure')).toHaveLength(1);
  expect(exchangeEvents(events).map((event) => event.index)).toEqual(Array.from({ length: call }, (_item, index) => index + 1));
});

test.each([
  ['initial', 'mt940'],
  ['initial', 'camt'],
  ['literal-message-ref', 'mt940'],
  ['literal-message-ref', 'camt'],
] as const)('accepts the dialog-start reference message of %s (%s)', async (scenario, format) => {
  const starts: { readonly call: number; readonly start: boolean; readonly header: RegExpMatchArray | null }[] = [];
  let calls = 0;
  const recordStarts =
    (exchange: FinTSTransport): FinTSTransport =>
    async (url, wire) => {
      const reply = await exchange(url, wire);
      const start = wire.includes('HKIDN:');
      if (++calls === 1 || start) starts.push({ call: calls, start, header: reply.match(headerFields) });
      return reply;
    };
  const { result, events } = await trace(scenario, format, recordStarts);
  expect(starts[0]?.call).toBe(1);
  expect(starts.every(({ start }) => start)).toBe(true);
  for (const { header } of starts) {
    expect(header).not.toBeNull();
    const dialogId = header?.[2];
    expect(dialogId).toBeString();
    expect(dialogId).not.toBe('0');
    const reference = header?.[4] === undefined ? undefined : `${header[4]}:${header[5]}`;
    expect(reference).toBe(scenario === 'literal-message-ref' ? '0:1' : `${dialogId}:1`);
  }
  expect(result.kind).toBe('complete');
  const exchanges = exchangeEvents(events);
  expect(exchanges.length).toBeGreaterThan(0);
  for (const event of exchanges) {
    expect(event.header).toEqual({ messageNumber: true, dialog: true, reference: { messageNumber: true, dialog: true } });
  }
  expect(events.some((event) => event.kind === 'failure')).toBe(false);
});

test.each([
  [
    'a dialog-start reply referring to another dialog',
    1,
    referenceDialog('OTHER-ID'),
    setupFailure,
    { messageNumber: true, dialog: false },
  ],
  [
    'a statement dialog-start reply referring to another dialog',
    3,
    referenceDialog('OTHER-ID'),
    statementFailure,
    { messageNumber: true, dialog: false },
  ],
  ['a later reply referring to dialog 0', 2, referenceDialog('0'), setupFailure, { messageNumber: true, dialog: false }],
  ['a later statement reply referring to dialog 0', 4, referenceDialog('0'), statementFailure, { messageNumber: true, dialog: false }],
  [
    'a dialog-start reply referring to another message number',
    1,
    withReference(([dialogId]) => [dialogId, '2']),
    setupFailure,
    { messageNumber: false, dialog: true },
  ],
  [
    'a dialog-start reply referring to another message in another dialog',
    1,
    withReference(() => ['OTHER-ID', '2']),
    setupFailure,
    { messageNumber: false, dialog: false },
  ],
] as const)('rejects %s as messageReference', async (_name, call, edit, expected, reference) => {
  const plain = await run('initial', 'mt940', undefined, alterReply(call, edit));
  const { result, events } = await trace('initial', 'mt940', alterReply(call, edit));
  expect(plain.result).toEqual(expected);
  expect(json(result)).toBe(json(plain.result));
  expect(events.at(-1)).toEqual({ kind: 'failure', reason: 'replyUncorrelated', detail: 'messageReference' });
  expect(events.filter((event) => event.kind === 'failure')).toHaveLength(1);
  const exchanges = exchangeEvents(events);
  expect(exchanges.map((event) => event.index)).toEqual(Array.from({ length: call }, (_item, index) => index + 1));
  expect(exchanges.at(-1)?.header).toEqual({ messageNumber: true, dialog: true, reference });
  const text = JSON.stringify(events);
  for (const secret of ['OTHER-ID', 'INGFAKE', 'FAKE-ING-SYSTEM', fakeIng.userId, fakeIng.iban, privateCanary]) {
    expect(text).not.toContain(secret);
  }
});

test.each([1, 3, 4])('accepts a reply without a reference message at exchange %p', async (call) => {
  const { result, events } = await trace('initial', 'mt940', alterReply(call, withoutReference));
  expect(result.kind).toBe('complete');
  const exchanges = exchangeEvents(events);
  expect(exchanges.map((event) => event.header.reference)).toEqual(
    exchanges.map((event) => (event.index === call ? 'absent' : { messageNumber: true, dialog: true })),
  );
  expect(events.some((event) => event.kind === 'failure')).toBe(false);
});

const paddedZeroDialog = alterReply(
  1,
  editHeader((_dialogId, msgNr) => headerText(' 0', msgNr, [' 0', msgNr])),
);

test('rejects a later reply that refers to its own dialog after a request encoded with dialog ID 0', async () => {
  const sentDialogs: string[] = [];
  const recordSent =
    (exchange: FinTSTransport): FinTSTransport =>
    async (url, wire) => {
      sentDialogs.push(wire.match(/^HNHBK:1:3\+\d{12}\+300\+([^+']+)\+/)?.[1] ?? '?');
      return exchange(url, wire);
    };
  const wrap = (exchange: FinTSTransport) => recordSent(paddedZeroDialog(exchange));
  const plain = await run('initial', 'mt940', undefined, wrap);
  expect(plain.result).toEqual(setupFailure);
  expect(sentDialogs).toEqual(['0', '0']);
  expect(plain.seen).toEqual(['HKSYN', 'HKEND']);
  const { result, events } = await trace('initial', 'mt940', paddedZeroDialog);
  expect(json(result)).toBe(json(plain.result));
  expect(events.at(-1)).toEqual({ kind: 'failure', reason: 'replyUncorrelated', detail: 'messageReference' });
  expect(events.filter((event) => event.kind === 'failure')).toHaveLength(1);
  const exchanges = exchangeEvents(events);
  expect(exchanges.map((event) => event.index)).toEqual([1, 2]);
  expect(exchanges[0]?.header).toEqual({ messageNumber: true, dialog: true, reference: { messageNumber: true, dialog: true } });
  expect(exchanges[1]?.sent.map((segment) => segment.id)).toContain('HKEND');
  expect(exchanges[1]?.header).toEqual({ messageNumber: true, dialog: true, reference: { messageNumber: true, dialog: false } });
  expect(JSON.stringify(events)).not.toContain('INGFAKE');
});

test('completes a read in which no reply carries a reference message', async () => {
  const stripAll =
    (exchange: FinTSTransport): FinTSTransport =>
    async (url, wire) =>
      withLength(withoutReference(await exchange(url, wire)));
  const { result, events } = await trace('initial', 'mt940', stripAll);
  expect(result.kind).toBe('complete');
  const exchanges = exchangeEvents(events);
  expect(exchanges.map((event) => event.sent.find((segment) => /^HK(IDN|END|KAZ|SAL)$/.test(segment.id))?.id)).toEqual([
    'HKIDN',
    'HKEND',
    'HKIDN',
    'HKKAZ',
    'HKKAZ',
    'HKEND',
    'HKIDN',
    'HKSAL',
    'HKEND',
  ]);
  for (const event of exchanges) {
    expect(event.header).toEqual({ messageNumber: true, dialog: true, reference: 'absent' });
  }
  expect(events.some((event) => event.kind === 'failure')).toBe(false);
});

const abortSummary = [
  { id: 'HNHBK', nr: 1 },
  { id: 'HIRMG', nr: 2, codes: [9800, 9120] },
  { id: 'HNHBS', nr: 3 },
];

test.each(['HKSPA', 'HKKAZ', 'HKCAZ', 'HKSAL', 'HKTAB'] as const)(
  'the simulated bank aborts %s in the synchronization dialog with message number 9999',
  async (order) => {
    const { sent, reply, seen } = await orderInSynchronizationDialog(order);
    const header = headerOf(reply);
    expect(summarizeMessage(Message.decode(reply), reply)).toEqual(abortSummary);
    expect({ sameDialog: header.dialogId === sent.dialogId, msgNr: header.msgNr }).toEqual({ sameDialog: true, msgNr: 9999 });
    expect(seen).toEqual(['HKSYN', order]);
  },
);

test('the simulated bank aborts a business order bundled into the synchronization opener', async () => {
  const { sent, reply, seen, request } = await businessOrderBundledIntoSynchronization();
  expect(summarizeMessage(Message.decode(request)).map((segment) => segment.id)).toEqual(
    expect.arrayContaining(['HKIDN', 'HKVVB', 'HKSYN', 'HKSPA']),
  );
  const header = headerOf(reply);
  expect(summarizeMessage(Message.decode(reply), reply)).toEqual(abortSummary);
  expect({ dialogId: header.dialogId === sent.dialogId, msgNr: header.msgNr }).toEqual({ dialogId: true, msgNr: 9999 });
  expect(seen).toEqual(['HKSYN', 'HKSPA']);
});

test('traces a synchronization-dialog abort as 9800 and 9120 under a mismatched message number', async () => {
  const { reply: abort } = await orderInSynchronizationDialog('HKSPA');
  const abortSecond = alterReply(2, () => abort);
  const { result, events } = await trace('initial', 'mt940', abortSecond);
  expect(result).toEqual(setupFailure);
  expect(events.at(-1)).toEqual({ kind: 'failure', reason: 'replyUncorrelated', detail: 'messageNumber' });
  const second = exchangeEvents(events)[1];
  expect(second?.reply).toEqual(abortSummary);
  expect(second?.header).toEqual({ messageNumber: false, dialog: true, reference: { messageNumber: false, dialog: true } });
});

test.each(['mt940', 'camt'] as const)('%s: traces SEPA discovery after the synchronization dialog without a failure', async (format) => {
  const { result, events } = await trace('sepa-refresh', format);
  expect(events.filter((event) => event.kind === 'failure')).toEqual([]);
  const requests = exchangeEvents(events).map(({ sent }) => {
    const ids = sent.map((segment) => segment.id);
    return ids.includes('HKSYN') ? 'HKSYN' : ids.find((id) => /^HK(IDN|END|SPA|KAZ|CAZ|SAL)$/.test(id));
  });
  const statement = format === 'mt940' ? 'HKKAZ' : 'HKCAZ';
  expect(requests).toEqual(['HKSYN', 'HKEND', 'HKIDN', 'HKSPA', statement, statement, 'HKEND', 'HKIDN', 'HKSAL', 'HKEND']);
  expect(result.kind).toBe('complete');
});

const accountEvents = (events: readonly DiagnosticEvent[]) => events.flatMap((event) => (event.kind === 'account' ? [event] : []));
const checking = {
  kind: 'account',
  type: 'CheckingAccount',
  typeRule: 'ok',
  iban: 'ok',
  currency: 'EUR',
  bank: 'ok',
  national: 'ok',
  orders: 'ok',
} as const;
const untyped = { ...checking, type: 'absent' } as const;
const savings = { ...checking, type: 'SavingsAccount' } as const;
const failedFields = ({ kind: _kind, type: _type, orders: _orders, ...fields }: AccountSummary) =>
  Object.values(fields).filter((value) => value !== 'ok' && value !== 'EUR');
const acceptedSummary = (scenario: IngScenario) => {
  if (scenario.startsWith('type-absent')) return untyped;
  if (scenario.startsWith('savings')) return savings;
  return scenario === 'checking-without-statements' ? { ...checking, orders: 'missing' } : checking;
};
const otherIban = 'DE43500105170000000041';
const selected = { iban: fakeIng.iban, accountNumber: '0000000042', subAccountId: undefined };
const listed = {
  iban: fakeIng.iban,
  accountNumber: '42',
  bank: { bankId: '50010517', country: 280 },
  accountType: 'CheckingAccount',
  accountTypeCode: 1,
  currency: 'EUR',
  holder1: privateCanary,
  allowedTransactions: [
    { transId: 'HKSAL', numSignatures: 1 },
    { transId: 'HKKAZ', numSignatures: 1 },
  ],
};
const permissions = (...transIds: string[]) => transIds.map((transId) => ({ transId, numSignatures: 1 }));
const configListing = (...accounts: unknown[]) => {
  const config = FinTSConfig.forFirstTimeUse(fakeIng.productId, '1', ingFinTsUrl, '50010517');
  const bankAccounts: BankAccount[] = [];
  for (const account of accounts) Reflect.apply(Array.prototype.push, bankAccounts, [account]);
  config.bankingInformation.upd = { version: 1, usage: 0, bankAccounts };
  return config;
};

test.each([
  [
    'savings-without-orders',
    { type: 'SavingsAccount', typeRule: 'unsupported', iban: 'ok', currency: 'EUR', bank: 'ok', national: 'ok', orders: 'missing' },
  ],
  [
    'fixed-deposit',
    { type: 'FixedDepositAccount', typeRule: 'unsupported', iban: 'ok', currency: 'EUR', bank: 'ok', national: 'ok', orders: 'ok' },
  ],
  [
    'foreign-currency',
    { type: 'CheckingAccount', typeRule: 'ok', iban: 'ok', currency: 'other', bank: 'ok', national: 'ok', orders: 'ok' },
  ],
  ['other-bank', { type: 'CheckingAccount', typeRule: 'ok', iban: 'ok', currency: 'EUR', bank: 'mismatch', national: 'ok', orders: 'ok' }],
  ['type-other', { type: 'Miscellaneous', typeRule: 'unsupported', iban: 'ok', currency: 'EUR', bank: 'ok', national: 'ok', orders: 'ok' }],
  [
    'type-absent-without-statements',
    { type: 'absent', typeRule: 'unsupported', iban: 'ok', currency: 'EUR', bank: 'ok', national: 'ok', orders: 'missing' },
  ],
  [
    'type-absent-without-balance',
    { type: 'absent', typeRule: 'unsupported', iban: 'ok', currency: 'EUR', bank: 'ok', national: 'ok', orders: 'missing' },
  ],
] as const)('%s: summarizes the rejected account with labels only', async (scenario, summary) => {
  for (const format of ['mt940', 'camt'] as const) {
    const { result, events } = await trace(scenario, format);
    expect(result).toEqual({ kind: 'failed', authRejected: false, reason: 'accountNotSupported' });
    expect(accountEvents(events)).toEqual([{ kind: 'account', ...summary }]);
    expect(events.at(-1)).toEqual({ kind: 'account', ...summary });
    expect(events.some((event) => event.kind === 'failure')).toBe(false);
    expect(events.every(everyObjectFrozen)).toBe(true);
    const text = JSON.stringify(events);
    for (const secret of [fakeIng.iban, '0000000042', privateCanary, fakeIng.userId, foreignCurrency, otherBankCode]) {
      expect(text).not.toContain(secret);
    }
  }
});

test.each(['mt940', 'camt'] as const)('%s: summarizes the account before selection and before every account order', async (format) => {
  const { result, events } = await trace('initial', format);
  expect(result.kind).toBe('complete');
  const orders = exchangeEvents(events).filter((event) => event.sent.some((segment) => /^HK(KAZ|CAZ|SAL)$/.test(segment.id)));
  expect(orders.length).toBeGreaterThan(0);
  expect(accountEvents(events)).toEqual(Array.from({ length: orders.length + 1 }, () => checking));
  for (const order of orders) expect(events[events.indexOf(order) - 1]).toEqual(checking);
  const first = events.findIndex((event) => event.kind === 'account');
  const sync = exchangeEvents(events).filter((event) => event.sent.some((segment) => segment.id === 'HKSYN'));
  expect(first).toBeGreaterThan(events.indexOf(sync[0] as DiagnosticEvent));
  expect(first).toBeLessThan(events.indexOf(orders[0] as DiagnosticEvent));
});

test.each(['mt940', 'camt'] as const)('%s: summarizes an account without a type as absent', async (format) => {
  const { result, events } = await trace('type-absent', format);
  expect(result.kind).toBe('complete');
  const orders = exchangeEvents(events).filter((event) => event.sent.some((segment) => /^HK(KAZ|CAZ|SAL)$/.test(segment.id)));
  expect(orders.length).toBeGreaterThan(0);
  expect(accountEvents(events)).toEqual(Array.from({ length: orders.length + 1 }, () => untyped));
  expect(events.every(everyObjectFrozen)).toBe(true);
});

test.each(['mt940', 'camt'] as const)('%s: summarizes a savings account with its type before every order', async (format) => {
  const { result, events } = await trace('savings', format);
  expect(result.kind).toBe('complete');
  const orders = exchangeEvents(events).filter((event) => event.sent.some((segment) => /^HK(KAZ|CAZ|SAL)$/.test(segment.id)));
  expect(orders.length).toBeGreaterThan(0);
  expect(accountEvents(events)).toEqual(Array.from({ length: orders.length + 1 }, () => savings));
  for (const order of orders) expect(events[events.indexOf(order) - 1]).toEqual(savings);
  expect(failedFields(savings)).toEqual([]);
  expect(events.every(everyObjectFrozen)).toBe(true);
});

test.each(['mt940', 'camt'] as const)('%s: summarizes the account again before the order it stops', async (format) => {
  const { result, events } = await trace('type-absent-withdrawn', format);
  expect(result).toEqual({ kind: 'incomplete', reason: 'accountNotSupported' });
  const withdrawn = { ...untyped, typeRule: 'unsupported', orders: 'missing' } as const;
  expect(accountEvents(events)).toEqual([untyped, withdrawn]);
  expect(events.at(-1)).toEqual(withdrawn);
  expect(events.some((event) => event.kind === 'failure')).toBe(false);
});

test.each(['mt940', 'camt'] as const)('%s: reports missing orders without failing the account check', async (format) => {
  const { result, events } = await trace('checking-without-statements', format);
  expect(result).toEqual({ kind: 'failed', authRejected: false, reason: 'ordersUnavailable' });
  const summary = { ...checking, orders: 'missing' } as const;
  expect(accountEvents(events)).toEqual([summary]);
  expect(failedFields(summary)).toEqual([]);
});

test.each([
  ['savings', 10, 'SavingsAccount', 'unsupported'],
  ['other', 90, 'Miscellaneous', 'unsupported'],
  ['unstated', undefined, 'Miscellaneous', 'unsupported'],
  ['checking', 1, 'CheckingAccount', 'ok'],
] as const)('summarizes an account without the type code property by its %s type label', (_name, code, type, typeRule) => {
  const candidate = { ...listed, accountType: finTsAccountTypeToEnum(code ?? 0) };
  Reflect.deleteProperty(candidate, 'accountTypeCode');
  expect(Object.hasOwn(candidate, 'accountTypeCode')).toBe(false);
  expect(summarizeAccount(candidate, selected, configListing(candidate))).toEqual({ ...checking, type, typeRule });
});

test('summarizes the account before a later failure event', async () => {
  const { result, events } = await trace('uncorrelated');
  expect(result).toEqual({ kind: 'incomplete', reason: 'replyUncorrelated' });
  const failure = events.findIndex((event) => event.kind === 'failure');
  expect(failure).toBe(events.length - 1);
  expect(events.slice(0, failure).filter((event) => event.kind === 'account').length).toBeGreaterThan(0);
  expect(accountEvents(events).every((event) => json(event) === json(checking))).toBe(true);
});

test('flags a failed field in the last account summary exactly when the account check fails', async () => {
  for (const scenario of scenarios) {
    for (const format of formatsFor(scenario)) {
      const { result, events } = await trace(scenario, format);
      const summaries = accountEvents(events);
      if (result.kind === 'complete') expect(summaries.length).toBeGreaterThan(0);
      const rejected = 'reason' in result && result.reason === 'accountNotSupported';
      for (const [index, event] of summaries.entries()) {
        const last = index === summaries.length - 1;
        expect(json(event) === json(acceptedSummary(scenario))).toBe(!(rejected && last));
        expect(failedFields(event).length > 0).toBe(rejected && last);
      }
      if (rejected) expect(summaries.length).toBeGreaterThan(0);
    }
  }
});

test('summarizes orders as missing for an account outside the bank parameters', () => {
  const summary = summarizeAccount(listed, selected, configListing({ ...listed }));
  expect(summary).toEqual({ ...checking, orders: 'missing' });
});

test.each([
  ['a listed checking account', listed, checking],
  ['another IBAN', { ...listed, iban: otherIban }, { ...checking, iban: 'mismatch' }],
  ['a malformed IBAN', { ...listed, iban: 42 }, { ...checking, iban: 'mismatch' }],
  ['a missing IBAN', { ...listed, iban: undefined }, { ...checking, iban: 'absent' }],
  ['an unknown type label', { ...listed, accountType: privateCanary }, { ...checking, type: 'absent' }],
  ['a raw account type number', { ...listed, accountType: 10 }, { ...checking, type: 'absent' }],
  ['a missing type', { ...listed, accountType: undefined }, { ...checking, type: 'absent' }],
  ['a missing type code', { ...listed, accountTypeCode: undefined }, { ...checking, type: 'absent' }],
  [
    'a missing type code and label',
    { ...listed, accountType: 'Miscellaneous', accountTypeCode: undefined },
    { ...checking, type: 'absent' },
  ],
  [
    'an other type code',
    { ...listed, accountType: 'Miscellaneous', accountTypeCode: 93 },
    { ...checking, type: 'Miscellaneous', typeRule: 'unsupported' },
  ],
  [
    'a savings type code with read orders',
    { ...listed, accountType: 'SavingsAccount', accountTypeCode: 10 },
    { ...checking, type: 'SavingsAccount', typeRule: 'ok' },
  ],
  [
    'a savings type code without statement orders',
    { ...listed, accountType: 'SavingsAccount', accountTypeCode: 10, allowedTransactions: permissions('HKSAL') },
    { ...checking, type: 'SavingsAccount', typeRule: 'unsupported', orders: 'missing' },
  ],
  ['the miscellaneous type', { ...listed, accountType: 'Miscellaneous' }, { ...checking, type: 'Miscellaneous' }],
  ['a savings type', { ...listed, accountType: 'SavingsAccount' }, { ...checking, type: 'SavingsAccount' }],
  ['another currency', { ...listed, currency: foreignCurrency }, { ...checking, currency: 'other' }],
  ['a lower-case euro', { ...listed, currency: 'eur' }, { ...checking, currency: 'other' }],
  ['a missing currency', { ...listed, currency: undefined }, { ...checking, currency: 'absent' }],
  ['a missing bank', { ...listed, bank: undefined }, { ...checking, bank: 'absent' }],
  ['another bank code', { ...listed, bank: { bankId: otherBankCode, country: 280 } }, { ...checking, bank: 'mismatch' }],
  ['another country', { ...listed, bank: { bankId: '50010517', country: 276 } }, { ...checking, bank: 'mismatch' }],
  ['a malformed bank', { ...listed, bank: privateCanary }, { ...checking, bank: 'mismatch' }],
  ['another account number', { ...listed, accountNumber: '41' }, { ...checking, national: 'mismatch' }],
  ['another sub-account', { ...listed, subAccountId: privateCanary }, { ...checking, national: 'mismatch' }],
  ['a missing account number', { ...listed, accountNumber: undefined }, { ...checking, national: 'mismatch' }],
  ['an entry with only CAMT statements', { ...listed, allowedTransactions: permissions('HKSAL', 'HKCAZ') }, checking],
  [
    'an entry without the balance order',
    { ...listed, allowedTransactions: permissions('HKKAZ', 'HKCAZ') },
    { ...checking, orders: 'missing' },
  ],
  [
    'an entry without statement orders',
    { ...listed, allowedTransactions: permissions('HKSAL', 'HKSPA') },
    { ...checking, orders: 'missing' },
  ],
  ['an entry without orders', { ...listed, allowedTransactions: undefined }, { ...checking, orders: 'missing' }],
  [
    'no record',
    privateCanary,
    {
      kind: 'account',
      type: 'absent',
      typeRule: 'unsupported',
      iban: 'absent',
      currency: 'absent',
      bank: 'absent',
      national: 'mismatch',
      orders: 'missing',
    },
  ],
] as const)('summarizes %s with labels only', (_name, candidate, expected) => {
  const summary = summarizeAccount(candidate, selected, configListing(...(typeof candidate === 'object' ? [candidate] : [])));
  expect(summary).toEqual(expected);
  expect(everyObjectFrozen(summary)).toBe(true);
  const text = JSON.stringify(summary);
  for (const secret of [privateCanary, foreignCurrency, otherBankCode, fakeIng.iban, otherIban, '0000000042', '93']) {
    expect(text).not.toContain(secret);
  }
});

const stageEvents = (events: readonly DiagnosticEvent[]) => events.filter((event) => event.kind === 'stage');

const editFirstStatement =
  (change: (payload: string) => string) =>
  (exchange: FinTSTransport): FinTSTransport =>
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
const frameEvents = (events: readonly DiagnosticEvent[]) =>
  events.filter((event) => event.kind === 'mt940Frame' || event.kind === 'mt942Frame');

test.each([
  [
    'a stray field',
    'mt940Frame',
    (payload: string) => payload.replace(':62M:', `:67:${privateCanary}\r\n:62M:`),
    [frameEvent(1, 11, 13, 'closing', ':67:', 'text')],
  ],
  [
    'a statement number with text',
    'mt940Frame',
    (payload: string) => payload.replace(':28C:00001/1', `:28C:00001/1${privateCanary}`),
    [frameEvent(1, 4, 12, 'sequence', ':28C:', ':25:')],
  ],
  [
    'line feeds only',
    'mt940Frame',
    (payload: string) => withCanary(payload.replaceAll('\r\n', '\n')),
    [frameEvent(1, 1, 1, 'reference', 'text', 'none', 'lf')],
  ],
  [
    'an entry the tokenizer cannot fully read',
    'mt940Entry',
    (payload: string) => payload.replace('NMSCNONREF', `NMSCNONREF/${privateCanary}`),
    [],
  ],
  ['an impossible value date', 'mt940Date', (payload: string) => withCanary(payload.replace(':61:260107', ':61:260231')), []],
  ['a missing credit/debit mark', 'mt940Token', (payload: string) => withCanary(payload.replace('0106D12,34', '0106X12,34')), []],
] as const)('names the MT940 stage after %s without its text', async (_name, source, change, frames) => {
  const plain = await run('initial', 'mt940', undefined, editFirstStatement(change));
  const { result, events } = await trace('initial', 'mt940', editFirstStatement(change));
  expect(result).toEqual({ kind: 'incomplete', reason: 'unexpectedError' });
  expect(json(result)).toBe(json(plain.result));
  expect(events.slice(-1 - frames.length)).toEqual([{ kind: 'stage', phase: 'statement', source }, ...frames]);
  expect(stageEvents(events)).toHaveLength(1);
  expect(frameEvents(events)).toEqual([...frames]);
  expect(events.every(everyObjectFrozen)).toBe(true);
  const text = JSON.stringify(events);
  for (const secret of [privateCanary, 'Expected', 'MT940', 'position']) expect(text).not.toContain(secret);
});

test.each([
  ['mt940', 'mt940Frame'],
  ['camt', 'camt'],
] as const)('%s: names the statement stage of a malformed continuation as %s', async (format, source) => {
  const { result, events } = await trace('malformed', format);
  expect(result).toEqual({ kind: 'incomplete', reason: 'unexpectedError' });
  expect(stageEvents(events)).toEqual([{ kind: 'stage', phase: 'statement', source }]);
  const frames = format === 'mt940' ? [frameEvent(1, 5, 12, 'opening', ':67:', ':28C:')] : [];
  expect(frameEvents(events)).toEqual(frames);
  expect(events.slice(-1 - frames.length).map((event) => event.kind)).toEqual(['stage', ...frames.map(() => 'mt940Frame' as const)]);
});

test.each([
  ['mt940', 'pending-frame', 'mt942Frame', [pendingFrameEvent(1, 12, 11, 'end', 'none', ':90C:')]],
  ['camt', 'pending-frame', 'camtPending', []],
  ['mt940', 'pending-bad-date', 'mt942Other', []],
  ['camt', 'pending-bad-date', 'camtPending', []],
  ['camt', 'pending-sum', 'camtPending', []],
] as const)('%s: names the pending stage after %s as %s without its text', async (format, scenario, source, frames) => {
  const { result, events } = await trace(scenario, format);
  expect(result).toEqual({ kind: 'incomplete', reason: 'unexpectedError' });
  expect(stageEvents(events)).toEqual([{ kind: 'stage', phase: 'statement', source }]);
  expect(frameEvents(events)).toEqual([...frames]);
  expect(events.slice(-1 - frames.length)).toEqual([{ kind: 'stage', phase: 'statement', source }, ...frames]);
  expect(events.every(everyObjectFrozen)).toBe(true);
  const text = JSON.stringify(events);
  for (const secret of [privateCanary, 'Fixture pending', 'MT942', 'CAMT', 'Invalid', 'Unexpected']) expect(text).not.toContain(secret);
});

test.each([
  ['mt940', 'pending-wrong-account', 'statementAccountMismatch'],
  ['camt', 'pending-wrong-account', 'statementAccountMismatch'],
  ['mt940', 'pending-floor', 'pendingIncomplete'],
  ['mt940', 'pending-sum', 'pendingIncomplete'],
] as const)('%s: a reader pending failure after %s traces no stage', async (format, scenario, reason) => {
  const { result, events } = await trace(scenario, format);
  expect(result).toEqual({ kind: 'incomplete', reason });
  expect(stageEvents(events)).toEqual([]);
  expect(JSON.stringify(events)).not.toContain(privateCanary);
});

async function withFailingLibrary<T>(spy: { mockRestore(): void }, body: () => Promise<T>): Promise<T> {
  try {
    return await body();
  } finally {
    spy.mockRestore();
  }
}

test('names a library failure in the synchronization stage', async () => {
  const spy = spyOn(FinTSClient.prototype, 'synchronize').mockRejectedValue(new Error(privateCanary));
  const { result, events } = await withFailingLibrary(spy, () => trace('initial'));
  expect(result).toEqual({ kind: 'failed', authRejected: false, reason: 'unexpectedError' });
  expect(stageEvents(events)).toEqual([{ kind: 'stage', phase: 'synchronization', source: 'library' }]);
  expect(JSON.stringify(events)).not.toContain(privateCanary);
});

test('names a library failure in the discovery stage', async () => {
  const start = Dialog.prototype.start;
  let calls = 0;
  const spy = spyOn(Dialog.prototype, 'start').mockImplementation(function (this: Dialog) {
    return ++calls === 2 ? Promise.reject(new Error(privateCanary)) : start.call(this);
  });
  const { result, events } = await withFailingLibrary(spy, () => trace('sepa-iban-only'));
  expect(calls).toBe(2);
  expect(result).toEqual({ kind: 'failed', authRejected: false, reason: 'unexpectedError' });
  expect(stageEvents(events)).toEqual([{ kind: 'stage', phase: 'discovery', source: 'library' }]);
  expect(JSON.stringify(events)).not.toContain(privateCanary);
});

test('names a library failure in the balance stage', async () => {
  const spy = spyOn(FinTSClient.prototype, 'getAccountBalance').mockRejectedValue(new Error(privateCanary));
  const { result, events } = await withFailingLibrary(spy, () => trace('initial'));
  expect(result).toEqual({ kind: 'failed', authRejected: false, reason: 'unexpectedError' });
  expect(stageEvents(events)).toEqual([{ kind: 'stage', phase: 'balance', source: 'library' }]);
  expect(JSON.stringify(events)).not.toContain(privateCanary);
});

test.each([
  [1, 'synchronization'],
  [2, 'balance'],
] as const)('names a reader failure at clock call %d in the %s stage', async (failingCall, phase) => {
  let calls = 0;
  const clock = () => {
    if (++calls === failingCall) throw new Error(privateCanary);
    return fakeNow();
  };
  const events: DiagnosticEvent[] = [];
  const result = await createIngReader(fakeIng, fakeIngBank('initial').exchange, clock, (event) => {
    events.push(event);
  })(fakeWindow);
  expect(result).toEqual({ kind: 'failed', authRejected: false, reason: 'unexpectedError' });
  expect(stageEvents(events)).toEqual([{ kind: 'stage', phase, source: 'reader' }]);
  expect(JSON.stringify(events)).not.toContain(privateCanary);
});

test('emits a stage event exactly when the reason is unexpectedError', async () => {
  let unexpected = 0;
  for (const scenario of scenarios) {
    for (const format of formatsFor(scenario)) {
      const { result, events } = await trace(scenario, format);
      const isUnexpected = 'reason' in result && result.reason === 'unexpectedError';
      if (isUnexpected) unexpected++;
      expect(stageEvents(events)).toHaveLength(isUnexpected ? 1 : 0);
      const framed = stageEvents(events).flatMap((event) =>
        event.kind === 'stage' && (event.source === 'mt940Frame' || event.source === 'mt942Frame') ? [event.source] : [],
      );
      expect(frameEvents(events).map((event) => event.kind)).toEqual(framed);
    }
  }
  expect(unexpected).toBeGreaterThan(0);
});

const wrapped = (cause?: unknown) => new Error('MT940 statement parsing failed', cause === undefined ? undefined : { cause });
const wrappedPending = (cause?: unknown) => new Error('MT942 statement parsing failed', cause === undefined ? undefined : { cause });

test.each([
  ['Invalid MT942 statement frame', 'mt942Frame'],
  ['Unexpected MT942 statement field', 'mt942Frame'],
  ['Incomplete MT942 statement', 'mt942Statement'],
  ['Invalid MT942 field', 'mt942Field'],
  ['Invalid MT940 date', 'mt942Other'],
  ['Incomplete MT940 entry', 'mt942Other'],
  ['Invalid MT940 statement frame', 'mt942Other'],
  [`Expected Decimal token at position 7, after '${privateCanary}'...`, 'mt942Other'],
  ['Invalid MT942 statement frame ', 'mt942Other'],
  [privateCanary, 'mt942Other'],
] as const)('maps the MT942 parser cause %j to %s', (message, source) => {
  expect(failureSource(wrappedPending(new SyntaxError(message)), 'library')).toBe(source);
});

test.each([
  ['Invalid MT940 statement frame', 'mt940Frame'],
  ['Unexpected MT940 statement field', 'mt940Frame'],
  ['Incomplete MT940 entry', 'mt940Entry'],
  ['Incomplete MT940 statement', 'mt940Statement'],
  ['MT940 transaction has no statement', 'mt940Statement'],
  ['Invalid MT940 date', 'mt940Date'],
  [`Expected Decimal token at position 7, after '${privateCanary}'...`, 'mt940Token'],
  ['Expected ', 'mt940Token'],
  ['Invalid MT940 statement frame ', 'mt940Other'],
  ['invalid MT940 date', 'mt940Other'],
  ['expected Decimal token', 'mt940Other'],
  [' Expected Decimal token', 'mt940Other'],
  [privateCanary, 'mt940Other'],
] as const)('maps the MT940 parser cause %j to %s', (message, source) => {
  expect(failureSource(wrapped(new SyntaxError(message)), 'library')).toBe(source);
});

test.each([
  ['the MT940 wrapper without a cause', 'library', 'mt940Other', wrapped()],
  ['the MT940 wrapper with a text cause', 'library', 'mt940Other', wrapped('Invalid MT940 date')],
  ['the MT940 wrapper with a non-error cause', 'library', 'mt940Other', wrapped({ message: 'Invalid MT940 date' })],
  ['the CAMT wrapper', 'library', 'camt', new Error('CAMT statement parsing failed')],
  ['the CAMT pending wrapper', 'library', 'camtPending', new Error('CAMT pending parsing failed')],
  ['the MT942 wrapper without a cause', 'library', 'mt942Other', wrappedPending()],
  ['the MT942 wrapper with a text cause', 'library', 'mt942Other', wrappedPending('Invalid MT942 statement frame')],
  ['an unwrapped MT942 parser error', 'library', 'library', new SyntaxError('Invalid MT942 statement frame')],
  ['a near-miss pending wrapper', 'library', 'library', new Error('CAMT pending parsing failed.')],
  ['an MT942 wrapper from the reader', 'reader', 'reader', wrappedPending(new SyntaxError('Invalid MT942 statement frame'))],
  ['an unwrapped MT940 parser error', 'library', 'library', new SyntaxError('Invalid MT940 date')],
  ['an unwrapped token error', 'library', 'library', new SyntaxError('Expected Decimal token')],
  [
    'a near-miss wrapper',
    'library',
    'library',
    new Error('MT940 statement parsing failed.', { cause: new SyntaxError('Invalid MT940 date') }),
  ],
  ['another library error', 'library', 'library', new Error(privateCanary)],
  ['a thrown text', 'library', 'library', privateCanary],
  ['a reader error', 'reader', 'reader', new Error(privateCanary)],
  ['an MT940 wrapper from the reader', 'reader', 'reader', wrapped(new SyntaxError('Invalid MT940 date'))],
] as const)('maps %s from the %s to %s', (_name, origin: FailureOrigin, source, error: unknown) => {
  expect(failureSource(error, origin)).toBe(source);
});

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
  const exchangesSeen: string[] = [];
  const arm =
    (exchange: FinTSTransport): FinTSTransport =>
    async (url, wire) => {
      const reply = await exchange(url, wire);
      if (exchangesSeen.push(wire) === armAfterExchange) armed = true;
      return reply;
    };
  const bank = fakeIngBank(scenario);
  const events: DiagnosticEvent[] = [];
  try {
    const result = await createIngReader(fakeIng, arm(bank.exchange), fakeNow, (event) => {
      events.push(event);
    })(fakeWindow);
    return { result, events, seen: bank.seen, throws };
  } finally {
    spy.mockRestore();
  }
}

test('names a throwing SDK helper during account selection as a library failure', async () => {
  const { result, events, seen, throws } = await withThrowingSdkHelper('isAccountTransactionSupported', 'initial', 2);
  expect(throws).toBeGreaterThan(0);
  expect(seen).toEqual(['HKSYN', 'HKEND']);
  expect(result).toEqual({ kind: 'failed', authRejected: false, reason: 'unexpectedError' });
  expect(stageEvents(events)).toEqual([{ kind: 'stage', phase: 'synchronization', source: 'library' }]);
  expect(JSON.stringify(events)).not.toContain(privateCanary);
});

test('names a throwing SDK helper inside the statement order check as a library failure', async () => {
  const { result, events, seen, throws } = await withThrowingSdkHelper('isAccountTransactionSupported', 'type-absent', 3);
  expect(throws).toBeGreaterThan(0);
  expect(seen).toEqual(['HKSYN', 'HKEND', 'HKIDN']);
  expect(result).toEqual({ kind: 'incomplete', reason: 'unexpectedError' });
  expect(stageEvents(events)).toEqual([{ kind: 'stage', phase: 'statement', source: 'library' }]);
  expect(JSON.stringify(events)).not.toContain(privateCanary);
});

test('names a primitive thrown by an SDK helper as a library failure', async () => {
  const { result, events, throws } = await withThrowingSdkHelper('isAccountTransactionSupported', 'initial', 2, privateCanary);
  expect(throws).toBeGreaterThan(0);
  expect(result).toEqual({ kind: 'failed', authRejected: false, reason: 'unexpectedError' });
  expect(stageEvents(events)).toEqual([{ kind: 'stage', phase: 'synchronization', source: 'library' }]);
  expect(JSON.stringify(events)).not.toContain(privateCanary);
});

test('labels each read by its own origin when two reads throw the same object', async () => {
  const shared = new Error(privateCanary);
  const helper = await withThrowingSdkHelper('isAccountTransactionSupported', 'initial', 2, shared);
  expect(stageEvents(helper.events)).toEqual([{ kind: 'stage', phase: 'synchronization', source: 'library' }]);
  const events: DiagnosticEvent[] = [];
  const result = await createIngReader(
    fakeIng,
    fakeIngBank('initial').exchange,
    () => {
      throw shared;
    },
    (event) => {
      events.push(event);
    },
  )(fakeWindow);
  expect(result).toEqual({ kind: 'failed', authRejected: false, reason: 'unexpectedError' });
  expect(stageEvents(events)).toEqual([{ kind: 'stage', phase: 'synchronization', source: 'reader' }]);
});

test.each([
  ['sepa-iban-only', 5, { kind: 'failed', authRejected: false, reason: 'unexpectedError' }, 'discovery'],
  ['sepa-refresh', 0, { kind: 'incomplete', reason: 'unexpectedError' }, 'statement'],
] as const)('%s: names a throwing account lookup in the SDK as a library failure', async (scenario, armAfter, expected, phase) => {
  const { result, events, throws } = await withThrowingSdkHelper('matchBankAccount', scenario, armAfter);
  expect(throws).toBe(1);
  expect(result).toEqual(expected);
  expect(stageEvents(events)).toEqual([{ kind: 'stage', phase, source: 'library' }]);
  expect(JSON.stringify(events)).not.toContain(privateCanary);
});

async function withThrowingLookup<T>(segmentId: string, body: () => Promise<T>) {
  const original = Message.prototype.findAllSegments;
  let throws = 0;
  const spy = spyOn(Message.prototype, 'findAllSegments').mockImplementation(function (this: Message, id: string) {
    if (id !== segmentId || throws > 0) return original.call(this, id);
    throws++;
    throw new Error(privateCanary);
  } as never);
  try {
    return { value: await body(), throws };
  } finally {
    spy.mockRestore();
  }
}

test.each([
  ['HNHBS', { kind: 'failed', authRejected: false, reason: 'unexpectedError' }, 'synchronization', []],
  ['HIKAZ', { kind: 'incomplete', reason: 'unexpectedError' }, 'statement', ['HKSYN', 'HKEND', 'HKIDN', 'HKKAZ']],
] as const)('names a throwing %s segment lookup as a library failure', async (segmentId, expected, phase, seen) => {
  const plain = await withThrowingLookup(segmentId, () => run('initial', 'mt940'));
  const traced = await withThrowingLookup(segmentId, () => trace('initial'));
  expect([plain.throws, traced.throws]).toEqual([1, 1]);
  expect(plain.value.result).toEqual(expected);
  expect(plain.value.seen).toEqual([...seen]);
  expect(traced.value.result).toEqual(expected);
  expect(stageEvents(traced.value.events)).toEqual([{ kind: 'stage', phase, source: 'library' }]);
  expect(JSON.stringify(traced.value.events)).not.toContain(privateCanary);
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
const framed = (frame: unknown, message = 'Unexpected MT940 statement field') =>
  wrapped(Object.assign(new SyntaxError(message), { frame }));
const textFrame = {
  statement: privateCanary,
  line: privateCanary,
  lines: privateCanary,
  expected: privateCanary,
  kind: privateCanary,
  previous: privateCanary,
  endings: privateCanary,
};

test.each([
  ['free text in every field', textFrame],
  [
    'near-miss values',
    {
      statement: 0,
      line: 100001,
      lines: 1.5,
      expected: 'Closing',
      kind: `:86:${privateCanary}`,
      previous: ':86:\n',
      endings: 'crlf ',
    },
  ],
  [
    'numbers as text and labels with values',
    { statement: '2', line: -1, lines: Number.NaN, expected: 'end ', kind: ':6:', previous: 'blank\n', endings: 'CRLF' },
  ],
  ['wrapped values', { statement: [1], line: { valueOf: () => 1 }, lines: 2n, expected: ['end'], kind: [':20:'], previous: null }],
  ['no object', privateCanary],
  ['no frame', undefined],
])('prints every field of a frame with %s as unknown', (_name, frame) => {
  const summary = frameSummary(framed(frame));
  expect(summary).toEqual(unknownFrame);
  expect(Object.isFrozen(summary)).toBe(true);
  expect(JSON.stringify(summary)).not.toContain(privateCanary);
});

test.each([
  ['mt940Frame', 'floor', 'unknown'],
  ['mt940Frame', 'opening', 'opening'],
  ['mt942Frame', 'floor', 'floor'],
  ['mt942Frame', 'opening', 'unknown'],
  ['mt942Frame', 'closing', 'unknown'],
  ['mt942Frame', 'end', 'end'],
] as const)('%s accepts the expected rule %s as %s', (kind, rule, expected) => {
  const frame = { statement: 1, line: 6, lines: 11, expected: rule, kind: ':13D:', previous: ':28C:', endings: 'crlf' };
  const summary = frameSummary(wrappedPending(Object.assign(new SyntaxError('Unexpected MT942 statement field'), { frame })), kind);
  expect(summary).toEqual({ kind, statement: 1, line: 6, lines: 11, expected, found: ':13D:', previous: ':28C:', endings: 'crlf' });
  expect(Object.isFrozen(summary)).toBe(true);
});

test('prints every field of a forged MT942 frame as unknown', () => {
  const summary = frameSummary(
    wrappedPending(Object.assign(new SyntaxError('Unexpected MT942 statement field'), { frame: textFrame })),
    'mt942Frame',
  );
  expect(summary).toEqual({ ...unknownFrame, kind: 'mt942Frame' });
  expect(JSON.stringify(summary)).not.toContain(privateCanary);
});

test('reports a forged MT942 frame from the library as unknown fields', async () => {
  const cause = Object.assign(new SyntaxError('Invalid MT942 statement frame'), { frame: textFrame });
  const spy = spyOn(FinTSClient.prototype, 'getAccountStatements').mockRejectedValue(wrappedPending(cause));
  const { result, events } = await withFailingLibrary(spy, () => trace('initial'));
  expect(result).toEqual({ kind: 'incomplete', reason: 'unexpectedError' });
  expect(events.slice(-2)).toEqual([
    { kind: 'stage', phase: 'statement', source: 'mt942Frame' },
    { ...unknownFrame, kind: 'mt942Frame' },
  ]);
  expect(events.every(everyObjectFrozen)).toBe(true);
  expect(JSON.stringify(events)).not.toContain(privateCanary);
});

test('keeps the valid fields of a partly forged frame', () => {
  const frame = { ...textFrame, statement: 100000, line: 1, lines: 0, kind: ':62F:', previous: 'dashText', endings: 'mixed' };
  expect(frameSummary(framed(frame))).toEqual({
    ...unknownFrame,
    statement: 100000,
    line: 1,
    lines: 0,
    found: ':62F:',
    previous: 'dashText',
    endings: 'mixed',
  });
});

test.each([
  ['colonText', 'colonText'],
  ['a line of zero', { line: 0 }],
  ['a statement of zero', { statement: 0 }],
  ['negative lines', { lines: -1 }],
  ['too many lines', { lines: 100001 }],
] as const)('validates %s', (_name, change) => {
  const valid = { statement: 1, line: 1, lines: 1, expected: 'end', kind: 'none', previous: 'none', endings: 'none' };
  const summary = frameSummary(framed(typeof change === 'string' ? { ...valid, kind: change, previous: change } : { ...valid, ...change }));
  if (typeof change === 'string') expect([summary.found, summary.previous]).toEqual(['colonText', 'colonText']);
  else for (const key of Object.keys(change)) expect(summary[key as keyof typeof summary]).toBe('unknown');
});

test('prints a frame whose fields throw as unknown', () => {
  const throwing = new Proxy(
    {},
    {
      get: () => {
        throw new Error(privateCanary);
      },
    },
  );
  expect(frameSummary(framed(throwing))).toEqual(unknownFrame);
  const cause = new SyntaxError('Unexpected MT940 statement field');
  Object.defineProperty(cause, 'frame', {
    get: () => {
      throw new Error(privateCanary);
    },
  });
  expect(frameSummary(wrapped(cause))).toEqual(unknownFrame);
});

test('reports a forged frame from the library as unknown fields', async () => {
  const spy = spyOn(FinTSClient.prototype, 'getAccountStatements').mockRejectedValue(framed(textFrame));
  const { result, events } = await withFailingLibrary(spy, () => trace('initial'));
  expect(result).toEqual({ kind: 'incomplete', reason: 'unexpectedError' });
  expect(events.slice(-2)).toEqual([{ kind: 'stage', phase: 'statement', source: 'mt940Frame' }, unknownFrame]);
  expect(events.every(everyObjectFrozen)).toBe(true);
  expect(JSON.stringify(events)).not.toContain(privateCanary);
});

test.each([
  ['Incomplete MT940 entry', 'mt940Entry'],
  ['Invalid MT940 date', 'mt940Date'],
] as const)('reports no frame for a %s cause that carries one', async (message, source) => {
  const frame = { statement: 1, line: 1, lines: 1, expected: 'end', kind: 'none', previous: 'none', endings: 'none' };
  const spy = spyOn(FinTSClient.prototype, 'getAccountStatements').mockRejectedValue(framed(frame, message));
  const { events } = await withFailingLibrary(spy, () => trace('initial'));
  expect(stageEvents(events)).toEqual([{ kind: 'stage', phase: 'statement', source }]);
  expect(frameEvents(events)).toEqual([]);
});

test('reports no frame when the reader throws a frame error itself', async () => {
  let calls = 0;
  const clock = () => {
    if (++calls === 2) throw framed({ statement: 1, line: 1, lines: 1, expected: 'end', kind: 'none', previous: 'none', endings: 'none' });
    return fakeNow();
  };
  const events: DiagnosticEvent[] = [];
  await createIngReader(fakeIng, fakeIngBank('initial').exchange, clock, (event) => {
    events.push(event);
  })(fakeWindow);
  expect(stageEvents(events)).toEqual([{ kind: 'stage', phase: 'balance', source: 'reader' }]);
  expect(frameEvents(events)).toEqual([]);
});
