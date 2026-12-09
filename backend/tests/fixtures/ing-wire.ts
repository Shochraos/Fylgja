import type { FinTSTransport } from 'lib-fints';
import { fakeIngBank, type IngScenario } from '../../src/banking/fints/fake-ing-bank';
import type { DepotScenario } from '../../src/banking/fints/fake-ing-depot';
import type { ReadWindow } from '../../src/banking/fints/types';

export type Format = 'mt940' | 'camt';
export const formats = ['mt940', 'camt'] as const;
export type ReplyEdit = (reply: string, request: string) => string;

export function withLength(wire: string): string {
  return wire.replace(/^(HNHBK:1:3\+)\d{12}/, `$1${String(wire.length).padStart(12, '0')}`);
}

export function changed(text: string, search: string | RegExp, replacement: string): string {
  const edited = text.replace(search, replacement);
  if (edited === text) throw new Error('Fixture mutation did not change data');
  return edited;
}

export function editFirstBinaryInto(wire: string, change: (payload: string) => readonly string[]): string {
  const prefix = /@(\d+)@/.exec(wire);
  if (!prefix) throw new Error('Fixture reply is missing its binary payload');
  const start = prefix.index + prefix[0].length;
  const end = start + Number(prefix[1]);
  const binaries = change(wire.slice(start, end)).map((payload) => `@${payload.length}@${payload}`);
  return withLength(`${wire.slice(0, prefix.index)}${binaries.join(':')}${wire.slice(end)}`);
}

export function editFirstBinary(wire: string, change: (payload: string) => string): string {
  return editFirstBinaryInto(wire, (payload) => [change(payload)]);
}

export function editedBank(scenario: IngScenario | DepotScenario, edit: ReplyEdit, format: Format = 'mt940', window?: ReadWindow) {
  const bank = fakeIngBank(scenario, format, window);
  const state = { edits: 0 };
  const exchange: FinTSTransport = async (url, request) => {
    const reply = await bank.exchange(url, request);
    const edited = edit(reply, request);
    if (edited === reply) return reply;
    state.edits++;
    return withLength(edited);
  };
  return { bank, exchange, state };
}
