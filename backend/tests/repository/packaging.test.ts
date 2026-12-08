import { describe, expect, test } from 'bun:test';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { failureReasons } from '../../src/banking/fints/types';
import { deriveSessionKey } from '../../src/crypto/session-key';
import type { ImportRefusal } from '../../src/live-check/bookings-import';
import { waitingForDatabase } from '../../src/live-check/database-wait';
import { readLiveConfig, setupMessages } from '../../src/live-check/settings';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const read = (name: string) => readFileSync(`${root}${name}`, 'utf8');
const pinnedPostgres = 'postgres:18-alpine@sha256:0115267ab5a509022df9319c77be365cef335adb71556c75f60f5360ee247e71';
const pinnedBun = 'oven/bun:1.4.4-alpine@sha256:4cf82f5686b196504fe119db3fcd9185b191f82ece82c40680e597228ec6070a';

interface Service {
  image?: string;
  build?: unknown;
  env_file?: unknown;
  environment?: Record<string, string>;
  depends_on?: Record<string, { condition?: string; required?: boolean }>;
  profiles?: string[];
  ports?: unknown;
  expose?: unknown;
  volumes?: string[];
  healthcheck?: { test?: string[] };
  stdin_open?: boolean;
  tty?: boolean;
  init?: boolean;
  read_only?: boolean;
  cap_drop?: string[];
  security_opt?: string[];
  tmpfs?: string[];
  stop_grace_period?: string;
}

function readCompose(): { services: Record<string, Service>; volumes?: Record<string, unknown> } {
  return Bun.YAML.parse(read('docker-compose.yml')) as { services: Record<string, Service>; volumes?: Record<string, unknown> };
}

function readEnvExample(): Map<string, string> {
  const entries = new Map<string, string>();
  for (const line of read('.env.example').split('\n')) {
    if (line.trim() === '') continue;
    const match = /^([A-Z_]+)=(.*)$/.exec(line);
    expect(match).not.toBeNull();
    entries.set(match?.[1] ?? '', match?.[2] ?? '');
  }
  return entries;
}

function dockerInstructions(): { keyword: string; args: string }[] {
  return read('Dockerfile')
    .replace(/\\\n/g, ' ')
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '' && !line.startsWith('#'))
    .map((line) => {
      const [keyword = '', ...rest] = line.split(/\s+/);
      return { keyword: keyword.toUpperCase(), args: rest.join(' ') };
    });
}

function gitIgnores(path: string): boolean {
  return Bun.spawnSync(['git', 'check-ignore', '--quiet', '--no-index', path], { cwd: root }).exitCode === 0;
}

describe('docker-compose.yml', () => {
  test('runs the app from the local build with the .env file and no terminal of its own', () => {
    const app = readCompose().services.app;
    expect(app?.build).toBe('.');
    expect(app?.env_file).toBe('.env');
    expect(app?.depends_on).toEqual({ postgres: { condition: 'service_started', required: false } });
    expect(app?.stdin_open).toBeUndefined();
    expect(app?.tty).toBeUndefined();
  });

  test('hardens the app container and forwards signals through an init process', () => {
    const app = readCompose().services.app;
    expect(app?.init).toBe(true);
    expect(app?.read_only).toBe(true);
    expect(app?.cap_drop).toEqual(['ALL']);
    expect(app?.security_opt).toEqual(['no-new-privileges:true']);
    expect(app?.tmpfs).toEqual(['/tmp']);
  });

  test('gives running bank syncs longer than the 30 s server settle to finish on stop', () => {
    expect(readCompose().services.app?.stop_grace_period).toBe('40s');
  });

  test('starts the PostgreSQL container by default, pinned like CI, with the password from DATABASE_PASSWORD', () => {
    const postgres = readCompose().services.postgres;
    expect(postgres?.image).toBe(pinnedPostgres);
    expect(postgres?.profiles).toBeUndefined();
    expect(postgres?.environment).toEqual({
      POSTGRES_USER: 'finance',
      POSTGRES_DB: 'finance',
      POSTGRES_PASSWORD: '${DATABASE_PASSWORD:?Set DATABASE_PASSWORD in .env}',
    });
    expect(postgres?.healthcheck?.test).toEqual(['CMD', 'pg_isready', '-h', '127.0.0.1', '-U', 'finance', '-d', 'finance']);
  });

  test('keeps the database in a named volume', () => {
    const compose = readCompose();
    const [mount = ''] = compose.services.postgres?.volumes ?? [];
    const [name = '', target] = mount.split(':');
    expect(target).toBe('/var/lib/postgresql');
    expect(Object.keys(compose.volumes ?? {})).toContain(name);
  });

  test('keeps config.yaml of the app in the named config volume', () => {
    const compose = readCompose();
    expect(compose.services.app?.volumes).toEqual(['config:/config']);
    expect(compose.volumes).toEqual({ 'postgres-data': {}, config: {} });
  });

  test('publishes only the API port of the app, on the loopback address', () => {
    const services = readCompose().services;
    expect(services.app?.ports).toEqual(['127.0.0.1:8080:8080']);
    expect(services.postgres?.ports).toBeUndefined();
    for (const service of Object.values(services)) expect(service.expose).toBeUndefined();
  });
});

