import { describe, expect, test } from 'bun:test';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { deriveSessionKey } from '../../src/crypto/session-key';
import { readLiveConfig } from '../../src/live-check/settings';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const read = (name: string) => readFileSync(`${root}${name}`, 'utf8');
const pinnedPostgres = 'postgres:18-alpine@sha256:0115267ab5a509022df9319c77be365cef335adb71556c75f60f5360ee247e71';
const pinnedBun = 'oven/bun:1.4.4-alpine@sha256:4cf82f5686b196504fe119db3fcd9185b191f82ece82c40680e597228ec6070a';

interface Service {
  image?: string;
  environment?: Record<string, string>;
  profiles?: string[];
  ports?: unknown;
  expose?: unknown;
  volumes?: string[];
  healthcheck?: { test?: string[] };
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

  test('starts the PostgreSQL container by default, pinned like CI, with the password required from DATABASE_PASSWORD', () => {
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

  test('keeps config.yaml of the app and the database in their named volumes', () => {
    const compose = readCompose();
    expect(compose.services.app?.volumes).toEqual(['config:/config']);
    expect(compose.services.postgres?.volumes).toEqual(['postgres-data:/var/lib/postgresql']);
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
  const finalStage = instructions.map((item) => item.keyword).lastIndexOf('FROM');
  const buildStage = instructions.slice(0, finalStage);
  const imageStage = instructions.slice(finalStage);

  test('builds the frontend and the image on the pinned Bun image', () => {
    expect(of('FROM')).toEqual([`${pinnedBun} AS frontend-build`, pinnedBun]);
  });

  test('installs locked production dependencies after copying the patch', () => {
    const install = imageStage.findIndex((item) => item.keyword === 'RUN' && item.args.includes('bun install'));
    const patches = imageStage.findIndex((item) => item.keyword === 'COPY' && item.args.startsWith('backend/patches '));
    expect(imageStage.filter((item) => item.args.includes('bun install'))).toHaveLength(1);
    expect(imageStage[install]?.args).toContain('--frozen-lockfile');
    expect(imageStage[install]?.args).toContain('--production');
    expect(patches).toBeGreaterThan(-1);
    expect(patches).toBeLessThan(install);
  });

  test('builds the frontend from its lockfile in its own stage and ships only the built dist, named by FINANCE_TRACKER_FRONTEND_DIR', () => {
    const runs = buildStage.filter((item) => item.keyword === 'RUN').map((item) => item.args);
    expect(runs).toEqual(['bun install --no-env-file --frozen-lockfile --ignore-scripts', 'bun run --no-env-file build']);
    expect(buildStage.filter((item) => item.keyword === 'COPY').every((item) => item.args.startsWith('frontend'))).toBe(true);
    const fromBuild = imageStage.filter((item) => item.keyword === 'COPY' && item.args.startsWith('--from='));
    expect(fromBuild.map((item) => item.args)).toEqual(['--from=frontend-build /build/frontend/dist ./frontend']);
    expect(imageStage.some((item) => item.keyword === 'COPY' && /^frontend/.test(item.args))).toBe(false);
    expect(of('WORKDIR').at(-1)).toBe('/app');
    expect(of('ENV')).toEqual(['FINANCE_TRACKER_FRONTEND_DIR=/app/frontend']);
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

test('.dockerignore adds back only what the image needs and keeps secrets, agent notes and local state out', () => {
  const lines = read('.dockerignore')
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '');
  expect(lines[0]).toBe('*');
  expect(lines.filter((line) => line.startsWith('!')).sort()).toEqual([
    '!backend/bun.lock',
    '!backend/drizzle/',
    '!backend/package.json',
    '!backend/patches/',
    '!backend/scripts/',
    '!backend/src/',
    '!frontend/',
  ]);
  for (const entry of ['frontend/dist', 'frontend/tests', 'frontend/test-results', 'frontend/playwright-report', 'frontend/.tanstack']) {
    expect(lines.indexOf(entry)).toBeGreaterThan(lines.indexOf('!frontend/'));
  }
  for (const entry of ['.git', '.hermes', '.superpowers', '.env', 'node_modules', 'result', '**/.env', '**/.env.*', '**/node_modules']) {
    expect(lines).toContain(entry);
  }
  expect(lines.lastIndexOf('**/.env')).toBeGreaterThan(lines.map((line) => line.startsWith('!')).lastIndexOf(true));
});

describe('.env files', () => {
  test('.env is git-ignored and .env.example is not', () => {
    expect(gitIgnores('.env')).toBe(true);
    expect(gitIgnores('.env.example')).toBe(false);
    expect(existsSync(`${root}.env.example`)).toBe(true);
  });

  test('.env.example names exactly the plain-text settings with placeholders and no real-looking secret or account', async () => {
    const entries = readEnvExample();
    expect([...entries]).toEqual([
      ['DATABASE_PASSWORD', 'CHANGE_ME'],
      ['FINANCE_TRACKER_SESSION_KEY', 'CHANGE_ME'],
      ['FINANCE_TRACKER_PUBLIC_URL', 'https://finance.example.internal'],
      ['FINANCE_TRACKER_ACCOUNTS', 'my-giro=DE00500105170000000000'],
      ['FINANCE_TRACKER_DEPOTS', 'my-depot=0000000000'],
    ]);
    expect(await deriveSessionKey(entries.get('FINANCE_TRACKER_SESSION_KEY'))).toBe('sessionKeyInvalid');
    expect(readLiveConfig(Object.fromEntries(entries), { requireAccounts: true })).toBe('accountsInvalid');
    for (const value of entries.values()) expect(value).not.toMatch(/[A-Za-z0-9+/]{32,}={0,2}/);
  });
});
