import { describe, expect, test } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readLiveConfig } from '../src/live-check/settings';
import { forbiddenWorkflowText, runsSyntheticVerifier } from './fixtures/workflow-guard';

const workflows = fileURLToPath(new URL('../../.github/workflows/', import.meta.url));
const files = readdirSync(workflows).filter((name) => /\.ya?ml$/.test(name));
const verifier = 'bun run --no-env-file verify:fints --mode=synthetic </dev/null';

test('workflows exist', () => {
  expect(files).toContain('backend.yml');
});

test.each(files)('%s uses no secrets and never runs the live check', (name) => {
  expect(forbiddenWorkflowText(readFileSync(join(workflows, name), 'utf8'))).toEqual([]);
});

test('backend.yml still runs the synthetic verifier in the backend job', () => {
  expect(runsSyntheticVerifier(readFileSync(join(workflows, 'backend.yml'), 'utf8'))).toBe(true);
});

describe('backend.yml PostgreSQL service', () => {
  const workflow = Bun.YAML.parse(readFileSync(join(workflows, 'backend.yml'), 'utf8')) as {
    jobs: {
      backend: { services?: Record<string, { image?: string; ports?: string[]; options?: string }>; steps: Record<string, unknown>[] };
    };
  };
  const backend = workflow.jobs.backend;
  const testStep = backend.steps.find((step) => step.run === 'bun test --no-env-file') as { env?: Record<string, string> } | undefined;

  test('runs a postgres:18-alpine service pinned by digest', () => {
    expect(backend.services?.postgres?.image).toMatch(/^postgres:18-alpine@sha256:[0-9a-f]{64}$/);
  });

  test('publishes the service port and waits for it to be ready', () => {
    expect(backend.services?.postgres?.ports).toEqual(['5432:5432']);
    expect(backend.services?.postgres?.options).toContain('pg_isready');
  });

  test('gives the verifier the service as its database server', () => {
    const verifyStep = backend.steps.find((step) => step.run === verifier) as { env?: Record<string, string> } | undefined;
    const url = new URL(verifyStep?.env?.DATABASE_URL ?? 'invalid:');
    expect(url.protocol).toBe('postgres:');
    expect(`${url.hostname}:${url.port}`).toBe('127.0.0.1:5432');
  });

  test('gives the test step the service as its test database', () => {
    const url = new URL(testStep?.env?.FINANCE_TRACKER_TEST_DATABASE_URL ?? 'invalid:');
    expect(url.protocol).toBe('postgres:');
    expect(`${url.hostname}:${url.port}`).toBe('127.0.0.1:5432');
  });
});

describe('backend.yml Docker job', () => {
  const workflow = Bun.YAML.parse(readFileSync(join(workflows, 'backend.yml'), 'utf8')) as {
    jobs: Record<string, { services?: unknown; steps?: { run?: string; if?: string; env?: unknown }[] }>;
  };
  const docker = workflow.jobs.docker;
  const runs = (docker?.steps ?? []).map((step) => step.run ?? '');
  const position = (pattern: RegExp) => runs.findIndex((run) => pattern.test(run));
  const imageVerifier =
    'docker compose --profile bundled-db run --rm -T --entrypoint bun app run --no-env-file scripts/verify-fints.ts --mode=synthetic </dev/null';

  test('exists beside the backend job without a service of its own', () => {
    expect(Object.keys(workflow.jobs).sort()).toEqual(['backend', 'docker']);
    expect(docker?.services).toBeUndefined();
  });

  test('generates the database password and session key in the job', () => {
    const generate = runs[position(/> \.env$/m)] ?? '';
    expect(generate).toContain('umask 077');
    expect(generate).toContain('openssl rand -base64 32');
    expect(generate).toMatch(/password="\$\(openssl rand -hex \d+\)"/);
    expect(generate).toContain('::add-mask::');
    expect(generate).toContain('DATABASE_URL=postgres://finance:$password@postgres:5432/finance');
    expect(docker?.steps?.every((step) => step.env === undefined)).toBe(true);
  });

  test('builds the image, starts the bundled database and runs the synthetic verifier in the image', () => {
    const build = position(/^docker compose build app$/);
    const start = position(/^docker compose --profile bundled-db up --detach --wait postgres$/);
    const verify = runs.indexOf(imageVerifier);
    expect(position(/> \.env$/m)).toBeLessThan(build);
    expect(build).toBeGreaterThan(-1);
    expect(start).toBeGreaterThan(build);
    expect(verify).toBeGreaterThan(start);
  });

  test('configures a synthetic account that the live check accepts', () => {
    const generate = runs[position(/> \.env$/m)] ?? '';
    const env = Object.fromEntries(
      [...generate.matchAll(/echo "(FINANCE_TRACKER_(?:ACCOUNT_KEY|IBAN|PRODUCT_ID))=([^"$]+)"/g)].map((match) => [match[1], match[2]]),
    );
    expect(Object.keys(env).sort()).toEqual(['FINANCE_TRACKER_ACCOUNT_KEY', 'FINANCE_TRACKER_IBAN', 'FINANCE_TRACKER_PRODUCT_ID']);
    expect(typeof readLiveConfig(env)).toBe('object');
  });

  test('generates a synthetic bookings file in the job, readable only by a non-default user', () => {
    const generate = runs[position(/scripts\/synthetic-bookings-file\.ts/)] ?? '';
    expect(generate).toContain('umask 077');
    expect(generate).toContain(
      'docker compose --profile bundled-db run --rm -T --entrypoint bun app run --no-env-file scripts/synthetic-bookings-file.ts </dev/null > "$RUNNER_TEMP/import/bookings.json"',
    );
    expect(generate).toContain('sudo chown 4321:4321 "$RUNNER_TEMP/import/bookings.json"');
  });

  test('imports the synthetic file through the real entrypoint as another user from a read-only mount', () => {
    const index = position(/ app import --file=\/import\/bookings\.json/);
    const step = runs[index] ?? '';
    const command = step.split('\n').find((line) => line.includes(' app import ')) ?? '';
    expect(command).toContain('docker compose --profile bundled-db run --rm -T --user 4321:4321 ');
    expect(command).toContain(' -v "$RUNNER_TEMP/import/bookings.json:/import/bookings.json:ro" ');
    expect(command).not.toContain('--entrypoint');
    expect(step).toContain("grep -Fx 'imported: 2 new, 0 already saved.'");
    expect(step).toContain("grep -Fx 'Start the next read on or before 2026-01-20.'");
    expect(index).toBeGreaterThan(position(/scripts\/synthetic-bookings-file\.ts/));
    expect(index).toBeGreaterThan(position(/^docker compose --profile bundled-db up --detach --wait postgres$/));
    expect(index).toBeLessThan(runs.length - 1);
  });

  test('always removes the bundled database afterwards', () => {
    const cleanup = docker?.steps?.at(-1);
    expect(cleanup?.run).toBe('docker compose --profile bundled-db down --volumes');
    expect(cleanup?.if).toBe('always()');
  });
});

