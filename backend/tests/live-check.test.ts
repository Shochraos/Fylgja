import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { chmod, copyFile, mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FinTSTransport } from 'lib-fints';
import type { IngScenario } from '../src/banking/fints/fake-ing-bank';
import { fakeIng, fakeIngBank, fakeNow, fakeWindow, foreignCurrency, otherBankCode } from '../src/banking/fints/fake-ing-bank';
import { createIngTransport, ingFinTsUrl } from '../src/banking/fints/ing-transport';
import { LocalStateStore } from '../src/banking/state-store';
import { describeDiagnostic, describeTrace, type LiveCheckIo, runLiveCheck } from '../src/live-check/command';
import { setupMessages } from '../src/live-check/settings';
import { expectNoCanaries, expectPrivateOutput } from './fixtures/canaries';
import { FakeTerminal } from './fixtures/fake-terminal';

const notInteractive = 'live-check read needs an interactive terminal. It never reads a login from pipes, files or CI.';
const cancelled = 'Cancelled. Nothing was sent to ING.';
const unfinishedRead = 'The read did not finish. Note the reason above.';
const savedLine = 'Saved to bookings.json in the data directory.';
const emptyDirectory = '--dir is empty. Set DIR first, or leave out --dir to use the default data directory.';
const readArgs = (dir: string) => ['read', `--from=${fakeWindow.from}`, `--to=${fakeWindow.to}`, `--dir=${dir}`];

let scratch: string;
let dir: string;
let repoRoot: string;

interface Overrides {
  readonly args?: readonly string[];
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly terminal?: FakeTerminal;
  readonly stdoutIsTty?: boolean;
  readonly repoRoot?: string;
  readonly wrap?: (exchange: FinTSTransport) => FinTSTransport;
}

async function run(scenario: IngScenario, overrides: Overrides = {}) {
  const out: string[] = [];
  const err: string[] = [];
  const counts = { factory: 0, wire: 0 };
  const terminal = overrides.terminal ?? new FakeTerminal([`${fakeIng.userId}\r`, `${fakeIng.pin}\r`]);
  const io: LiveCheckIo = {
    args: overrides.args ?? readArgs(dir),
    env: overrides.env ?? {},
    home: scratch,
    cwd: scratch,
    repoRoot: overrides.repoRoot ?? repoRoot,
    terminal,
    stdoutIsTty: overrides.stdoutIsTty ?? true,
    out: (line) => out.push(line),
    err: (text) => err.push(text),
    exchange: () => {
      counts.factory += 1;
      const fake = fakeIngBank(scenario).exchange;
      const bank = overrides.wrap ? overrides.wrap(fake) : fake;
      return (...parameters) => {
        counts.wire += 1;
        return bank(...parameters);
      };
    },
    clock: fakeNow,
  };
  const code = await runLiveCheck(io);
  expectNoCanaries(out.join('\n'), err.join(''));
  return { code, out, err, counts, terminal };
}

async function writeConfig(
  target: string,
  config: unknown = { accountKey: fakeIng.accountKey, iban: fakeIng.iban, productId: fakeIng.productId },
) {
  await writeFile(join(target, 'config.json'), JSON.stringify(config), { mode: 0o600 });
  await chmod(join(target, 'config.json'), 0o600);
}

async function bookingCount(): Promise<number> {
  return JSON.parse(await readFile(join(dir, 'bookings.json'), 'utf8')).bookings.length;
}

async function exists(path: string): Promise<boolean> {
  return stat(path).then(
    () => true,
    () => false,
  );
}

beforeEach(async () => {
  scratch = await mkdtemp(join(tmpdir(), 'finance-live-'));
  await chmod(scratch, 0o700);
  repoRoot = join(scratch, 'repository');
  dir = join(scratch, 'data');
  await mkdir(dir, { mode: 0o700 });
  await chmod(dir, 0o700);
  await writeConfig(dir);
});

afterEach(async () => {
  await rm(scratch, { recursive: true, force: true });
});

