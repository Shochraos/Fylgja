import { afterEach, describe, expect, spyOn, test } from 'bun:test';
import * as filesystem from 'node:fs/promises';
import { chmod, mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  checkWindow,
  defaultDataDirectory,
  isInsideDirectory,
  type LiveConfig,
  loadConfig,
  parseCommand,
  setupMessages,
} from '../src/live-check/settings';
import { expectPrivateOutput } from './fixtures/canaries';

const validConfig: LiveConfig = { accountKey: 'ing-giro-fixture', iban: 'DE57500105170000000042', productId: 'SYNTHETIC-ING-PRODUCT' };

describe('defaultDataDirectory', () => {
  test('uses an absolute XDG_STATE_HOME', () => {
    expect(defaultDataDirectory({ XDG_STATE_HOME: '/x/state' }, '/home/o')).toBe('/x/state/finance-tracker/ing-live');
  });

  test('falls back to the home directory', () => {
    expect(defaultDataDirectory({}, '/home/o')).toBe('/home/o/.local/state/finance-tracker/ing-live');
  });

  test('ignores a relative or empty XDG_STATE_HOME', () => {
    expect(defaultDataDirectory({ XDG_STATE_HOME: 'rel' }, '/home/o')).toBe('/home/o/.local/state/finance-tracker/ing-live');
    expect(defaultDataDirectory({ XDG_STATE_HOME: '' }, '/home/o')).toBe('/home/o/.local/state/finance-tracker/ing-live');
  });
});

describe('parseCommand', () => {
  const parse = (args: readonly string[]) => parseCommand(args, {}, '/home/o', '/work');
  const defaultDirectory = '/home/o/.local/state/finance-tracker/ing-live';

  test('accepts read with a window', () => {
    expect(parse(['read', '--from=2026-01-01', '--to=2026-01-31'])).toEqual({
      kind: 'read',
      dir: defaultDirectory,
      from: '2026-01-01',
      to: '2026-01-31',
      diagnose: false,
    });
  });

  test('accepts options in any order', () => {
    expect(parse(['read', '--to=2026-01-31', '--dir=/d', '--from=2026-01-01'])).toEqual({
      kind: 'read',
      dir: '/d',
      from: '2026-01-01',
      to: '2026-01-31',
      diagnose: false,
    });
  });

  test('accepts --diagnose on read', () => {
    const flagged = parse(['read', '--from=2026-01-01', '--to=2026-01-31', '--diagnose']);
    expect(flagged).toEqual({
      kind: 'read',
      dir: defaultDirectory,
      from: '2026-01-01',
      to: '2026-01-31',
      diagnose: true,
    });
    const first = parse(['read', '--diagnose', '--from=2026-01-01', '--to=2026-01-31']);
    expect(first?.kind).toBe('read');
    expectPrivateOutput(JSON.stringify([flagged, first]), '');
  });

  test.each([
    [['read', '--from=2026-01-01', '--to=2026-01-31', '--diagnose=1']],
    [['read', '--from=2026-01-01', '--to=2026-01-31', '--diagnose', '--diagnose']],
    [['read', '--diagnose']],
    [['reset-auth', '--diagnose']],
    [['recover', '--diagnose']],
  ] as const)('rejects the diagnose flag in %p', (args) => {
    const parsed = parse(args);
    expect(parsed).toBeUndefined();
    expectPrivateOutput(String(parsed), '');
  });

  test('names --diagnose in the usage message', () => {
    expect(setupMessages.usage).toBe(
      'Usage: bun run live-check read --from=YYYY-MM-DD --to=YYYY-MM-DD [--dir=PATH] [--diagnose] | reset-auth [--dir=PATH] | recover [--dir=PATH]',
    );
    expectPrivateOutput(setupMessages.usage, '');
  });

  test('accepts reset-auth', () => {
    expect(parse(['reset-auth'])).toEqual({ kind: 'reset-auth', dir: defaultDirectory });
  });

  test('resolves a relative directory against the working directory', () => {
    expect(parse(['recover', '--dir=rel/dir'])).toEqual({ kind: 'recover', dir: '/work/rel/dir' });
  });

  test('uses the environment for the default directory', () => {
    expect(parseCommand(['reset-auth'], { XDG_STATE_HOME: '/x/state' }, '/home/o', '/work')).toEqual({
      kind: 'reset-auth',
      dir: '/x/state/finance-tracker/ing-live',
    });
  });

  test.each([
    [[]],
    [['read']],
    [['read', '--from=2026-01-01']],
    [['read', '--to=2026-01-31']],
    [['read', '--from', '2026-01-01', '--to=2026-01-31']],
    [['read', '--from=2026-01-01', '--from=2026-01-02', '--to=2026-01-31']],
    [['read', '--from=2026-01-01', '--to=2026-01-31', '--dir=/a', '--dir=/b']],
    [['read', '--from=2026-01-01', '--to=2026-01-31', '--mode=live']],
    [['read', '--from=', '--to=2026-01-31']],
    [['read', '--from=2026-01-01', '--to=2026-01-31', 'extra']],
    [['reset-auth', '--from=2026-01-01']],
    [['recover', '--to=2026-01-31']],
    [['reset-auth', '--dir=']],
    [['reset-auth', '--dir']],
    [['reset-auth', '--=x']],
    [['fetch']],
  ] as const)('rejects %p', (args) => {
    expect(parse(args)).toBeUndefined();
  });
});

