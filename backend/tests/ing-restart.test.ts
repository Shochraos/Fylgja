import { expect, test } from 'bun:test';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { IngScenario } from '../src/banking/fints/fake-ing-bank';
import { fakeIng, privateCanary } from '../src/banking/fints/fake-ing-bank';

const childScript = fileURLToPath(new URL('./fixtures/ing-process.ts', import.meta.url));

function runIng(directory: string, scenario: IngScenario) {
  const child = Bun.spawnSync([process.execPath, '--no-env-file', childScript, directory, scenario], {
    env: { TMPDIR: tmpdir() },
    stdin: 'ignore',
    stdout: 'pipe',
    stderr: 'pipe',
  });
  const output = child.stdout.toString();
  const errors = child.stderr.toString();
  for (const value of [fakeIng.pin, fakeIng.userId, fakeIng.iban, privateCanary]) {
    expect(output).not.toContain(value);
    expect(errors).not.toContain(value);
  }
  expect(child.exitCode).toBe(0);
  expect(errors).toBe('');
  return JSON.parse(output);
}

test('ING adapter preserves overlap and stops unsafe reads across fresh processes', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'finance-ing-repeat-'));
  const statePath = join(directory, 'state.json');
  const run = (scenario: IngScenario) => runIng(directory, scenario);
  try {
    expect(run('initial')).toMatchObject({ kind: 'complete', added: 2, bookings: 2, synchronized: true });
    const baseline = await readFile(statePath, 'utf8');
    for (const value of [fakeIng.pin, fakeIng.userId, fakeIng.iban, privateCanary]) expect(baseline).not.toContain(value);
    expect(run('missing')).toMatchObject({ kind: 'incomplete', reason: 'statementSequenceBroken', synchronized: false });
    expect(await readFile(statePath, 'utf8')).toBe(baseline);
    expect(run('early-close')).toMatchObject({ kind: 'incomplete', reason: 'statementEndNotCovered', synchronized: false });
    expect(await readFile(statePath, 'utf8')).toBe(baseline);
    expect(run('challenge')).toMatchObject({ kind: 'actionRequired', reason: 'approvalRequired', synchronized: false });
    expect(await readFile(statePath, 'utf8')).toBe(baseline);
    expect(run('repeat')).toMatchObject({ kind: 'complete', added: 1, bookings: 3, synchronized: false });
    expect(run('repeat')).toMatchObject({ kind: 'complete', added: 0, bookings: 3, synchronized: false });
    const rejected = run('rejected');
    expect(rejected).toMatchObject({ kind: 'authHalted', reason: 'loginRejected', synchronized: false });
    expect(rejected.calls).toBeGreaterThan(0);
    expect(run('repeat')).toEqual({ kind: 'authHalted', calls: 0, synchronized: false });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test.each([
  ['login-rejected-with-zero-system-id', 'loginRejected'],
  ['init-rejected-with-zero-system-id', 'initializationRefused'],
] as const)('halts across processes after %s', async (scenario, reason) => {
  const directory = await mkdtemp(join(tmpdir(), 'finance-ing-auth-'));
  try {
    const refused = runIng(directory, scenario);
    const next = runIng(directory, 'initial');
    expect({ refused, next }).toEqual({
      refused: { kind: 'authHalted', reason, calls: 1, synchronized: true },
      next: { kind: 'authHalted', calls: 0, synchronized: false },
    });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('a login refusal referring to an unsent segment does not persist an auth halt', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'finance-ing-auth-'));
  try {
    const refused = runIng(directory, 'uncorrelated-message-refusal');
    const next = runIng(directory, 'initial');
    expect({ refused, nextKind: next.kind, nextSynchronized: next.synchronized }).toEqual({
      refused: { kind: 'failed', reason: 'replyUncorrelated', calls: 1, synchronized: true },
      nextKind: 'complete',
      nextSynchronized: true,
    });
    expect(next.calls).toBeGreaterThan(0);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
