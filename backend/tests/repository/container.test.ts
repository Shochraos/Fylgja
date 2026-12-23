import { describe, expect, test } from 'bun:test';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { deriveSessionKey } from '../../src/crypto/session-key';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const read = (name: string) => readFileSync(`${root}${name}`, 'utf8');
const pinnedPostgres = 'postgres:18-alpine@sha256:0115267ab5a509022df9319c77be365cef335adb71556c75f60f5360ee247e71';
const pinnedBun = 'oven/bun:1.4.4-slim@sha256:1846adf22496bd711036aae8be147e57bdebbaea2e5264e3e0b5af1db187d9a4';
const pinnedUv = 'ghcr.io/astral-sh/uv:0.13.7@sha256:96f40d3904aad8d0bd010539001d36c8e2188b981e1334471a90c4a1d93bb490';
const installPackages = (names: string) =>
  `apt-get update && apt-get install --yes --no-install-recommends ${names} && rm -rf /var/lib/apt/lists/*`;
const installPython = installPackages('python3');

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
  const stageStarts = instructions.flatMap((item, index) => (item.keyword === 'FROM' ? [index] : []));
  const [frontendStage = [], mlStage = [], imageStage = []] = stageStarts.map((start, stage) =>
    instructions.slice(start, stageStarts[stage + 1]),
  );
  const argsIn = (stage: typeof instructions, keyword: string) => stage.filter((item) => item.keyword === keyword).map((item) => item.args);

  test('builds the frontend, the Python environment and the image on the pinned Bun image', () => {
    expect(of('FROM')).toEqual([`${pinnedBun} AS frontend-build`, `${pinnedBun} AS ml-build`, pinnedBun]);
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

  test('builds the frontend from its lockfile in its own stage', () => {
    expect(argsIn(frontendStage, 'RUN')).toEqual([
      'bun install --no-env-file --frozen-lockfile --ignore-scripts',
      'bun run --no-env-file build',
    ]);
    expect(argsIn(frontendStage, 'COPY')).toEqual(['frontend/package.json frontend/bun.lock ./', 'frontend ./']);
  });

  test('builds the locked Python environment with its model in its own stage with the pinned uv and makes it readable there', () => {
    expect(argsIn(mlStage, 'COPY')).toEqual([
      `--from=${pinnedUv} /uv /usr/local/bin/uv`,
      'ml/pyproject.toml ml/uv.lock ./',
      'ml/src ./src',
      'ml/fetch-model.sh ./',
    ]);
    expect(argsIn(mlStage, 'RUN')).toEqual([
      installPackages('ca-certificates curl python3'),
      'UV_PROJECT_ENVIRONMENT=/app/ml UV_PYTHON=/usr/bin/python3 UV_PYTHON_DOWNLOADS=never uv sync --locked --no-dev --no-editable --compile-bytecode',
      "find /app/ml -type d '(' -name tests -o -path '*/torch/include' -o -path '*/torch/test' ')' -prune -exec rm -rf {} +",
      './fetch-model.sh /app/ml/share/chronos-3-mini',
      'chmod -R a+rX /app/ml',
    ]);
    expect(mlStage.at(-1)).toEqual({ keyword: 'RUN', args: 'chmod -R a+rX /app/ml' });
  });

  test('ships only the built frontend and the built Python environment, each named by its variable', () => {
    expect(argsIn(imageStage, 'COPY')).toEqual([
      'backend/package.json backend/bun.lock ./',
      'backend/patches ./patches',
      'backend/src ./src',
      'backend/scripts ./scripts',
      'backend/drizzle ./drizzle',
      '--from=frontend-build /build/frontend/dist ./frontend',
      '--from=ml-build /app/ml ./ml',
    ]);
    expect(argsIn(imageStage, 'WORKDIR')).toEqual(['/app']);
    expect(of('ENV')).toEqual(['FRONTEND_DIR=/app/frontend', 'ML_PYTHON=/app/ml/bin/python']);
  });

  test("installs the distribution's Python before it copies the app", () => {
    const python = imageStage.findIndex((item) => item.keyword === 'RUN' && item.args === installPython);
    expect(imageStage.filter((item) => item.args.includes('apt-get'))).toHaveLength(1);
    expect(python).toBeGreaterThan(-1);
    expect(python).toBeLessThan(imageStage.findIndex((item) => item.keyword === 'COPY'));
  });

  test('runs the API server as the bun user on port 8080', () => {
    const user = instructions.map((item) => item.keyword).lastIndexOf('USER');
    const entry = instructions.findIndex((item) => item.keyword === 'ENTRYPOINT');
    expect(of('USER')).toEqual(['bun']);
    expect(user).toBeLessThan(entry);
    expect(JSON.parse(instructions[entry]?.args ?? 'null')).toEqual(['bun', 'run', '--no-env-file', 'scripts/serve.ts']);
    expect(of('EXPOSE')).toEqual(['8080']);
  });

  test('creates /config for the bun user only, before switching user', () => {
    const config = instructions.findIndex((item) => item.keyword === 'RUN' && item.args === 'install -d -o bun -g bun -m 0700 /config');
    const user = instructions.findIndex((item) => item.keyword === 'USER');
    expect(config).toBeGreaterThan(-1);
    expect(config).toBe(user - 1);
  });

  test('makes the copied app files readable for any user while root keeps them, without storing the Python environment again', () => {
    const chmod = imageStage.findIndex((item) => item.keyword === 'RUN' && item.args === 'chmod -R a+rX /app');
    const copies = imageStage.flatMap((item, index) => (item.keyword === 'COPY' ? [index] : []));
    const afterChmod = copies.filter((index) => index > chmod).map((index) => imageStage[index]?.args);
    expect(chmod).toBeGreaterThan(-1);
    expect(chmod).toBeLessThan(imageStage.findIndex((item) => item.keyword === 'USER'));
    expect(imageStage.filter((item) => item.args.includes('chmod'))).toHaveLength(1);
    expect(afterChmod).toEqual(['--from=ml-build /app/ml ./ml']);
    expect(of('COPY').some((args) => /--ch(?:own|mod)/.test(args))).toBe(false);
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
    '!ml/fetch-model.sh',
    '!ml/pyproject.toml',
    '!ml/src/',
    '!ml/uv.lock',
  ]);
  for (const entry of ['frontend/dist', 'frontend/tests', 'frontend/test-results', 'frontend/playwright-report', 'frontend/.tanstack']) {
    expect(lines.indexOf(entry)).toBeGreaterThan(lines.indexOf('!frontend/'));
  }
  for (const entry of [
    '.git',
    '.hermes',
    '.superpowers',
    '.env',
    'node_modules',
    'result',
    '**/.env',
    '**/.env.*',
    '**/node_modules',
    '**/__pycache__',
  ]) {
    expect(lines).toContain(entry);
  }
  for (const entry of ['**/.env', '**/__pycache__']) {
    expect(lines.lastIndexOf(entry)).toBeGreaterThan(lines.map((line) => line.startsWith('!')).lastIndexOf(true));
  }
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
      ['SESSION_KEY', 'CHANGE_ME'],
      ['PUBLIC_URL', 'https://finance.example.internal'],
    ]);
    expect(await deriveSessionKey(entries.get('SESSION_KEY'))).toBe('sessionKeyInvalid');
    for (const value of entries.values()) expect(value).not.toMatch(/[A-Za-z0-9+/]{32,}={0,2}/);
  });
});