describe('read', () => {
  test('reads, saves and reports counts', async () => {
    const result = await run('initial');
    expect(result.code).toBe(0);
    expect(result.out).toEqual(['complete: 2 bookings from 2026-01-01 to 2026-01-31, 2 new.', savedLine]);
    expect(result.err).toEqual(['ING username: ', '\n', 'ING PIN: ', '\n']);
    expect(result.counts.factory).toBe(1);
    expect(await bookingCount()).toBe(2);
    expect(result.terminal.rawModes).toEqual([true, false, true, false]);
    expect(result.terminal.listenerCount).toBe(0);
  });

  test('a later overlapping read adds one', async () => {
    await run('initial');
    const result = await run('repeat');
    expect(result.code).toBe(0);
    expect(result.out).toEqual(['complete: 3 bookings from 2026-01-01 to 2026-01-31, 1 new.', savedLine]);
    expect(await bookingCount()).toBe(3);
  });

  test('stops on a challenge', async () => {
    const result = await run('challenge');
    expect(result.code).toBe(1);
    expect(result.out).toEqual(['actionRequired (approvalRequired)', 'ING asked for approval. Nothing was submitted. Stop here.']);
    expect(await exists(join(dir, 'bookings.json'))).toBe(false);
  });

  test('halts on a refused login and resets on request', async () => {
    const refused = await run('init-rejected');
    expect(refused.code).toBe(1);
    expect(refused.out).toEqual([
      'authHalted (initializationRefused)',
      'Login halted. Check your login in online banking, then run bun run live-check reset-auth with the same --dir.',
    ]);
    const halted = await run('initial');
    expect(halted.code).toBe(1);
    expect(halted.out[0]).toBe('authHalted');
    expect(halted.counts.wire).toBe(0);
    const reset = await run('initial', { args: ['reset-auth', `--dir=${dir}`] });
    expect(reset.code).toBe(0);
    expect(reset.out).toEqual(['Authentication reset. The next read logs in again.']);
    expect(reset.counts.factory).toBe(0);
    expect(reset.terminal.rawModes).toEqual([]);
    const again = await run('initial');
    expect(again.code).toBe(0);
  });

  test('reports a failed save without moving the checkpoint', async () => {
    await writeFile(join(dir, 'bookings.json'), 'not json', { mode: 0o600 });
    const result = await run('initial');
    expect(result.code).toBe(1);
    expect(result.out).toEqual([
      'deliveryFailed (deliveryFailed)',
      'Saving bookings failed. The checkpoint did not move. If bookings.json was moved or replaced, restore it or start with a new data directory.',
    ]);
    expect(await exists(join(dir, 'state', 'state.json'))).toBe(false);
  });

  test('reports an interrupted read as incomplete', async () => {
    const result = await run('interrupted');
    expect(result.code).toBe(1);
    expect(result.out).toEqual(['incomplete (transportFailed)', unfinishedRead]);
    expect(await exists(join(dir, 'bookings.json'))).toBe(false);
  });

  test('reports a failed login without a login in the output', async () => {
    const result = await run('initial', { terminal: new FakeTerminal([' \r', ' \r']) });
    expect(result.code).toBe(1);
    expect(result.out).toEqual(['failed (invalidProfile)', unfinishedRead]);
    expect(result.counts.wire).toBe(0);
  });

  test('reports another run holding the directory', async () => {
    const store = new LocalStateStore(join(dir, 'state'));
    const held = await store.withAccount(fakeIng.accountKey, () => run('initial'));
    if ('kind' in held) throw new Error('lock not acquired');
    expect(held.code).toBe(1);
    expect(held.out).toEqual(['busy', 'Another live check is using this data directory.']);
    expect(held.counts.wire).toBe(0);
  });

  describe('with an interrupted previous run', () => {
    beforeEach(async () => {
      const state = join(dir, 'state');
      const marker = join(scratch, 'marker.json');
      const copied = await new LocalStateStore(state).withAccount(fakeIng.accountKey, async () => {
        await copyFile(join(state, 'interrupted-run.json'), marker);
        return 'copied';
      });
      expect(copied).toBe('copied');
      await copyFile(marker, join(state, 'interrupted-run.json'));
      await chmod(join(state, 'interrupted-run.json'), 0o600);
    });

    test('a read asks for recovery', async () => {
      const result = await run('initial');
      expect(result.code).toBe(1);
      expect(result.out).toEqual([
        'recoveryRequired (interruptedRun)',
        'A previous run was interrupted. Run bun run live-check recover with the same --dir as this read.',
      ]);
      expect(result.counts.wire).toBe(0);
    });

    test('recover halts authentication until reset-auth', async () => {
      const recovered = await run('initial', { args: ['recover', `--dir=${dir}`] });
      expect(recovered.code).toBe(0);
      expect(recovered.out).toEqual(['Recovered. Authentication is halted; run reset-auth with the same --dir before the next read.']);
      expect(recovered.counts.factory).toBe(0);
      const halted = await run('initial');
      expect(halted.out[0]).toBe('authHalted');
      expect(halted.counts.wire).toBe(0);
    });
  });
});