describe('Dockerfile', () => {
  const instructions = dockerInstructions();
  const of = (keyword: string) => instructions.filter((item) => item.keyword === keyword).map((item) => item.args);

  test('builds on the pinned Bun image', () => {
    expect(of('FROM')).toEqual([pinnedBun]);
  });

  test('installs locked production dependencies after copying the patch', () => {
    const install = instructions.findIndex((item) => item.keyword === 'RUN' && item.args.includes('bun install'));
    const patches = instructions.findIndex((item) => item.keyword === 'COPY' && item.args.startsWith('backend/patches '));
    expect(instructions[install]?.args).toContain('--frozen-lockfile');
    expect(instructions[install]?.args).toContain('--production');
    expect(patches).toBeGreaterThan(-1);
    expect(patches).toBeLessThan(install);
  });

  test('copies the sources, scripts, migrations and patches', () => {
    const sources = of('COPY').flatMap((args) => args.split(' ').slice(0, -1));
    for (const path of [
      'backend/package.json',
      'backend/bun.lock',
      'backend/patches',
      'backend/src',
      'backend/scripts',
      'backend/drizzle',
    ]) {
      expect(sources).toContain(path);
    }
  });

  test('runs the API server as the bun user on port 8080', () => {
    const user = instructions.map((item) => item.keyword).lastIndexOf('USER');
    const entry = instructions.findIndex((item) => item.keyword === 'ENTRYPOINT');
    expect(of('USER')).toEqual(['bun']);
    expect(user).toBeLessThan(entry);
    expect(JSON.parse(instructions[entry]?.args ?? 'null')).toEqual(['bun', 'run', '--no-env-file', 'scripts/serve.ts']);
    expect(of('EXPOSE')).toEqual(['8080']);
  });

  test('installs the live-check command as root-owned and executable before switching user', () => {
    const install = instructions.findIndex(
      (item) => item.keyword === 'RUN' && item.args === 'install -o root -g root -m 0755 scripts/live-check.sh /usr/local/bin/live-check',
    );
    const scripts = instructions.findIndex((item) => item.keyword === 'COPY' && item.args.startsWith('backend/scripts '));
    const user = instructions.findIndex((item) => item.keyword === 'USER');
    expect(install).toBeGreaterThan(scripts);
    expect(install).toBeLessThan(user);
  });

  test('creates /config for the bun user only, before switching user', () => {
    const config = instructions.findIndex((item) => item.keyword === 'RUN' && item.args === 'install -d -o bun -g bun -m 0700 /config');
    const user = instructions.findIndex((item) => item.keyword === 'USER');
    expect(config).toBeGreaterThan(-1);
    expect(config).toBe(user - 1);
  });

  test('makes the copied app files readable for any user while root keeps them', () => {
    const lastCopy = instructions.map((item) => item.keyword).lastIndexOf('COPY');
    const user = instructions.findIndex((item) => item.keyword === 'USER');
    const chmod = instructions.findIndex((item) => item.keyword === 'RUN' && item.args === 'chmod -R a+rX /app');
    expect(chmod).toBeGreaterThan(lastCopy);
    expect(chmod).toBeLessThan(user);
    expect(of('COPY').some((args) => args.includes('--chown'))).toBe(false);
  });
});

describe('live-check wrapper', () => {
  test('runs the live check with POSIX sh and passes every argument through', () => {
    expect(read('backend/scripts/live-check.sh')).toBe('#!/bin/sh\nexec bun run --no-env-file /app/scripts/live-check.ts "$@"\n');
  });
});

