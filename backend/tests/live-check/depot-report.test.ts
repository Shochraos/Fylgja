import { expect, test } from 'bun:test';
import type { DepotOutcome } from '../../src/banking/depot-sync';
import { fakeDepot, fakeDepotStatement, privateCanary } from '../../src/banking/fints/fake-ing-bank';
import type { FailureReason } from '../../src/banking/fints/types';
import { reportDepots } from '../../src/live-check/depot-report';
import { expectNoCanaries } from '../fixtures/canaries';

const saveFailed = 'Saving that depot failed. Nothing was saved for it.';
const depotKeyMismatch =
  'The saved depot does not match FINANCE_TRACKER_DEPOTS. Keep each depot name with the depot number it was first saved with.';
const restoreHint = 'The saved sync state could not be read. If this repeats, restore the database from your latest backup.';

function reported(outcomes: readonly DepotOutcome[]) {
  const out: string[] = [];
  const failures: string[] = [];
  const code = reportDepots(
    outcomes,
    (line) => out.push(line),
    (result, prefix) => failures.push(`${prefix}${result.kind}`),
  );
  const text = [...out, ...failures].join('\n');
  expectNoCanaries(text, '');
  for (const secret of [fakeDepot.depotNumber, privateCanary, 'DE0005190003', 'BAYERISCHE']) expect(text).not.toContain(secret);
  return { code, out, failures };
}

function refusedSave(reason: FailureReason): DepotOutcome {
  return { depotKey: fakeDepot.depotKey, result: { kind: 'deliveryFailed', reason } };
}

test('a depot name saved with another depot number names FINANCE_TRACKER_DEPOTS', () => {
  const { code, out } = reported([refusedSave('accountKeyMismatch')]);
  expect(code).toBe(1);
  expect(out).toEqual([`${fakeDepot.depotKey}: deliveryFailed (accountKeyMismatch)`, saveFailed, depotKeyMismatch]);
  expect(out.join('\n')).not.toContain('FINANCE_TRACKER_ACCOUNTS');
});

test('an unreadable saved state keeps the restore hint', () => {
  const { out } = reported([refusedSave('stateUnreadable')]);
  expect(out).toEqual([`${fakeDepot.depotKey}: deliveryFailed (stateUnreadable)`, saveFailed, restoreHint]);
});

test('a refused write gets only the save hint', () => {
  const { out } = reported([refusedSave('deliveryFailed')]);
  expect(out).toEqual([`${fakeDepot.depotKey}: deliveryFailed (deliveryFailed)`, saveFailed]);
});

test('a saved depot next to a refused one still prints the saved line', () => {
  const saved: DepotOutcome = { depotKey: 'other-depot', result: { kind: 'saved', statement: fakeDepotStatement } };
  const { code, out } = reported([refusedSave('accountKeyMismatch'), saved]);
  expect(code).toBe(1);
  expect(out.slice(3)).toEqual(['other-depot: complete: 2 holdings on 2026-01-31.', 'Saved to the database.']);
});