describe('isInsideDirectory', () => {
  test('compares resolved paths', () => {
    expect(isInsideDirectory('/repo/x', '/repo')).toBe(true);
    expect(isInsideDirectory('/repo', '/repo')).toBe(true);
    expect(isInsideDirectory('/repo-other', '/repo')).toBe(false);
    expect(isInsideDirectory('/repo/../elsewhere', '/repo')).toBe(false);
    expect(isInsideDirectory('/repo/x/', '/repo/')).toBe(true);
    expect(isInsideDirectory('/repo/a/../../elsewhere', '/repo')).toBe(false);
    expect(isInsideDirectory('/repo/..hidden', '/repo')).toBe(true);
  });

  describe('with real directories', () => {
    let base: string | undefined;

    afterEach(async () => {
      if (base !== undefined) await rm(base, { recursive: true, force: true });
      base = undefined;
    });

    test('follows a symlink that points into the repository', async () => {
      base = await mkdtemp(join(tmpdir(), 'ft-inside-'));
      await mkdir(join(base, 'repo'));
      await symlink(join(base, 'repo'), join(base, 'link'));
      expect(isInsideDirectory(join(base, 'link'), join(base, 'repo'))).toBe(true);
      expect(isInsideDirectory(join(base, 'link', 'not-yet', 'made'), join(base, 'repo'))).toBe(true);
      expect(isInsideDirectory(join(base, 'repo'), join(base, 'link'))).toBe(true);
      expect(isInsideDirectory(join(base, 'other'), join(base, 'repo'))).toBe(false);
    });
  });
});

describe('checkWindow', () => {
  const now = new Date('2026-02-01T12:00:00Z');

  test('accepts a closed window', () => {
    expect(checkWindow('2026-01-01', '2026-01-31', now)).toBe(true);
    expect(checkWindow('2026-01-31', '2026-01-31', now)).toBe(true);
  });

  test('rejects a window that is not closed', () => {
    expect(checkWindow('2026-01-01', '2026-02-01', now)).toBe(false);
    expect(checkWindow('2026-01-01', '2026-02-02', now)).toBe(false);
  });

  test('rejects from after to', () => {
    expect(checkWindow('2026-01-31', '2026-01-01', now)).toBe(false);
  });

  test('limits the window to 90 days back', () => {
    expect(checkWindow('2025-11-02', '2026-01-31', now)).toBe(false);
    expect(checkWindow('2025-11-03', '2026-01-31', now)).toBe(true);
  });

  test('rejects impossible dates', () => {
    expect(checkWindow('2026-02-30', '2026-02-30', now)).toBe(false);
    expect(checkWindow('2026-01-01', '2026-1-31', now)).toBe(false);
    expect(checkWindow('', '', now)).toBe(false);
  });

  test('uses the Berlin calendar day', () => {
    expect(checkWindow('2026-01-01', '2026-02-01', new Date('2026-02-01T23:30:00Z'))).toBe(true);
  });
});