describe('.dockerignore', () => {
  const lines = read('.dockerignore')
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '');

  test('excludes everything by default and adds back only what the image needs', () => {
    expect(lines[0]).toBe('*');
    expect(lines.filter((line) => line.startsWith('!')).sort()).toEqual([
      '!backend/bun.lock',
      '!backend/drizzle/',
      '!backend/package.json',
      '!backend/patches/',
      '!backend/scripts/',
      '!backend/src/',
    ]);
  });

  test('still excludes secrets, agent notes and local state', () => {
    for (const entry of ['.git', '.hermes', '.superpowers', '.env', 'node_modules', 'result', '**/.env', '**/.env.*', '**/node_modules']) {
      expect(lines).toContain(entry);
    }
    expect(lines.lastIndexOf('**/.env')).toBeGreaterThan(lines.map((line) => line.startsWith('!')).lastIndexOf(true));
  });
});

describe('.env files', () => {
  test('.env is git-ignored and .env.example is not', () => {
    expect(gitIgnores('.env')).toBe(true);
    expect(gitIgnores('.env.example')).toBe(false);
    expect(existsSync(`${root}.env.example`)).toBe(true);
  });

  test('.env.example names exactly the plain-text settings with placeholders', () => {
    expect([...readEnvExample()]).toEqual([
      ['DATABASE_PASSWORD', 'CHANGE_ME'],
      ['FINANCE_TRACKER_SESSION_KEY', 'CHANGE_ME'],
      ['FINANCE_TRACKER_PUBLIC_URL', 'https://finance.example.internal'],
      ['FINANCE_TRACKER_TRUSTED_PROXY', '172.17.0.1'],
      ['FINANCE_TRACKER_ACCOUNTS', 'my-giro=DE00500105170000000000'],
      ['FINANCE_TRACKER_DEPOTS', 'my-depot=0000000000'],
    ]);
  });

  test('.env.example contains no real-looking secret or account', async () => {
    const entries = readEnvExample();
    expect(await deriveSessionKey(entries.get('FINANCE_TRACKER_SESSION_KEY'))).toBe('sessionKeyInvalid');
    expect(entries.get('FINANCE_TRACKER_ACCOUNTS')).toBe('my-giro=DE00500105170000000000');
    expect(entries.get('FINANCE_TRACKER_DEPOTS')).toBe('my-depot=0000000000');
    expect(readLiveConfig(Object.fromEntries(entries), { requireAccounts: true })).toBe('accountsInvalid');
    for (const value of entries.values()) expect(value).not.toMatch(/[A-Za-z0-9+/]{32,}={0,2}/);
  });
});

