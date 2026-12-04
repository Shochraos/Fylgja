import { describe, expect, test } from 'bun:test';
import { describeDiagnostic, describeTrace } from '../src/live-check/diagnostic-trace';
import { expectPrivateOutput } from './fixtures/canaries';

const noExchange = 'No messages were exchanged with ING.';

describe('diagnostic lines', () => {
  test('formats a frame position as labels', () => {
    const line = describeDiagnostic({
      kind: 'mt940Frame',
      statement: 2,
      line: 7,
      lines: 40,
      expected: 'closing',
      found: 'blank',
      previous: ':86:',
      endings: 'crlf',
    });
    expect(line).toBe('mt940 statement=2 line=7 of=40 expected=closing kind=blank previous=:86: endings=crlf');
    expectPrivateOutput(line, '');
  });

  test('formats an MT942 frame position as labels', () => {
    const line = describeDiagnostic({
      kind: 'mt942Frame',
      statement: 1,
      line: 6,
      lines: 12,
      expected: 'floor',
      found: ':13D:',
      previous: ':28C:',
      endings: 'crlf',
    });
    expect(line).toBe('mt942 statement=1 line=6 of=12 expected=floor kind=:13D: previous=:28C: endings=crlf');
    expectPrivateOutput(line, '');
  });

  test('formats an unreadable frame position as unknown', () => {
    const line = describeDiagnostic({
      kind: 'mt940Frame',
      statement: 'unknown',
      line: 'unknown',
      lines: 'unknown',
      expected: 'unknown',
      found: 'unknown',
      previous: 'unknown',
      endings: 'unknown',
    });
    expect(line).toBe('mt940 statement=unknown line=unknown of=unknown expected=unknown kind=unknown previous=unknown endings=unknown');
  });

  test('formats a failing stage as labels', () => {
    const line = describeDiagnostic({ kind: 'stage', phase: 'discovery', source: 'library' });
    expect(line).toBe('failed stage: discovery library');
    expectPrivateOutput(line, '');
  });

  test('formats an account summary as labels', () => {
    const line = describeDiagnostic({
      kind: 'account',
      type: 'Miscellaneous',
      typeRule: 'unsupported',
      iban: 'mismatch',
      currency: 'absent',
      bank: 'absent',
      national: 'mismatch',
      orders: 'missing',
    });
    expect(line).toBe(
      'account type=Miscellaneous typeRule=unsupported iban=mismatch currency=absent bank=absent national=mismatch orders=missing',
    );
    expectPrivateOutput(line, '');
  });

  test('prints an account line again only when the summary changes', () => {
    const exchange = (index: number) =>
      ({
        kind: 'exchange',
        index,
        sent: [{ id: 'HNHBK', nr: 1 }],
        reply: [{ id: 'HNHBK', nr: 1 }],
        header: { messageNumber: true, dialog: true, reference: 'absent' },
      }) as const;
    const ok = {
      kind: 'account',
      type: 'CheckingAccount',
      typeRule: 'ok',
      iban: 'ok',
      currency: 'EUR',
      bank: 'ok',
      national: 'ok',
      orders: 'ok',
    } as const;
    const changed = { ...ok, iban: 'mismatch' } as const;
    const lines = describeTrace([exchange(1), ok, exchange(2), ok, ok, exchange(3), changed, changed, ok]);
    expect(lines.map((line) => line.split(' ').slice(0, 4).join(' '))).toEqual([
      '#1 sent HNHBK:1 |',
      'account type=CheckingAccount typeRule=ok iban=ok',
      '#2 sent HNHBK:1 |',
      '#3 sent HNHBK:1 |',
      'account type=CheckingAccount typeRule=ok iban=mismatch',
      'account type=CheckingAccount typeRule=ok iban=ok',
    ]);
    expect(describeTrace([])).toEqual([noExchange]);
  });

  test('formats segment numbers, references, codes and header flags', () => {
    const line = describeDiagnostic({
      kind: 'exchange',
      index: 3,
      sent: [
        { id: 'HNHBK', nr: 1 },
        { id: 'HKKAZ', nr: 4 },
      ],
      reply: [
        { id: 'HNHBK', nr: 1 },
        { id: 'HIRMG', nr: 2, codes: [10, 3920] },
        { id: 'HIRMS', nr: 3, ref: 4, codes: [20] },
        { id: 'HIKAZ', nr: null, ref: 4 },
        { id: 'HIRMS', nr: 5, codes: [] },
        { id: 'HIKAZS', nr: 6 },
      ],
      header: { messageNumber: true, dialog: false, reference: 'absent' },
    });
    expect(line).toBe(
      '#3 sent HNHBK:1 HKKAZ:4 | reply HNHBK:1 HIRMG:2 [0010,3920] HIRMS:3→4 [0020] HIKAZ:?→4 HIRMS:5 HIKAZS:6 | header messageNumber=ok dialog=mismatch reference=absent',
    );
    const failure = describeDiagnostic({ kind: 'failure', reason: 'replyUncorrelated', detail: 'dialogId' });
    expect(failure).toBe('failed check: dialogId');
    expectPrivateOutput(`${line}\n${failure}`, '');
  });

  test.each([
    ['absent', 'absent'],
    [{ messageNumber: true, dialog: true }, 'ok'],
    [{ messageNumber: false, dialog: true }, 'mismatch(messageNumber)'],
    [{ messageNumber: true, dialog: false }, 'mismatch(dialog)'],
    [{ messageNumber: false, dialog: false }, 'mismatch(messageNumber,dialog)'],
  ] as const)('formats the reference check %p as %s', (reference, text) => {
    const line = describeDiagnostic({
      kind: 'exchange',
      index: 1,
      sent: [{ id: 'HNHBK', nr: 1 }],
      reply: [{ id: 'HNHBK', nr: 1 }],
      header: { messageNumber: true, dialog: true, reference },
    });
    expect(line).toBe(`#1 sent HNHBK:1 | reply HNHBK:1 | header messageNumber=ok dialog=ok reference=${text}`);
    expectPrivateOutput(line, '');
  });

  test('marks an undecodable reply', () => {
    const line = describeDiagnostic({
      kind: 'exchange',
      index: 1,
      sent: [{ id: 'HNHBK', nr: 1 }],
      reply: [],
      header: { messageNumber: false, dialog: false, reference: { messageNumber: false, dialog: false } },
    });
    expect(line).toBe('#1 sent HNHBK:1 | reply (undecodable) | header unavailable');
    expectPrivateOutput(line, '');
  });

  test.each([
    ['unreadable', 'unreadable body'],
    ['failed', 'no usable FinTS reply'],
  ] as const)('marks a %s transport', (transport, label) => {
    const line = describeDiagnostic({
      kind: 'exchange',
      index: 2,
      sent: [{ id: 'HNHBK', nr: 1 }],
      reply: [],
      header: { messageNumber: false, dialog: false, reference: { messageNumber: false, dialog: false } },
      transport,
    });
    expect(line).toBe(`#2 sent HNHBK:1 | reply (${label}) | header unavailable`);
    expectPrivateOutput(line, '');
  });
});