describe('--diagnose', () => {
  const header = /^#\d+ sent .+ \| reply .+ \| header messageNumber=ok dialog=ok reference=ok$/;
  const noExchange = 'No messages were exchanged with ING.';
  const checkingLine = 'account type=CheckingAccount iban=ok currency=EUR bank=ok national=ok orders=ok';
  const exchangeLines = (lines: readonly string[]) => lines.filter((line) => !line.startsWith('account '));

  async function diagnosed(scenario: IngScenario, wrap?: (exchange: FinTSTransport) => FinTSTransport) {
    const result = await run(scenario, { args: [...readArgs(dir), '--diagnose'], ...(wrap ? { wrap } : {}) });
    expectPrivateOutput(result.out.join('\n'), result.err.join(''));
    return result;
  }

  const failFirst =
    (failure: () => Promise<unknown>) =>
    (exchange: FinTSTransport): FinTSTransport => {
      let calls = 0;
      return async (url, wire) => {
        if (++calls === 1) throw await failure();
        return exchange(url, wire);
      };
    };

  async function unreadableBodyError(): Promise<unknown> {
    const transport = createIngTransport(async () => new Response('not base64!', { status: 200 }));
    return transport(ingFinTsUrl, 'HNHBK:1:3').then(
      () => {
        throw new Error('fixture transport accepted an unreadable body');
      },
      (error: unknown) => error,
    );
  }

  test('adds one line per exchange after a complete read', async () => {
    const result = await diagnosed('initial');
    expect(result.code).toBe(0);
    expect(result.out.slice(0, 2)).toEqual(['complete: 2 bookings from 2026-01-01 to 2026-01-31, 2 new.', savedLine]);
    const trace = exchangeLines(result.out.slice(2));
    expect(trace.length).toBe(result.counts.wire);
    expect(trace.length).toBeGreaterThan(0);
    for (const line of trace) expect(line).toMatch(header);
    expect(trace.map((line) => line.split(' ')[0])).toEqual(trace.map((_line, index) => `#${index + 1}`));
    expect(trace[0]).toStartWith('#1 sent HNHBK:1 HNVSK:998 HNVSD:999 HNSHK:2 ');
    expect(trace[0]).toContain('| reply HNHBK:1 HIRMG:2 ');
    expect(trace[0]).toMatch(/ HIRMG:\d+ \[\d{4}(,\d{4})*\]/);
    for (const id of ['HIPINS', 'HISALS', 'HIKAZS']) expect(trace[0]).toMatch(new RegExp(` ${id}:\\d+ `));
    expect(trace.join('\n')).not.toContain(' ?:');
    expect(result.out.some((line) => line.startsWith('failed check:'))).toBe(false);
  });

  test('names the failed check last after an uncorrelated reply', async () => {
    const result = await diagnosed('uncorrelated');
    expect(result.code).toBe(1);
    expect(result.out.slice(0, 2)).toEqual(['incomplete (replyUncorrelated)', unfinishedRead]);
    expect(result.out.at(-1)).toBe('failed check: orderReplyReference');
    const trace = exchangeLines(result.out.slice(2, -1));
    expect(trace.length).toBe(result.counts.wire);
    expect(trace.length).toBeGreaterThan(0);
    expect(trace.every((line) => line.startsWith('#'))).toBe(true);
  });

  test('says no message was exchanged when the account is halted', async () => {
    await run('init-rejected');
    const result = await diagnosed('initial');
    expect(result.code).toBe(1);
    expect(result.out).toEqual([
      'authHalted',
      'Login halted. Check your login in online banking, then run bun run live-check reset-auth with the same --dir.',
      noExchange,
    ]);
    expect(result.counts.wire).toBe(0);
  });

  test.each([
    ['an unreadable body', unreadableBodyError, 'unreadable body'],
    ['a failed transport', async () => new Error(fakeIng.pin), 'no usable FinTS reply'],
  ] as const)('traces %s as an exchange, not as no exchange', async (_name, failure, label) => {
    const result = await diagnosed('initial', failFirst(failure));
    expect(result.code).toBe(1);
    expect(result.counts.wire).toBe(1);
    expect(result.out).not.toContain(noExchange);
    expect(result.out.filter((line) => line.startsWith('#'))).toHaveLength(1);
    const line = result.out.at(-1);
    expect(line).toStartWith('#1 sent HNHBK:1 ');
    expect(line).toEndWith(` | reply (${label}) | header unavailable`);
  });

  test('traces an undecodable reply without header flags', async () => {
    const result = await diagnosed('init-garbage');
    expect(result.code).toBe(1);
    const line = result.out.at(-1);
    expect(line).toMatch(/^#\d+ sent HNHBK:1 .+ \| reply \(undecodable\) \| header unavailable$/);
    expect(result.out.filter((line) => line.includes('header unavailable'))).toHaveLength(1);
  });

  test.each(['initial', 'literal-message-ref'] as const)('traces the dialog-start reference message of %s as ok', async (scenario) => {
    const result = await diagnosed(scenario);
    expect(result.code).toBe(0);
    const trace = exchangeLines(result.out.slice(2));
    expect(trace.length).toBe(result.counts.wire);
    for (const line of trace) expect(line).toMatch(header);
    expect(trace[0]).toContain(' HKIDN:');
  });

  test('names messageReference after a dialog-start reply that refers to another dialog', async () => {
    const otherDialog =
      (exchange: FinTSTransport): FinTSTransport =>
      async (url, wire) => {
        const reply = await exchange(url, wire);
        if (!wire.includes('HKSYN:')) return reply;
        const changed = reply.replace(/^(HNHBK:1:3\+\d{12}\+300\+[^+']+\+\d+\+)[^:+']+:/, '$1OTHER-ID:');
        if (changed === reply) throw new Error('fixture reference not found');
        return changed.replace(/^(HNHBK:1:3\+)\d{12}/, (_match, head: string) => `${head}${String(changed.length).padStart(12, '0')}`);
      };
    const result = await diagnosed('initial', otherDialog);
    expect(result.code).toBe(1);
    expect(result.out.slice(0, 2)).toEqual(['failed (replyUncorrelated)', unfinishedRead]);
    expect(result.out.slice(2)).toHaveLength(2);
    expect(result.out[2]).toMatch(/^#1 sent .+ \| reply .+ \| header messageNumber=ok dialog=ok reference=mismatch\(dialog\)$/);
    expect(result.out.at(-1)).toBe('failed check: messageReference');
    expect(result.out.join('\n')).not.toContain('OTHER-ID');
    expect(result.out.join('\n')).not.toContain('INGFAKE');
  });

  test('leaves the output unchanged without --diagnose', async () => {
    const result = await run('initial');
    expectPrivateOutput(result.out.join('\n'), result.err.join(''));
    expect(result.out).toEqual(['complete: 2 bookings from 2026-01-01 to 2026-01-31, 2 new.', savedLine]);
  });

  test.each([
    ['savings', 'account type=SavingsAccount iban=ok currency=EUR bank=ok national=ok orders=ok'],
    ['foreign-currency', 'account type=CheckingAccount iban=ok currency=other bank=ok national=ok orders=ok'],
    ['other-bank', 'account type=CheckingAccount iban=ok currency=EUR bank=mismatch national=ok orders=ok'],
    ['type-other', 'account type=Miscellaneous iban=ok currency=EUR bank=ok national=ok orders=ok'],
    ['type-absent-without-statements', 'account type=absent iban=ok currency=EUR bank=ok national=ok orders=missing'],
  ] as const)('%s: traces which account check failed after the exchanges before it', async (scenario, line) => {
    const plain = await run(scenario);
    expect(plain.out).toEqual(['failed (accountNotCheckingEur)', unfinishedRead]);
    await rm(join(dir, 'state'), { recursive: true, force: true });
    const result = await diagnosed(scenario);
    expect(result.code).toBe(1);
    expect(result.counts.wire).toBe(plain.counts.wire);
    expect(result.out.slice(0, 2)).toEqual(['failed (accountNotCheckingEur)', unfinishedRead]);
    expect(result.out.at(-1)).toBe(line);
    const trace = result.out.slice(2, -1);
    expect(trace).toHaveLength(result.counts.wire);
    for (const entry of trace) expect(entry).toMatch(header);
    expect(result.out.filter((entry) => entry.startsWith('account '))).toEqual([line]);
    expect(result.out.some((entry) => entry.startsWith('failed check:'))).toBe(false);
    const text = result.out.join('\n');
    for (const secret of [foreignCurrency, otherBankCode, '0000000042', fakeIng.iban]) expect(text).not.toContain(secret);
  });

  test('traces one account line after the synchronization dialog of a complete read', async () => {
    const result = await diagnosed('initial');
    expect(result.code).toBe(0);
    expect(result.out.slice(0, 2)).toEqual(['complete: 2 bookings from 2026-01-01 to 2026-01-31, 2 new.', savedLine]);
    const position = result.out.indexOf(checkingLine);
    expect(result.out[position - 1]).toStartWith('#2 sent ');
    expect(result.out[position - 1]).toContain(' HKEND:');
    expect(result.out[position + 1]).toStartWith('#3 sent ');
    expect(result.out.filter((line) => line.startsWith('account '))).toEqual([checkingLine]);
    expect(await bookingCount()).toBe(2);
  });

  test('reads an account whose type the bank leaves out and traces it as absent', async () => {
    const line = 'account type=absent iban=ok currency=EUR bank=ok national=ok orders=ok';
    const result = await diagnosed('type-absent');
    expect(result.code).toBe(0);
    expect(result.out.slice(0, 2)).toEqual(['complete: 2 bookings from 2026-01-01 to 2026-01-31, 2 new.', savedLine]);
    expect(result.out.filter((entry) => entry.startsWith('account '))).toEqual([line]);
    expect(result.out[result.out.indexOf(line) + 1]).toStartWith('#3 sent ');
  });

  test.each(['initial', 'repeat'] as const)('%s: completes a portion with empty lines outside its statements', async (scenario) => {
    const result = await diagnosed(scenario);
    expect(result.out.filter((line) => line.startsWith('failed stage:') || line.startsWith('mt940 '))).toEqual([]);
    expect(result.code).toBe(0);
    expect(result.out[0]).toStartWith('complete: ');
  });

  test('names the failing stage and the MT940 frame position at the end after an unexpected error', async () => {
    const plain = await run('malformed');
    expect(plain.out).toEqual(['incomplete (unexpectedError)', unfinishedRead]);
    await rm(join(dir, 'state'), { recursive: true, force: true });
    const result = await diagnosed('malformed');
    expect(result.code).toBe(1);
    expect(result.counts.wire).toBe(plain.counts.wire);
    expect(result.out.slice(0, 2)).toEqual(['incomplete (unexpectedError)', unfinishedRead]);
    expect(result.out.slice(-2)).toEqual([
      'failed stage: statement mt940Frame',
      'mt940 statement=1 line=5 of=12 expected=opening kind=:67: previous=:28C: endings=crlf',
    ]);
    expect(result.out.filter((line) => line.startsWith('failed stage:'))).toHaveLength(1);
    expect(result.out.filter((line) => line.startsWith('mt940 '))).toHaveLength(1);
    expect(result.out.some((line) => line.startsWith('failed check:'))).toBe(false);
  });

  const editMt940 =
    (change: (reply: string) => string) =>
    (exchange: FinTSTransport): FinTSTransport =>
    async (url, wire) => {
      const reply = await exchange(url, wire);
      if (!reply.includes("'HIKAZ:") || wire.includes('PAGE?+2')) return reply;
      const changed = change(reply);
      if (changed === reply) throw new Error('Fixture statement edit did not change data');
      const shift = changed.length - reply.length;
      const resized = changed.replace(
        /'HIKAZ:([^+]+)\+@(\d+)@/,
        (_match, head: string, size: string) => `'HIKAZ:${head}+@${Number(size) + shift}@`,
      );
      return resized.replace(/^(HNHBK:1:3\+)\d{12}/, (_match, head: string) => `${head}${String(resized.length).padStart(12, '0')}`);
    };

  test.each([
    [
      'a private value in the statement number',
      (reply: string) => reply.replace(':28C:00001/1\r\n', `:28C:00001/1 ${fakeIng.pin} ${fakeIng.iban}\r\n`),
      'mt940 statement=1 line=4 of=12 expected=sequence kind=:28C: previous=:25: endings=crlf',
    ],
    [
      'a private stray field',
      (reply: string) => reply.replace(':62M:', `:67:${fakeIng.userId} -1234,56\r\n:62M:`),
      'mt940 statement=1 line=11 of=13 expected=closing kind=:67: previous=text endings=crlf',
    ],
    [
      'a private text line after the terminator',
      (reply: string) => reply.replace(/\r\n-\r\n/, `\r\n-\r\n${fakeIng.pin}\r\n`),
      'mt940 statement=2 line=13 of=13 expected=reference kind=text previous=dash endings=crlf',
    ],
  ] as const)('prints the frame position after %s without its text', async (_name, change, line) => {
    const result = await diagnosed('initial', editMt940(change));
    expect(result.out.slice(0, 2)).toEqual(['incomplete (unexpectedError)', unfinishedRead]);
    expect(result.out.slice(-2)).toEqual(['failed stage: statement mt940Frame', line]);
  });

  test('keeps the MT940 text out of the stage line', async () => {
    const canaryEntry =
      (exchange: FinTSTransport): FinTSTransport =>
      async (url, wire) => {
        const reply = await exchange(url, wire);
        const changed = reply.replace('NMSCNONREF\r\n', `NMSCNONREF/${fakeIng.pin}\r\n`);
        if (changed === reply) return reply;
        const shift = changed.length - reply.length;
        const resized = changed.replace(
          /'HIKAZ:([^+]+)\+@(\d+)@/,
          (_match, head: string, size: string) => `'HIKAZ:${head}+@${Number(size) + shift}@`,
        );
        return resized.replace(/^(HNHBK:1:3\+)\d{12}/, (_match, head: string) => `${head}${String(resized.length).padStart(12, '0')}`);
      };
    const result = await diagnosed('initial', canaryEntry);
    expect(result.out.slice(0, 2)).toEqual(['incomplete (unexpectedError)', unfinishedRead]);
    expect(result.out.at(-1)).toBe('failed stage: statement mt940Entry');
  });

  test('prints no stage line when a state failure replaces unexpectedError', async () => {
    const state = join(dir, 'state');
    const lockState =
      (exchange: FinTSTransport): FinTSTransport =>
      async (url, wire) => {
        const reply = await exchange(url, wire);
        if (wire.includes('PAGE?+2')) await chmod(state, 0o500);
        return reply;
      };
    try {
      const result = await diagnosed('malformed', lockState);
      expect(result.out.slice(0, 2)).toEqual(['failed (stateWriteFailed)', unfinishedRead]);
      expect(result.out.filter((line) => line.startsWith('#'))).toHaveLength(result.counts.wire);
      expect(result.out.some((line) => line.startsWith('failed stage:'))).toBe(false);
      expect(result.out.some((line) => line.startsWith('mt940 '))).toBe(false);
    } finally {
      await chmod(state, 0o700);
    }
  });

  test('prints no stage line after other reasons', async () => {
    for (const scenario of ['uncorrelated', 'interrupted', 'bad-amount'] as const) {
      await rm(join(dir, 'state'), { recursive: true, force: true });
      const result = await diagnosed(scenario);
      expect(result.out.some((line) => line.startsWith('failed stage:'))).toBe(false);
    }
  });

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
      iban: 'mismatch',
      currency: 'absent',
      bank: 'absent',
      national: 'mismatch',
      orders: 'missing',
    });
    expect(line).toBe('account type=Miscellaneous iban=mismatch currency=absent bank=absent national=mismatch orders=missing');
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
    const ok = { kind: 'account', type: 'CheckingAccount', iban: 'ok', currency: 'EUR', bank: 'ok', national: 'ok', orders: 'ok' } as const;
    const changed = { ...ok, iban: 'mismatch' } as const;
    const lines = describeTrace([exchange(1), ok, exchange(2), ok, ok, exchange(3), changed, changed, ok]);
    expect(lines.map((line) => line.split(' ').slice(0, 3).join(' '))).toEqual([
      '#1 sent HNHBK:1',
      'account type=CheckingAccount iban=ok',
      '#2 sent HNHBK:1',
      '#3 sent HNHBK:1',
      'account type=CheckingAccount iban=mismatch',
      'account type=CheckingAccount iban=ok',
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

describe('maintenance', () => {
  test('recover on a clean directory', async () => {
    const result = await run('initial', { args: ['recover', `--dir=${dir}`] });
    expect(result.code).toBe(0);
    expect(result.out).toEqual(['Nothing to recover.']);
    expect(result.err).toEqual([]);
    expect(result.counts).toEqual({ factory: 0, wire: 0 });
  });

  describe('with an unsafe state directory', () => {
    beforeEach(async () => {
      await mkdir(join(dir, 'state'), { mode: 0o755 });
      await chmod(join(dir, 'state'), 0o755);
    });

    test('reset-auth reports that authentication was not reset', async () => {
      const result = await run('initial', { args: ['reset-auth', `--dir=${dir}`] });
      expect(result.code).toBe(1);
      expect(result.out).toEqual(['failed (statePathUnsafe)', 'Authentication was not reset. Note the reason above.']);
      expect(result.counts).toEqual({ factory: 0, wire: 0 });
    });

    test('recover reports that recovery did not finish', async () => {
      const result = await run('initial', { args: ['recover', `--dir=${dir}`] });
      expect(result.code).toBe(1);
      expect(result.out).toEqual(['failed (statePathUnsafe)', 'Recovery did not finish. Note the reason above.']);
      expect(result.counts).toEqual({ factory: 0, wire: 0 });
    });
  });

  test('reset-auth and recover refuse a directory inside the repository', async () => {
    for (const command of ['reset-auth', 'recover']) {
      const result = await run('initial', { args: [command, `--dir=${dir}`], repoRoot: scratch });
      expect(result.code).toBe(2);
      expect(result.err).toEqual([`${setupMessages.directoryInsideRepository}\n`]);
      expect(result.out).toEqual([]);
    }
  });

  test('reset-auth and recover refuse a missing config', async () => {
    await rm(join(dir, 'config.json'));
    for (const command of ['reset-auth', 'recover']) {
      const result = await run('initial', { args: [command, `--dir=${dir}`] });
      expect(result.code).toBe(2);
      expect(result.err).toEqual([`${setupMessages.configMissing}\n`]);
    }
  });
});

describe('refusals', () => {
  async function refused(scenarioOverrides: Overrides, message: string) {
    const terminal = scenarioOverrides.terminal ?? new FakeTerminal([`${fakeIng.userId}\r`, `${fakeIng.pin}\r`]);
    const result = await run('initial', { ...scenarioOverrides, terminal });
    expect(result.code).toBe(2);
    expect(result.err).toEqual([`${message}\n`]);
    expect(result.out).toEqual([]);
    expect(result.counts).toEqual({ factory: 0, wire: 0 });
    expect(terminal.rawModes).toEqual([]);
  }

  test('not a TTY', async () => {
    await refused({ terminal: new FakeTerminal([], false) }, notInteractive);
  });

  test('stdout is not a TTY', async () => {
    await refused({ stdoutIsTty: false }, notInteractive);
  });

  test.each(['true', '', '0', 'false'])('CI is set to %p', async (value) => {
    await refused({ env: { CI: value } }, notInteractive);
  });

  test('directory inside the repository', async () => {
    await refused({ repoRoot: scratch }, setupMessages.directoryInsideRepository);
  });

  test('window not closed', async () => {
    await refused({ args: ['read', '--from=2026-01-01', '--to=2026-02-01', `--dir=${dir}`] }, setupMessages.windowInvalid);
  });

  test('missing config', async () => {
    await rm(join(dir, 'config.json'));
    await refused({}, setupMessages.configMissing);
  });

  test('usage error', async () => {
    await refused({ args: ['read', '--mode=live'] }, setupMessages.usage);
    await refused({ args: [] }, setupMessages.usage);
  });

  test.each([
    [['read', `--from=${fakeWindow.from}`, `--to=${fakeWindow.to}`, '--dir=']],
    [['read', '--dir=']],
    [['reset-auth', '--dir=']],
    [['recover', '--dir=']],
  ] as const)('an empty --dir in %p', async (args) => {
    await refused({ args }, emptyDirectory);
  });

  test('an empty --dir is reported before a bad date', async () => {
    await refused({ args: ['read', '--from=2026-13-01', `--to=${fakeWindow.to}`, '--dir='] }, emptyDirectory);
  });

  test('Ctrl-C at the PIN', async () => {
    const terminal = new FakeTerminal([`${fakeIng.userId}\r`, `${fakeIng.pin.slice(0, 4)}\x03`]);
    const result = await run('initial', { terminal });
    expect(result.code).toBe(2);
    expect(result.err).toEqual(['ING username: ', '\n', 'ING PIN: ', '\n', `${cancelled}\n`]);
    expect(result.out).toEqual([]);
    expect(result.counts).toEqual({ factory: 0, wire: 0 });
    expect(terminal.rawModes).toEqual([true, false, true, false]);
    expect(terminal.listenerCount).toBe(0);
  });

  test('Ctrl-C after an escape at the PIN', async () => {
    const terminal = new FakeTerminal([`${fakeIng.userId}\r`, 'pin\x1b\x03', '\r']);
    const result = await run('initial', { terminal });
    expect(result.code).toBe(2);
    expect(result.err).toEqual(['ING username: ', '\n', 'ING PIN: ', '\n', `${cancelled}\n`]);
    expect(result.out).toEqual([]);
    expect(result.counts).toEqual({ factory: 0, wire: 0 });
    expect(terminal.listenerCount).toBe(0);
  });

  test('an invalid IBAN in the config', async () => {
    await writeConfig(dir, { accountKey: fakeIng.accountKey, iban: 'DE00500105170000000000', productId: fakeIng.productId });
    await refused({}, setupMessages.configInvalid);
  });

  test('Ctrl-D at the username', async () => {
    const terminal = new FakeTerminal(['\x04']);
    const result = await run('initial', { terminal });
    expect(result.code).toBe(2);
    expect(result.err).toEqual(['ING username: ', '\n', `${cancelled}\n`]);
    expect(result.counts).toEqual({ factory: 0, wire: 0 });
  });

  test('a terminal that fails during setup is treated as a cancel', async () => {
    const terminal = new FakeTerminal([]);
    terminal.setRawMode = () => {
      throw new Error(`setup failed for ${fakeIng.pin}`);
    };
    const result = await run('initial', { terminal });
    expect(result.code).toBe(2);
    expect(result.err.at(-1)).toBe(`${cancelled}\n`);
    expect(result.counts).toEqual({ factory: 0, wire: 0 });
    expect(terminal.listenerCount).toBe(0);
  });
});