describe('loadConfig', () => {
  let directory: string | undefined;

  async function fresh(): Promise<string> {
    directory = await mkdtemp(join(tmpdir(), 'ft-config-'));
    await chmod(directory, 0o700);
    return directory;
  }

  async function write(text: string, mode = 0o600): Promise<string> {
    const dir = await fresh();
    const path = join(dir, 'config.json');
    await writeFile(path, text);
    await chmod(path, mode);
    return dir;
  }

  afterEach(async () => {
    if (directory !== undefined) await rm(directory, { recursive: true, force: true });
    directory = undefined;
  });

  test('still returns the config when closing the file fails after a successful read', async () => {
    const dir = await write(JSON.stringify(validConfig));
    const original = filesystem.open;
    const open = spyOn(filesystem, 'open').mockImplementation(async (...args: Parameters<typeof original>) => {
      const handle = await original(...args);
      if (args[0] === join(dir, 'config.json')) {
        const close = handle.close.bind(handle);
        handle.close = async () => {
          await close();
          throw new Error('close failed');
        };
      }
      return handle;
    });
    try {
      expect(await loadConfig(dir)).toEqual(validConfig);
      expect(open).toHaveBeenCalled();
    } finally {
      open.mockRestore();
    }
  });

  test('returns configMissing without a file', async () => {
    expect(await loadConfig(await fresh())).toBe('configMissing');
  });

  test('returns configMissing without the directory', async () => {
    const dir = await fresh();
    expect(await loadConfig(join(dir, 'absent'))).toBe('configMissing');
  });

  test('returns configUnsafe for a group-readable file', async () => {
    expect(await loadConfig(await write(JSON.stringify(validConfig), 0o644))).toBe('configUnsafe');
  });

  test('returns configUnsafe for a group-writable file', async () => {
    expect(await loadConfig(await write(JSON.stringify(validConfig), 0o620))).toBe('configUnsafe');
  });

  test('returns configUnsafe for a read-only file', async () => {
    expect(await loadConfig(await write(JSON.stringify(validConfig), 0o400))).toBe('configUnsafe');
  });

  test('returns configUnsafe for an executable owner-only file', async () => {
    expect(await loadConfig(await write(JSON.stringify(validConfig), 0o700))).toBe('configUnsafe');
  });

  test('returns configUnsafe for an open directory', async () => {
    const dir = await write(JSON.stringify(validConfig));
    await chmod(dir, 0o755);
    expect(await loadConfig(dir)).toBe('configUnsafe');
  });

  test('returns configUnsafe when the directory is a symlink', async () => {
    const dir = await write(JSON.stringify(validConfig));
    const link = `${dir}-link`;
    await symlink(dir, link);
    try {
      expect(await loadConfig(link)).toBe('configUnsafe');
    } finally {
      await rm(link, { force: true });
    }
  });

  test('returns configUnsafe when the path is a file', async () => {
    const dir = await write(JSON.stringify(validConfig));
    expect(await loadConfig(join(dir, 'config.json'))).toBe('configUnsafe');
  });

  test('returns configUnsafe for a symlinked config.json', async () => {
    const dir = await fresh();
    const target = join(dir, 'real.json');
    await writeFile(target, JSON.stringify(validConfig));
    await chmod(target, 0o600);
    await symlink(target, join(dir, 'config.json'));
    expect(await loadConfig(dir)).toBe('configUnsafe');
  });

  test('returns configUnsafe when config.json is a directory', async () => {
    const dir = await fresh();
    await mkdir(join(dir, 'config.json'), { mode: 0o700 });
    expect(await loadConfig(dir)).toBe('configUnsafe');
  });

  test('returns configUnsafe for a FIFO named config.json without hanging', async () => {
    const dir = await fresh();
    const path = join(dir, 'config.json');
    expect(Bun.spawnSync(['mkfifo', path]).exitCode).toBe(0);
    await chmod(path, 0o600);
    expect(await loadConfig(dir)).toBe('configUnsafe');
  }, 5000);

  test('returns configInvalid for malformed UTF-8 inside a value', async () => {
    const dir = await fresh();
    const path = join(dir, 'config.json');
    const head = Buffer.from('{"accountKey":"a');
    const tail = Buffer.from(`b","iban":"${validConfig.iban}","productId":"${validConfig.productId}"}`);
    await writeFile(path, Buffer.concat([head, Buffer.from([0xff]), tail]));
    await chmod(path, 0o600);
    expect(await loadConfig(dir)).toBe('configInvalid');
  });

  describe('ancestors of the data directory', () => {
    async function nested(ancestorMode: number): Promise<{ ancestor: string; data: string }> {
      const base = await fresh();
      const ancestor = join(base, 'ancestor');
      const data = join(ancestor, 'data');
      await mkdir(data, { recursive: true, mode: 0o700 });
      await chmod(data, 0o700);
      const path = join(data, 'config.json');
      await writeFile(path, JSON.stringify(validConfig));
      await chmod(path, 0o600);
      await chmod(ancestor, ancestorMode);
      return { ancestor, data };
    }

    test('returns configMissing for an absent ancestor', async () => {
      const base = await fresh();
      expect(await loadConfig(join(base, 'absent', 'data'))).toBe('configMissing');
    });

    test('accepts a private ancestor', async () => {
      const { data } = await nested(0o700);
      expect(await loadConfig(data)).toEqual(validConfig);
    });

    test('returns configUnsafe for a world-writable ancestor', async () => {
      const { data } = await nested(0o777);
      expect(await loadConfig(data)).toBe('configUnsafe');
    });

    test('returns configUnsafe for a group-writable ancestor', async () => {
      const { data } = await nested(0o770);
      expect(await loadConfig(data)).toBe('configUnsafe');
    });

    test('accepts a world-writable ancestor with the sticky bit', async () => {
      const { data } = await nested(0o1777);
      expect(await loadConfig(data)).toEqual(validConfig);
    });

    test('returns configUnsafe for a symlinked ancestor', async () => {
      const { ancestor, data } = await nested(0o700);
      const link = `${ancestor}-link`;
      await symlink(ancestor, link);
      try {
        expect(await loadConfig(join(link, 'data'))).toBe('configUnsafe');
        expect(await loadConfig(data)).toEqual(validConfig);
      } finally {
        await rm(link, { force: true });
      }
    });

    test('returns configUnsafe when an ancestor is a file', async () => {
      const base = await fresh();
      await writeFile(join(base, 'file'), '');
      expect(await loadConfig(join(base, 'file', 'data'))).toBe('configUnsafe');
    });
  });

  test.each([
    ['invalid JSON', '{'],
    ['a non-object', '[]'],
    ['null', 'null'],
    ['an extra key', JSON.stringify({ ...validConfig, extra: 'x' })],
    ['a missing key', JSON.stringify({ accountKey: validConfig.accountKey, iban: validConfig.iban })],
    ['a non-string value', JSON.stringify({ ...validConfig, productId: 7 })],
    ['an empty accountKey', JSON.stringify({ ...validConfig, accountKey: ' ' })],
    ['an accountKey with a control character', JSON.stringify({ ...validConfig, accountKey: 'a\nb' })],
    ['a foreign IBAN', JSON.stringify({ ...validConfig, iban: 'FR7630006000011234567890189' })],
    ['a short IBAN', JSON.stringify({ ...validConfig, iban: 'DE5750010517' })],
    ['a lowercase IBAN', JSON.stringify({ ...validConfig, iban: 'de57500105170000000042' })],
    ['a productId with a space', JSON.stringify({ ...validConfig, productId: 'a b' })],
    ['a productId that is too long', JSON.stringify({ ...validConfig, productId: 'A'.repeat(26) })],
    ['an empty productId', JSON.stringify({ ...validConfig, productId: '' })],
    ['an oversized file', JSON.stringify({ ...validConfig, accountKey: 'k'.repeat(5000) })],
    ['an overlong accountKey', JSON.stringify({ ...validConfig, accountKey: 'k'.repeat(513) })],
    ['an accountKey of 257 characters', JSON.stringify({ ...validConfig, accountKey: 'k'.repeat(257) })],
    ['an accountKey of 512 characters', JSON.stringify({ ...validConfig, accountKey: 'k'.repeat(512) })],
    ['a wrong IBAN checksum', JSON.stringify({ ...validConfig, iban: 'DE58500105170000000042' })],
    ['the placeholder IBAN', JSON.stringify({ ...validConfig, iban: 'DE00500105170000000000' })],
    ['a non-ING bank code', JSON.stringify({ ...validConfig, iban: 'DE89370400440532013000' })],
  ])('returns configInvalid for %s', async (_name, text) => {
    expect(await loadConfig(await write(text))).toBe('configInvalid');
  });

  test('accepts a file of exactly 4096 bytes', async () => {
    const body = JSON.stringify(validConfig);
    const text = `${body}${' '.repeat(4096 - body.length)}`;
    expect(text.length).toBe(4096);
    expect(await loadConfig(await write(text))).toEqual(validConfig);
  });

  test('rejects a file of 4097 bytes', async () => {
    const body = JSON.stringify(validConfig);
    expect(await loadConfig(await write(`${body}${' '.repeat(4097 - body.length)}`))).toBe('configInvalid');
  });

  test('returns the valid config', async () => {
    expect(await loadConfig(await write(JSON.stringify(validConfig)))).toEqual(validConfig);
  });

  test('accepts an accountKey of 256 characters', async () => {
    const config = { ...validConfig, accountKey: 'k'.repeat(256) };
    expect(await loadConfig(await write(JSON.stringify(config)))).toEqual(config);
  });

  test('accepts a productId of 25 characters', async () => {
    const config = { ...validConfig, productId: 'A'.repeat(25) };
    expect(await loadConfig(await write(JSON.stringify(config)))).toEqual(config);
  });
});

