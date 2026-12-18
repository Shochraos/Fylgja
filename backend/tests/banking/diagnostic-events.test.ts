import { expect, test } from 'bun:test';
import type { Segment } from 'lib-fints';
import { CustomerMessage, Message } from 'lib-fints';
import { fakeExtraAccounts, fakeIng, foreignCurrency, otherBankCode, privateCanary } from '../../src/banking/fints/fake-ing-bank';
import type { DiagnosticEvent } from '../../src/banking/fints/ing-reader';
import { summarizeMessage } from '../../src/banking/fints/ing-reader';
import { createIngTransport, ingFinTsUrl } from '../../src/banking/fints/ing-transport';
import {
  acceptedSummary,
  accountEvents,
  checking,
  everyObjectFrozen,
  exchangeEvents,
  failedFields,
  formatsFor,
  frameEvents,
  json,
  orderExchanges,
  readWith,
  scenarios,
  stageEvents,
  trace,
  type Wrap,
  withLength,
} from '../fixtures/reader-trace';
import { businessOrderBundledIntoSynchronization, headerOf, orderInSynchronizationDialog } from '../fixtures/sync-dialog';

const matching = { messageNumber: true, dialog: true, reference: { messageNumber: true, dialog: true } };
const unavailable = { messageNumber: false, dialog: false, reference: { messageNumber: false, dialog: false } };
const setupFailure = { kind: 'failed', authRejected: false, reason: 'replyUncorrelated' } as const;
const statementFailure = { kind: 'incomplete', reason: 'replyUncorrelated' } as const;
const wireSecrets = ['INGFAKE', 'FAKE-ING-SYSTEM', fakeIng.userId, fakeIng.iban, privateCanary];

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