describe('README.md', () => {
  const readme = read('README.md');

  test('the reason table lists exactly the failure reasons and the import refusals', () => {
    const start = readme.indexOf('| Area | Reasons |');
    const end = readme.indexOf('\n\n', start);
    expect(start).toBeGreaterThan(-1);
    const listed = [...readme.slice(start, end).matchAll(/`([A-Za-z]+)`/g)].map((match) => match[1]);
    const importOnly: readonly ImportRefusal[] = ['importInvalid', 'importConflict', 'importRejected', 'accountKeyMismatch'];
    expect(new Set(listed).size).toBe(listed.length);
    expect(listed.sort()).toEqual([...new Set([...failureReasons, ...importOnly])].sort());
  });

  test('explains the own PostgreSQL server settings and the host port override', () => {
    const lines = readme.split('\n');
    expect(lines).toContain('    profiles: [disabled]');
    expect(lines).toContain('    ports: !override');
    expect(readme).toContain('needs the `CREATE` privilege on the database itself');
    expect(gitIgnores('compose.override.yaml')).toBe(true);
    for (const [name, fallback] of [
      ['DATABASE_HOST', 'postgres'],
      ['DATABASE_PORT', '5432'],
      ['DATABASE_NAME', 'finance'],
      ['DATABASE_USER', 'finance'],
    ])
      expect(lines.some((line) => line.startsWith(`| \`${name}\` | Optional | \`${fallback}\` | `))).toBe(true);
  });

  test('names the removed settings only in the upgrade note', () => {
    const start = readme.indexOf('\n### Upgrading from an earlier version\n');
    const end = readme.indexOf('\n### ', start + 1);
    expect(start).toBeGreaterThan(-1);
    const note = readme.slice(start, end);
    const rest = (readme.slice(0, start) + readme.slice(end)).replaceAll('FINANCE_TRACKER_TEST_DATABASE_URL', '');
    const removed = [
      'COMPOSE_PROFILES',
      'DATABASE_URL',
      'POSTGRES_PASSWORD',
      'FINANCE_TRACKER_SYNC_TIME',
      'FINANCE_TRACKER_PRODUCT_ID',
      'FINANCE_TRACKER_PORT',
    ];
    for (const name of removed) expect(note).toContain(`\`${name}\``);
    for (const text of [...removed, 'bundled', 'openssl']) expect(rest).not.toContain(text);
    expect(note).toContain('live-check reset-auth --discard-session');
  });

  test('changes the database password at an interactive prompt, never on the command line', () => {
    const lines = readme.split('\n');
    expect(readme).not.toContain('ALTER ROLE');
    expect(lines).toContain('docker compose exec postgres psql -U finance -d finance');
    expect(readme).toContain('`\\password finance`');
  });

  test('says what the import carries over and when the next read must start', () => {
    expect(readme).not.toContain('checkpoint carries over');
    expect(readme).toContain('Start the next read on or before YYYY-MM-DD.');
    expect(readme).toContain('ING registers it as a new device');
  });

  test('describes a lost connection or failed COMMIT as stateWriteFailed followed by recoveryRequired', () => {
    expect(readme).not.toContain('If that transaction fails, it returns `deliveryFailed`');
    expect(readme).toContain('`failed (stateWriteFailed)`, and the next command returns `recoveryRequired`');
  });

  test('says reset-auth clears the session and any login halt, nothing else', () => {
    expect(readme).toContain('`reset-auth` clears the stored session and any login halt, and nothing else.');
    expect(readme).toContain('If the previous passphrase cannot be restored');
  });

  test('describes no manual SQL for a lost session key', () => {
    expect(readme).not.toContain('UPDATE sync_state');
  });

  test('imports a private readable copy of an existing file through a read-only mount', () => {
    const lines = readme.split('\n');
    const index = lines.findIndex((line) => line.includes(' import --file='));
    const block = lines.slice(index - 2, index + 2).join('\n');
    const command = lines[index] ?? '';
    expect(lines[index - 1]).toBe('COPY="$(mktemp -d)"');
    expect(command).toStartWith('install -m 644 "$FILE" "$COPY/bookings.json" && docker compose run --rm -it --entrypoint live-check ');
    expect(command).toContain(' -v "$COPY/bookings.json:/import/bookings.json:ro" ');
    expect(command).toEndWith(' app import --file=/import/bookings.json');
    expect(lines[index + 1]).toBe('rm -r "$COPY"');
    expect(block).toContain('install -m 644 "$FILE"');
    expect(block).toContain('mktemp -d');
    expect(block).toContain('rm -r');
    expect(readme).not.toContain('test -f "$FILE" &&');
    expect(readme).not.toContain('--user "$(id -u)');
    expect(readme).toContain('change `:ro` to `:ro,Z`');
  });

  test('says the live check waits for the database and Podman works too', () => {
    expect(readme).toContain('waits up to 30 seconds for the database');
    expect(readme).toContain('podman compose');
    expect(readme).toContain('systemctl --user enable --now podman.socket');
    expect(readme).toContain('Docker Compose 2.20 or later as its provider');
  });

  test('writes backups under a private umask in a subshell to a new file', () => {
    const dump = readme.split('\n').find((line) => line.includes('pg_dump') && line.includes('> '));
    expect(dump).toStartWith('(umask 077; docker compose ');
    expect(dump).toEndWith(' > finance-backup.dump)');
    expect(readme).toContain('Delete or move an older `finance-backup.dump` first');
  });

  test('documents pending entries, their failures and their diagnostic stage labels', () => {
    expect(readme).toContain('`my-giro: complete: 12 bookings from 2026-01-01 to 2026-01-31, 3 new, 2 pending.`');
    expect(readme).toContain('Each complete read replaces the saved pending entries of that account, also when ING sends none.');
    expect(readme).toContain('never count toward the bookings or the booked balance');
    expect(readme).toContain('`import` leaves saved pending entries untouched');
    expect(readme).toContain('Nothing was saved for that account and its checkpoint did not move.');
    for (const label of ['mt942Frame', 'mt942Statement', 'mt942Field', 'mt942Other', 'camtPending'])
      expect(readme).toContain(`\`${label}\``);
    expect(readme).toContain('amounts or text of pending entries');
    expect(readme).toContain('and after `mt942Frame` one starting with `mt942`');
    expect(readme).toContain("the new checkpoint and the account's pending entries in one database transaction");
    expect(readme).toContain('If ING sends them with the statement, the result line counts them as `pending`.');
    expect(readme).not.toContain('ING sends them with the statement, and');
    expect(readme).toContain(
      "If the banking library itself cannot read ING's list of pending entries, the account ends with `unexpectedError` instead. Nothing is saved for that account, the command stops, and every remaining account prints `not read`.",
    );
    expect(readme).not.toContain('damaged or in an unexpected format');
    expect(readme).toContain('the `mt940` and `mt942` lines, which use only fixed labels');
  });

  test('documents the depot command, its setting and its diagnostic line', () => {
    expect(readme).toContain('The live check has six commands: `read`, `accounts`, `depot`, `import`, `reset-auth` and `recover`.');
    expect(readme).toContain('`FINANCE_TRACKER_DEPOTS`');
    expect(readme).toContain('docker compose exec -it app live-check depot');
    expect(readme).not.toContain('docker compose run --rm -it app ');
    expect(readme).toContain('`my-depot: complete: 4 holdings on 2026-01-30.`');
    expect(readme).toContain('It never prints your login, depot number, securities, quantities, prices or amounts.');
    expect(readme).toContain('`mt535 line=<n> of=<n> expected=<rule> kind=<line kind> previous=<line kind> endings=<endings>`');
    expect(readme).not.toContain('the trace ends with one line in this form');
    expect(readme).not.toContain('Compare the saved holdings with online banking.');
    expect(readme).toContain(
      "Its trace has an `mt535` line for that depot only when the layout check of ING's statement stopped. If the trace has no `mt535` line, the layout was fine and the numbers, dates or currencies did not fit, for example a total that differs from the sum of the holdings, a value in a currency other than euro, or a statement date in the future.",
    );
    expect(readme).toContain(
      'such as a total that does not add up, a value in a currency other than euro or a statement date in the future, gets no `mt535` line.',
    );
    expect(readme).toContain(
      'If one depot fails for a reason that concerns only that depot, such as a depot that ING does not list for your login or a statement that fails the checks, nothing is saved for that depot and the command continues with the next one.',
    );
    expect(readme).not.toContain('If the answer for one depot is not accepted');
    expect(readme).toContain(
      'If the login is already halted, busy or waiting for `recover`, `depot` prints one line without depot names and reads nothing.',
    );
    expect(readme).toContain(
      '- `FINANCE_TRACKER_DEPOTS` lists the ING securities depots for the [`depot` command](#live-check-on-your-own-machine) as `name=depot number` entries. Delete the line if you have no depot; the other commands do not need it.',
    );
    expect(readme).toContain(
      "The line follows that depot's exchanges with ING, so with several depots it can stand in the middle of the trace",
    );
    expect(readme).toContain('If you have no depot, delete the `FINANCE_TRACKER_DEPOTS` line from `.env`.');
    expect(readme).toContain(
      'An invalid depot list stops every command, not only `depot`, until you fix it, like an invalid account list.',
    );
  });

  test('documents the owner flag of the live check and its two messages', () => {
    expect(readme).toContain('--owner=USERNAME');
    expect(readme).toContain(setupMessages.loginUnowned);
    expect(readme).toContain(setupMessages.ownerUnknown);
    expect(readme).toContain('docker compose run --rm -it --entrypoint live-check app <command>');
  });

  test('documents the start messages of the server', () => {
    expect(readme).toContain(waitingForDatabase);
    expect(readme).toContain('`Listening on port 8080.`');
    expect(readme).toContain('docker compose up -d');
    expect(readme).toContain('docker compose logs app');
  });

  test('tells users to restore a backup recent enough for the next read', () => {
    expect(readme).toContain(
      'restore the database from your latest backup, as described in [Backups](#backups). The next read must start on or before the restored checkpoint, so use a backup from the last 90 days.',
    );
  });
});