describe('setupMessages', () => {
  test('are single lines without placeholders', () => {
    for (const message of Object.values(setupMessages)) {
      expect(message).not.toContain('{');
      expect(message).not.toContain('\n');
      expect(message.length).toBeGreaterThan(0);
    }
  });

  test('covers every problem', () => {
    expect(Object.keys(setupMessages).sort()).toEqual(
      [
        'configInvalid',
        'configMissing',
        'configUnsafe',
        'databaseUnavailable',
        'databaseUrlInvalid',
        'databaseUrlMissing',
        'directoryEmpty',
        'directoryInsideRepository',
        'sessionKeyInvalid',
        'sessionKeyMissing',
        'usage',
        'windowInvalid',
      ].sort(),
    );
  });

  test.each([
    ['databaseUrlMissing', 'DATABASE_URL'],
    ['databaseUrlInvalid', 'DATABASE_URL'],
    ['databaseUnavailable', 'DATABASE_URL'],
    ['sessionKeyMissing', 'FINANCE_TRACKER_SESSION_KEY'],
    ['sessionKeyInvalid', 'FINANCE_TRACKER_SESSION_KEY'],
  ] as const)('%s names %s', (problem, variable) => {
    expect(setupMessages[problem]).toContain(variable);
    expectPrivateOutput(setupMessages[problem], '');
  });

  test('explains an empty --dir', () => {
    expect(setupMessages.directoryEmpty).toBe('--dir is empty. Set DIR first, or leave out --dir to use the default data directory.');
    expectPrivateOutput(setupMessages.directoryEmpty, '');
  });
});