const alterReply =
  (call: number, edit: (reply: string) => string): Wrap =>
  (exchange) => {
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
const renameSegment =
  (from: string, to: string): Wrap =>
  (exchange) =>
  async (url, wire) =>
    (await exchange(url, wire)).replace(`${from}:`, `${to}:`);

test('a diagnostics callback never changes the result or the messages sent, even when it throws or mutates every event', async () => {
  for (const scenario of scenarios) {
    for (const format of formatsFor(scenario)) {
      const plain = await readWith(scenario, format);
      const traced = await readWith(scenario, format, () => undefined);
      expect(json(traced.result)).toBe(json(plain.result));
      expect(traced.seen).toEqual(plain.seen);
      let calls = 0;
      const vandalized = await readWith(scenario, format, (event) => {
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

test('every read traces frozen labels only, a stage exactly for unexpectedError and statementUnreadable and a failed account field exactly for accountNotSupported', async () => {
  const secrets = [
    ...wireSecrets,
    fakeIng.pin,
    fakeIng.productId,
    '0000000042',
    '0000000043',
    '0000000044',
    fakeExtraAccounts.listed.iban,
    fakeExtraAccounts.discovered.iban,
    foreignCurrency,
    otherBankCode,
  ];
  let traced = 0;
  let unexpected = 0;
  for (const scenario of scenarios) {
    for (const format of formatsFor(scenario)) {
      const { result, events } = await trace(scenario, format);
      traced += events.length;
      expect(events.every(everyObjectFrozen)).toBe(true);
      const text = JSON.stringify(events);
      for (const secret of secrets) expect(text).not.toContain(secret);

      const failures = events.filter((event) => event.kind === 'failure');
      expect(failures.length).toBeLessThanOrEqual(1);
      if (failures.length > 0) expect(['replyUncorrelated', 'pendingIncomplete']).toContain('reason' in result ? result.reason : '');
      if (scenario === 'missing')
        expect({ result, failures }).toEqual({ result: { kind: 'incomplete', reason: 'statementSequenceBroken' }, failures: [] });
      const isUnexpected = 'reason' in result && (result.reason === 'unexpectedError' || result.reason === 'statementUnreadable');
      if (isUnexpected) unexpected++;
      expect(stageEvents(events)).toHaveLength(isUnexpected ? 1 : 0);
      const framed = stageEvents(events).flatMap((event) =>
        event.kind === 'stage' && (event.source === 'mt940Frame' || event.source === 'mt942Frame') ? [event.source] : [],
      );
      expect(frameEvents(events).map((event) => event.kind)).toEqual(framed);

      const summaries = accountEvents(events);
      if (result.kind === 'complete') expect(summaries.length).toBeGreaterThan(0);
      const rejected = 'reason' in result && result.reason === 'accountNotSupported';
      if (rejected) expect(summaries.length).toBeGreaterThan(0);
      for (const [index, event] of summaries.entries()) {
        const last = index === summaries.length - 1;
        expect(json(event) === json(acceptedSummary(scenario))).toBe(!(rejected && last));
        expect(failedFields(event).length > 0).toBe(rejected && last);
      }
    }
  }
  expect(traced).toBeGreaterThan(scenarios.length);
  expect(unexpected).toBeGreaterThan(0);
});

test.each([
  ['initial', 'mt940'],
  ['initial', 'camt'],
  ['literal-message-ref', 'mt940'],
  ['literal-message-ref', 'camt'],
] as const)(
  'traces every exchange of a complete read (%s, %s) with matching headers, envelopes and the account before each order',
  async (scenario, format) => {
    const starts: { readonly call: number; readonly start: boolean; readonly header: RegExpMatchArray | null }[] = [];
    let calls = 0;
    const recordStarts: Wrap = (exchange) => async (url, wire) => {
      const reply = await exchange(url, wire);
      const start = wire.includes('HKIDN:');
      if (++calls === 1 || start) starts.push({ call: calls, start, header: reply.match(headerFields) });
      return reply;
    };
    const { result, events } = await trace(scenario, format, recordStarts);
    expect(result.kind).toBe('complete');
    expect(starts[0]?.call).toBe(1);
    expect(starts.every(({ start }) => start)).toBe(true);
    for (const { header } of starts) {
      const dialogId = header?.[2];
      expect(dialogId).toBeString();
      expect(dialogId).not.toBe('0');
      const reference = header?.[4] === undefined ? undefined : `${header[4]}:${header[5]}`;
      expect(reference).toBe(scenario === 'literal-message-ref' ? '0:1' : `${dialogId}:1`);
    }

    expect(events.every((event) => event.kind === 'exchange' || event.kind === 'account')).toBe(true);
    const exchanges = exchangeEvents(events);
    expect(exchanges.map((event) => event.index)).toEqual(exchanges.map((_event, index) => index + 1));
    expect(exchanges[0]?.sent.map((segment) => segment.id)).toEqual(expect.arrayContaining(['HKIDN', 'HKVVB', 'HKSYN']));
    for (const event of exchanges) {
      expect(event.header).toEqual(matching);
      expect(event.sent.slice(0, 4).map((segment) => [segment.id, segment.nr])).toEqual([
        ['HNHBK', 1],
        ['HNVSK', 998],
        ['HNVSD', 999],
        ['HNSHK', 2],
      ]);
      expect(event.sent.filter((segment) => segment.id === 'HNVSK' || segment.id === 'HNVSD')).toHaveLength(2);
      expect(event.reply.some((segment) => segment.id === 'HNVSK' || segment.id === 'HNVSD')).toBe(false);
      for (const segment of [...event.sent, ...event.reply]) {
        expect(Object.hasOwn(segment, 'codes')).toBe(segment.id === 'HIRMG' || segment.id === 'HIRMS');
      }
    }
    const general = exchanges.flatMap((event) => event.reply.filter((segment) => segment.id === 'HIRMG'));
    expect(general.some((segment) => segment.codes?.includes(20) || segment.codes?.includes(10))).toBe(true);
    const replyIds = exchanges.flatMap((event) => event.reply.map((segment) => segment.id));
    expect(replyIds).toEqual(expect.arrayContaining(format === 'mt940' ? ['HIKAZS', 'HISALS', 'HIPINS'] : ['HICAZS', 'HISALS', 'HIPINS']));
    expect(replyIds).not.toContain('?');

    const orders = orderExchanges(events);
    expect(orders.length).toBeGreaterThan(0);
    expect(accountEvents(events)).toEqual(Array.from({ length: orders.length + 1 }, () => checking));
    for (const order of orders) expect(events[events.indexOf(order) - 1]).toEqual(checking);
    const first = events.findIndex((event) => event.kind === 'account');
    const sync = exchanges.find((event) => event.sent.some((segment) => segment.id === 'HKSYN'));
    expect(first).toBeGreaterThan(events.indexOf(sync as DiagnosticEvent));
    expect(first).toBeLessThan(events.indexOf(orders[0] as DiagnosticEvent));

    if (scenario === 'initial' && format === 'mt940') {
      const statementReply = exchanges.find((event) => event.sent.some((segment) => segment.id === 'HKKAZ'));
      const ref = statementReply?.sent.find((segment) => segment.id === 'HKKAZ')?.nr;
      if (typeof ref !== 'number') throw new Error('no statement order number');
      expect(statementReply?.reply).toContainEqual({ id: 'HIRMS', nr: 3, ref, codes: [3040] });
      expect(statementReply?.reply).toContainEqual({ id: 'HIKAZ', nr: 4, ref });
      expect(statementReply?.reply).toContainEqual({ id: 'HIRMG', nr: 2, codes: [10] });
    }
  },
);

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

const paddedZeroDialog = alterReply(
  1,
  editHeader((_dialogId, msgNr) => headerText(' 0', msgNr, [' 0', msgNr])),
);

test.each([
  ['uncorrelated', 'uncorrelated', undefined, statementFailure, 'orderReplyReference', undefined],
  ['wrong-message-ref', 'wrong-message-ref', undefined, statementFailure, 'messageReference', { messageNumber: false, dialog: true }],
  ['uncorrelated-auth', 'uncorrelated-auth', undefined, statementFailure, 'feedbackReference', undefined],
  ['uncorrelated-message-refusal', 'uncorrelated-message-refusal', undefined, setupFailure, 'feedbackReference', undefined],
  ['unrequested-system-id', 'unrequested-system-id', undefined, statementFailure, 'synchronizationUnrequested', undefined],
  ['wrong-system-ref', 'wrong-system-ref', undefined, setupFailure, 'synchronizationReference', undefined],
  [
    'an account reply without its order',
    'initial',
    alterReply(2, beforeTrailer('HISPA:3:3+J:DE43500105170000000041:INGDDEFFXXX:0000000041::280:50010517')),
    setupFailure,
    'orderReplyMissing',
    undefined,
  ],
  ['another message number', 'initial', alterReply(1, withMessageNumber(2)), setupFailure, 'messageNumber', undefined],
  ['another dialog ID', 'initial', alterReply(2, unreferenced(withDialog('INGFAKE-02'))), setupFailure, 'dialogId', undefined],
  ['a challenge reference', 'initial', alterReply(1, beforeTrailer('HITAN:12:7:777+4')), setupFailure, 'challengeReference', undefined],
  ['a dialog that never opened', 'initial', alterReply(1, unreferenced(withDialog('0'))), setupFailure, 'dialogNotOpened', undefined],
  ['an extra continuation mark', 'initial', alterReply(4, extraMark), statementFailure, 'continuationCount', undefined],
  [
    'a dialog-start reply referring to another dialog',
    'initial',
    alterReply(1, referenceDialog('OTHER-ID')),
    setupFailure,
    'messageReference',
    { messageNumber: true, dialog: false },
  ],
  [
    'a statement dialog-start reply referring to another dialog',
    'initial',
    alterReply(3, referenceDialog('OTHER-ID')),
    statementFailure,
    'messageReference',
    { messageNumber: true, dialog: false },
  ],
  [
    'a later reply referring to dialog 0',
    'initial',
    alterReply(2, referenceDialog('0')),
    setupFailure,
    'messageReference',
    { messageNumber: true, dialog: false },
  ],
  [
    'a later statement reply referring to dialog 0',
    'initial',
    alterReply(4, referenceDialog('0')),
    statementFailure,
    'messageReference',
    { messageNumber: true, dialog: false },
  ],
  [
    'a dialog-start reply referring to another message number',
    'initial',
    alterReply(
      1,
      withReference(([dialogId]) => [dialogId, '2']),
    ),
    setupFailure,
    'messageReference',
    { messageNumber: false, dialog: true },
  ],
  [
    'a dialog-start reply referring to another message in another dialog',
    'initial',
    alterReply(
      1,
      withReference(() => ['OTHER-ID', '2']),
    ),
    setupFailure,
    'messageReference',
    { messageNumber: false, dialog: false },
  ],
  [
    'a later reply referring to its own dialog after a request with dialog ID 0',
    'initial',
    paddedZeroDialog,
    setupFailure,
    'messageReference',
    { messageNumber: true, dialog: false },
  ],
] as const)('names the failed correlation check after %s as the last event', async (_name, scenario, wrap, expected, detail, reference) => {
  const plain = await readWith(scenario, 'mt940', undefined, wrap);
  const { result, events, seen } = await trace(scenario, 'mt940', wrap);
  expect(plain.result).toEqual(expected);
  expect(json(result)).toBe(json(plain.result));
  expect(seen).toEqual(plain.seen);
  expect(events.at(-1)).toEqual({ kind: 'failure', reason: 'replyUncorrelated', detail });
  expect(events.filter((event) => event.kind === 'failure')).toHaveLength(1);
  const exchanges = exchangeEvents(events);
  expect(exchanges.map((event) => event.index)).toEqual(exchanges.map((_event, index) => index + 1));
  if (reference) {
    expect(events.at(-2)).toEqual(exchanges.at(-1));
    expect(exchanges.at(-1)?.header).toEqual({ messageNumber: true, dialog: true, reference });
  }
  const text = JSON.stringify(events);
  for (const secret of ['OTHER-ID', ...wireSecrets]) expect(text).not.toContain(secret);
});

test('sends dialog ID 0 until the bank opens a dialog, so a padded zero dialog ID stays unopened', async () => {
  const sentDialogs: string[] = [];
  const recordSent: Wrap = (exchange) => async (url, wire) => {
    sentDialogs.push(wire.match(/^HNHBK:1:3\+\d{12}\+300\+([^+']+)\+/)?.[1] ?? '?');
    return exchange(url, wire);
  };
  const plain = await readWith('initial', 'mt940', undefined, (exchange) => recordSent(paddedZeroDialog(exchange)));
  expect(plain.result).toEqual(setupFailure);
  expect(sentDialogs).toEqual(['0', '0']);
  expect(plain.seen).toEqual(['HKSYN', 'HKEND']);
  const { events } = await trace('initial', 'mt940', paddedZeroDialog);
  const exchanges = exchangeEvents(events);
  expect(exchanges[0]?.header).toEqual(matching);
  expect(exchanges[1]?.sent.map((segment) => segment.id)).toContain('HKEND');
});

test('the simulated bank aborts any order inside the synchronization dialog, which the trace shows under a mismatched message number', async () => {
  const abortSummary = [
    { id: 'HNHBK', nr: 1 },
    { id: 'HIRMG', nr: 2, codes: [9800, 9120] },
    { id: 'HNHBS', nr: 3 },
  ];
  for (const order of ['HKSPA', 'HKKAZ', 'HKCAZ', 'HKSAL', 'HKTAB'] as const) {
    const { sent, reply, seen } = await orderInSynchronizationDialog(order);
    expect(summarizeMessage(Message.decode(reply), reply)).toEqual(abortSummary);
    expect({ sameDialog: headerOf(reply).dialogId === sent.dialogId, msgNr: headerOf(reply).msgNr }).toEqual({
      sameDialog: true,
      msgNr: 9999,
    });
    expect(seen).toEqual(['HKSYN', order]);
  }
  const bundled = await businessOrderBundledIntoSynchronization();
  expect(summarizeMessage(Message.decode(bundled.request)).map((segment) => segment.id)).toEqual(
    expect.arrayContaining(['HKIDN', 'HKVVB', 'HKSYN', 'HKSPA']),
  );
  expect(summarizeMessage(Message.decode(bundled.reply), bundled.reply)).toEqual(abortSummary);
  expect({ sameDialog: headerOf(bundled.reply).dialogId === bundled.sent.dialogId, msgNr: headerOf(bundled.reply).msgNr }).toEqual({
    sameDialog: true,
    msgNr: 9999,
  });
  expect(bundled.seen).toEqual(['HKSYN', 'HKSPA']);

  const { reply: abort } = await orderInSynchronizationDialog('HKSPA');
  const { result, events } = await trace(
    'initial',
    'mt940',
    alterReply(2, () => abort),
  );
  expect(result).toEqual(setupFailure);
  expect(events.at(-1)).toEqual({ kind: 'failure', reason: 'replyUncorrelated', detail: 'messageNumber' });
  const second = exchangeEvents(events)[1];
  expect(second?.reply).toEqual(abortSummary);
  expect(second?.header).toEqual({ messageNumber: false, dialog: true, reference: { messageNumber: false, dialog: true } });
});

test.each([1, 3, 4, 'every'] as const)('accepts a reply without a reference message at exchange %p', async (call) => {
  const stripAll: Wrap = (exchange) => async (url, wire) => withLength(withoutReference(await exchange(url, wire)));
  const { result, events } = await trace('initial', 'mt940', call === 'every' ? stripAll : alterReply(call, withoutReference));
  expect(result.kind).toBe('complete');
  const exchanges = exchangeEvents(events);
  expect(exchanges.map((event) => event.header.reference)).toEqual(
    exchanges.map((event) => (call === 'every' || event.index === call ? 'absent' : { messageNumber: true, dialog: true })),
  );
  expect(events.some((event) => event.kind === 'failure')).toBe(false);
  if (call === 'every') {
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
  }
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
  (failure: () => Promise<unknown>, call: number): Wrap =>
  (exchange) => {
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
] as const)('traces the transport failure %p at exchange %p as an exchange without a reply', async (transport, call, failure, reason) => {
  const plain = await readWith('initial', 'mt940', undefined, failingAt(failure, call));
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
  expect(last?.header).toEqual(unavailable);
  expect(last?.sent.length).toBeGreaterThan(0);
  expect(JSON.stringify(events)).not.toContain(privateCanary);
  expect(events.every(everyObjectFrozen)).toBe(true);
});

test('traces an undecodable reply as empty with failed header checks, and a decoded reply failing the envelope check with its segments', async () => {
  const garbage = await trace('init-garbage');
  expect(garbage.result).toEqual({ kind: 'failed', authRejected: true, reason: 'loginReplyUnreadable' });
  const last = garbage.events.at(-1);
  expect(last?.kind).toBe('exchange');
  if (last?.kind !== 'exchange') return;
  expect(last.index).toBe(exchangeEvents(garbage.events).length);
  expect(last.sent.map((segment) => segment.id)).toContain('HKIDN');
  expect(last.reply).toEqual([]);
  expect(last.header).toEqual(unavailable);

  const breakFirstTrailer: Wrap = (exchange) => async (url, wire) => {
    const reply = await exchange(url, wire);
    if (!wire.includes('HKSYN:')) return reply;
    const broken = reply.replace(/(HNHBS:\d+:1\+)(\d)'$/, (_match, head: string, nr: string) => `${head}${(Number(nr) % 9) + 1}'`);
    if (broken === reply) throw new Error('fixture trailer not found');
    return broken;
  };
  const plain = await readWith('initial', 'mt940', undefined, breakFirstTrailer);
  expect(plain.result).toEqual({ kind: 'failed', authRejected: true, reason: 'loginReplyUnreadable' });
  const { result, events } = await trace('initial', 'mt940', breakFirstTrailer);
  expect(json(result)).toBe(json(plain.result));
  expect(events).toHaveLength(1);
  const [event] = exchangeEvents(events);
  expect(event?.index).toBe(1);
  expect(event?.header).toEqual(matching);
  expect(event?.reply.map((segment) => segment.id)).toEqual(expect.arrayContaining(['HNHBK', 'HIRMG', 'HISYN', 'HNHBS']));
});

const withEnvelope: Wrap = (exchange) => async (url, wire) => {
  const reply = await exchange(url, wire);
  const envelope = wire.match(/'(HNVSK:998:3\+.*?')HNVSD:999:/s)?.[1];
  const parts = reply.match(/^(HNHBK:[^']*')(.*)(HNHBS:[^']*')$/s);
  if (!envelope || !parts) throw new Error('fixture envelope not found');
  const [, head, inner, trailer] = parts;
  return withLength(`${head}${envelope}HNVSD:999:1+@${inner?.length}@${inner}'${trailer}`);
};

test('traces reply segments by their FinTS ID, an unknown one by its wire ID, any other as ?, and the envelope of encrypted replies', async () => {
  for (const id of ['HIxyz', 'HIkazs', 'HIKAZSX', 'HI1AZ', 'MAIER', 'HXABC', 'DIPINS', 'HIkaz']) {
    const { events } = await trace('initial', 'mt940', renameSegment('HIKIM', id));
    expect(exchangeEvents(events).flatMap((event) => event.reply)).toContainEqual({ id: '?', nr: 11 });
    expect(JSON.stringify(events)).not.toContain(id);
  }
  const unknown = await trace('initial', 'mt940', renameSegment('HIKIM', 'HIXYZ'));
  expect(exchangeEvents(unknown.events).flatMap((event) => event.reply)).toContainEqual({ id: 'HIXYZ', nr: 11 });

  const plain = await readWith('initial', 'mt940');
  const encrypted = await trace('initial', 'mt940', withEnvelope);
  expect(json(encrypted.result)).toBe(json(plain.result));
  const exchanges = exchangeEvents(encrypted.events);
  expect(exchanges).toHaveLength(plain.seen.length);
  for (const event of exchanges) {
    expect(event.reply.slice(0, 4).map((segment) => [segment.id, segment.nr])).toEqual([
      ['HNHBK', 1],
      ['HNVSK', 998],
      ['HNVSD', 999],
      ['HIRMG', 2],
    ]);
  }
  expect(JSON.stringify(encrypted.events)).not.toContain(fakeIng.userId);
});

function encryptedMessage() {
  const message = new CustomerMessage('SYNTHETIC-DIALOG', 3);
  message.sign(280, '50010517', 'synthetic-user', 'synthetic-pin', 'synthetic-system');
  message.addSegment({ header: { segId: 'HIRMG', segNr: 0, version: 2 }, answers: [{ code: 10, text: 'Fixture' }] } as Segment);
  message.addSegment({
    header: { segId: 'HIRMS', segNr: 0, version: 2, refSegNr: 3 },
    answers: [{ code: 20, text: 'Fixture' }],
  } as Segment);
  return message.encode();
}

test('summarizes any decoded message to bounded numbers, answer codes and FinTS-shaped segment IDs only', () => {
  const feedback = {
    header: { segId: 'HIRMS', segNr: Number.NaN, version: 2, refSegNr: 1000 },
    answers: [{ code: 10000 }, { code: 20 }, { code: -1 }, { code: 12.5 }],
  };
  const general = { header: { segId: 'HIRMG', segNr: 1000, version: 2, refSegNr: -1 }, answers: [{ code: 9999 }, { code: 0 }] };
  const segments: Segment[] = [
    feedback,
    general,
    { header: { segId: 'HIKAZ', segNr: -1, version: 6, refSegNr: 12.5 } },
    { header: { segId: 'HIKAZ', segNr: 12.5, version: 6, refSegNr: Number.NaN } },
    { header: { segId: 'HIKAZ', segNr: 0, version: 6, refSegNr: 0 } },
    { header: { segId: 'HISAL', segNr: 999, version: 6, refSegNr: 1 } },
  ];
  expect(summarizeMessage(new Message(segments))).toStrictEqual([
    { id: 'HIRMS', nr: null, codes: [20] },
    { id: 'HIRMG', nr: null, codes: [9999, 0] },
    { id: 'HIKAZ', nr: null },
    { id: 'HIKAZ', nr: null },
    { id: 'HIKAZ', nr: null },
    { id: 'HISAL', nr: 999, ref: 1 },
  ]);
  const segmentWith = (segId: string): Segment => ({ header: { segId, segNr: 5, version: 1 } });
  for (const id of ['HIKAZS', 'HISALS', 'HIPINS', 'HITANS', 'HNVSK', 'HKKAZ', 'HNSHK']) {
    expect(summarizeMessage(new Message([segmentWith(id)]))).toStrictEqual([{ id, nr: 5 }]);
  }
  for (const id of ['MAIER', 'HXABC', 'HIKAZSX', 'HIkaz', 'DIPINS', 'HIKAZT', 'HKAZ']) {
    const unknown = { header: { segId: 'UNKNOW', segNr: 5, version: 1 }, originalId: id };
    expect(summarizeMessage(new Message([segmentWith(id), unknown]))).toStrictEqual([
      { id: '?', nr: 5 },
      { id: '?', nr: 5 },
    ]);
  }

  const wire = encryptedMessage();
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
  for (const secret of ['synthetic-user', 'synthetic-pin', 'synthetic-system', 'SYNTHETIC-DIALOG', 'Fixture'])
    expect(summary).not.toContain(secret);
  const plain = "HNHBK:1:3+000000000000+300+0+1'HIRMG:2:2+0010::Fixture'HNHBS:3:1+1'";
  expect(summarizeMessage(Message.decode(plain), plain).map((segment) => segment.id)).toEqual(['HNHBK', 'HIRMG', 'HNHBS']);
  const split = wire.replace("'HNVSD:999:", "'HIRMG:997:2+0010::Fixture'HNVSD:999:");
  const decoded = Message.decode(split);
  expect(summarizeMessage(decoded, split)).toStrictEqual(summarizeMessage(decoded));
});
