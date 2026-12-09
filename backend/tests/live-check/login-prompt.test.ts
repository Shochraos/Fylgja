import { describe, expect, test } from 'bun:test';
import { fakeIng } from '../../src/banking/fints/fake-ing-bank';
import { FakeTerminal } from '../fixtures/fake-terminal';
import { cancelled, depotEnv, noAccountsEnv, promptLines, readArgs, useLiveCheck } from '../fixtures/live-check-run';
import { databaseAvailable } from '../fixtures/test-database';

const live = useLiveCheck('perFile');
const pin = fakeIng.pin;

describe.skipIf(!databaseAvailable)('the login prompt', () => {
  test('reads the username and PIN hidden, honouring edits, escape sequences and UTF-8, and restores the terminal', async () => {
    const terminal = new FakeTerminal([
      `${fakeIng.userId.slice(0, 5)}x\x7f${fakeIng.userId.slice(5)}\rdiscarded rest\r`,
      `${pin.slice(0, 3)}\x1b[A${pin.slice(3, 6)}\x1b[1;5`,
      `D${pin.slice(6, 9)}\x1bOP${pin.slice(9, 12)}\x1bx${pin.slice(12)}y\b`,
      Buffer.from([0xc3]),
      Buffer.from([0xa4]),
      '\x7f😀\x7f\x1b',
      '[',
      'B\n',
    ]);
    const result = await live.run('initial', { terminal });
    expect(result.code).toBe(0);
    expect(result.err).toEqual(promptLines);
    expect(terminal.events).toEqual([
      'on',
      'raw:true',
      'resume',
      'write:ING username: ',
      'off',
      'raw:false',
      'pause',
      'write:\n',
      'on',
      'raw:true',
      'resume',
      'write:ING PIN: ',
      'off',
      'raw:false',
      'pause',
      'write:\n',
    ]);
    expect(terminal.paused).toBe(true);
    expect(terminal.listenerCount).toBe(0);
  });

  class FailingTerminal extends FakeTerminal {
    constructor(
      chunks: readonly string[],
      private readonly failingMode: boolean,
    ) {
      super(chunks);
    }

    override setRawMode(mode: boolean): void {
      super.setRawMode(mode);
      if (mode === this.failingMode) throw new Error(`terminal failed for ${pin}`);
    }
  }

  test.each([
    ['Ctrl-C at the PIN of a read', readArgs, {}, () => new FakeTerminal([`${fakeIng.userId}\r`, `${pin.slice(0, 4)}\x03`]), promptLines],
    [
      'Ctrl-C at the PIN of a listing',
      ['accounts'],
      noAccountsEnv,
      () => new FakeTerminal([`${fakeIng.userId}\r`, `${pin.slice(0, 4)}\x03`]),
      promptLines,
    ],
    [
      'Ctrl-C at the PIN of a depot read',
      ['depot'],
      depotEnv,
      () => new FakeTerminal([`${fakeIng.userId}\r`, `${pin.slice(0, 4)}\x03`]),
      promptLines,
    ],
    ['Ctrl-D at the username', readArgs, {}, () => new FakeTerminal(['\x04']), ['ING username: ', '\n']],
    ['Ctrl-C after an escape', readArgs, {}, () => new FakeTerminal([`${fakeIng.userId}\r`, 'pin\x1b\x03', '\r']), promptLines],
    ['Ctrl-D inside a CSI sequence', readArgs, {}, () => new FakeTerminal([`${fakeIng.userId}\r`, 'pin\x1b[1;\x04', '\r']), promptLines],
    ['Ctrl-C inside an SS3 sequence', readArgs, {}, () => new FakeTerminal([`${fakeIng.userId}\r`, 'pin\x1bO\x03', '\r']), promptLines],
    ['a terminal that fails to enter raw mode', readArgs, {}, () => new FailingTerminal([], true), ['\n']],
    [
      'a terminal that fails to leave raw mode',
      readArgs,
      {},
      () => new FailingTerminal([`${fakeIng.userId}\r`], false),
      ['ING username: ', '\n'],
    ],
  ] as const)('%s cancels without contacting ING and restores the terminal', async (_name, args, env, terminal, prompts) => {
    const used = terminal();
    const result = await live.run('initial', { args, env, terminal: used });
    expect(result.code).toBe(2);
    expect(result.err).toEqual([...prompts, `${cancelled}\n`]);
    expect(result.out).toEqual([]);
    expect(result.counts).toEqual({ factory: 0, wire: 0 });
    expect(used.rawModes.at(-1)).toBe(false);
    expect(used.events).toContain('pause');
    expect(used.paused).toBe(true);
    expect(used.listenerCount).toBe(0);
  });
});
