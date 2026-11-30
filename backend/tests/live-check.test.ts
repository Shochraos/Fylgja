import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { chmod, copyFile, mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { IngScenario } from '../src/banking/fints/fake-ing-bank';
import { fakeIng, fakeIngBank, fakeNow, fakeWindow, privateCanary } from '../src/banking/fints/fake-ing-bank';
import { LocalStateStore } from '../src/banking/state-store';
import { type LiveCheckIo, runLiveCheck } from '../src/live-check/command';
import { setupMessages } from '../src/live-check/settings';
import { FakeTerminal } from './fixtures/fake-terminal';

const notInteractive = 'live-check read needs an interactive terminal. It never reads a login from pipes, files or CI.';
const cancelled = 'Cancelled. Nothing was sent to ING.';
const sensitive = [fakeIng.pin, fakeIng.userId, fakeIng.iban, fakeIng.productId, privateCanary, '-1234'];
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
      const bank = fakeIngBank(scenario).exchange;
      return (...parameters) => {
        counts.wire += 1;
        return bank(...parameters);
      };
    },
    clock: fakeNow,
  };
  const code = await runLiveCheck(io);
  const everything = [...out, ...err].join('\n');
  for (const secret of sensitive) expect(everything.includes(secret)).toBe(false);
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
    expect(result.out).toEqual(['complete: 2 bookings from 2026-01-01 to 2026-01-31, 2 new.', `Saved to ${dir}/bookings.json.`]);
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
    expect(result.out).toEqual(['complete: 3 bookings from 2026-01-01 to 2026-01-31, 1 new.', `Saved to ${dir}/bookings.json.`]);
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
      'Login halted. Check your login in online banking before running reset-auth.',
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
      'Saving bookings failed. The checkpoint did not move. Retry the same period.',
    ]);
    expect(await exists(join(dir, 'state', 'state.json'))).toBe(false);
  });

  test('reports an interrupted read as incomplete', async () => {
    const result = await run('interrupted');
    expect(result.code).toBe(1);
    expect(result.out).toEqual(['incomplete (transportFailed)', 'Nothing was saved. Note the reason above.']);
    expect(await exists(join(dir, 'bookings.json'))).toBe(false);
  });

  test('reports a failed login without a login in the output', async () => {
    const result = await run('initial', { terminal: new FakeTerminal([' \r', ' \r']) });
    expect(result.code).toBe(1);
    expect(result.out).toEqual(['failed (invalidProfile)', 'Nothing was saved. Note the reason above.']);
    expect(result.counts.wire).toBe(0);
  });

  test('reports another run holding the directory', async () => {
    const store = new LocalStateStore(join(dir, 'state'));
    let release: () => void = () => {};
    let entered: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const inside = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const holder = store.withAccount(fakeIng.accountKey, async () => {
      entered();
      await gate;
    });
    await inside;
    const result = await run('initial');
    release();
    await holder;
    expect(result.code).toBe(1);
    expect(result.out).toEqual(['busy', 'Another live check is using this data directory.']);
    expect(result.counts.wire).toBe(0);
  });

  describe('with an interrupted previous run', () => {
    beforeEach(async () => {
      const state = join(dir, 'state');
      const store = new LocalStateStore(state);
      const marker = join(scratch, 'marker.json');
      let release: () => void = () => {};
      let entered: () => void = () => {};
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      const inside = new Promise<void>((resolve) => {
        entered = resolve;
      });
      const holder = store.withAccount(fakeIng.accountKey, async () => {
        await copyFile(join(state, 'interrupted-run.json'), marker);
        entered();
        await gate;
      });
      await inside;
      release();
      await holder;
      await copyFile(marker, join(state, 'interrupted-run.json'));
      await chmod(join(state, 'interrupted-run.json'), 0o600);
    });

    test('a read asks for recovery', async () => {
      const result = await run('initial');
      expect(result.code).toBe(1);
      expect(result.out).toEqual(['recoveryRequired (interruptedRun)', 'A previous run was interrupted. Run: bun run live-check recover']);
      expect(result.counts.wire).toBe(0);
    });

    test('recover halts authentication until reset-auth', async () => {
      const recovered = await run('initial', { args: ['recover', `--dir=${dir}`] });
      expect(recovered.code).toBe(0);
      expect(recovered.out).toEqual(['Recovered. Authentication is halted; run reset-auth before the next read.']);
      expect(recovered.counts.factory).toBe(0);
      const halted = await run('initial');
      expect(halted.out[0]).toBe('authHalted');
      expect(halted.counts.wire).toBe(0);
    });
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

  test('CI is set', async () => {
    await refused({ env: { CI: 'true' } }, notInteractive);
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