const expression = (inner: string) => ['$', '{{ ', inner, ' }}'].join('');
const job = (step: string) => `jobs:\n  backend:\n    steps:\n      ${step}`;

describe('workflow guard matchers', () => {
  test.each([
    ['dotted secret', `env:\n  TOKEN: ${expression('secrets.TOKEN')}`, 'secret reference'],
    ['indexed secret', `env:\n  TOKEN: ${expression("secrets['TOKEN']")}`, 'secret reference'],
    ['spaced secret', `env:\n  TOKEN: ${expression('secrets . TOKEN')}`, 'secret reference'],
    ['whole secrets context', `env:\n  TOKEN: ${expression('toJSON(secrets)')}`, 'secret reference'],
    ['secret in a condition', `if: ${expression("secrets.TOKEN != ''")}`, 'secret reference'],
    ['secret in a key', `env:\n  ${expression('secrets.NAME')}: x`, 'secret reference'],
    ['inherited secrets', 'jobs:\n  call:\n    uses: ./.github/workflows/x.yml\n    secrets: inherit', 'secrets key'],
    ['spaced inherited secrets', 'secrets :  inherit', 'secrets key'],
    ['quoted inherited secrets', 'secrets: "inherit"', 'secrets key'],
    ['quoted secrets key', "'secrets': 'inherit'", 'secrets key'],
    ['a secrets mapping', 'secrets: { X: y }', 'secrets key'],
    ['a multiline secrets mapping', 'jobs:\n  call:\n    secrets:\n      X: y', 'secrets key'],
    ['live check', '- run: bun run live-check read', 'live-check'],
    ['live check in a quoted value', 'run: "bun run live-check"', 'live-check'],
  ])('flags %s', (_name, text, expected) => {
    expect(forbiddenWorkflowText(text)).toContain(expected);
  });

  test('accepts the backend steps', () => {
    expect(forbiddenWorkflowText('permissions:\n  contents: read\nsteps:\n  - run: bun test --no-env-file')).toEqual([]);
  });

  test('ignores a commented secret reference', () => {
    expect(forbiddenWorkflowText(`# ${expression('secrets.TOKEN')}\nsteps:\n  - run: bun test`)).toEqual([]);
  });

  test.each([
    ['a run step', job(`- name: Verify\n        run: ${verifier}`), true],
    ['a list item run', job(`- run: ${verifier}`), true],
    ['a quoted run', job(`- run: "${verifier}"`), true],
    ['a commented line', job(`# run: ${verifier}`), false],
    ['a step name', job(`- name: ${verifier}`), false],
    ['an echo', job(`- run: echo ${verifier}`), false],
    ['a longer mode', job('- run: bun run --no-env-file verify:fints --mode=synthetic-extra </dev/null'), false],
    ['a missing redirect', job('- run: bun run --no-env-file verify:fints --mode=synthetic'), false],
    ['a trailing command', job(`- run: ${verifier} && echo done`), false],
    ['another job', `jobs:\n  other:\n    steps:\n      - run: ${verifier}`, false],
    ['no steps', 'jobs:\n  backend:\n    name: x', false],
    ['no jobs', `- run: ${verifier}`, false],
  ])('verifier matcher on %s', (_name, text, expected) => {
    expect(runsSyntheticVerifier(text)).toBe(expected);
  });
});
