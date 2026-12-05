import { describe, expect, test } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readLiveConfig } from '../src/live-check/settings';
import { forbiddenWorkflowText, runsSyntheticVerifier } from './fixtures/workflow-guard';

const workflows = fileURLToPath(new URL('../../.github/workflows/', import.meta.url));
const files = readdirSync(workflows).filter((name) => /\.ya?ml$/.test(name));
const verifier = 'bun run --no-env-file verify:fints --mode=synthetic </dev/null';

type Job = {
  'runs-on'?: string;
  permissions?: unknown;
  services?: unknown;
  steps?: { name?: string; run?: string; if?: string; env?: unknown }[];
};

function expectGeneratedEnv(generate: string) {
  expect(generate).toContain('umask 077');
  expect(generate).toContain('openssl rand -base64 32');
  expect(generate).toMatch(/password="\$\(openssl rand -hex \d+\)"/);
  expect(generate).toContain('::add-mask::');
  expect(generate).toContain('echo "DATABASE_PASSWORD=$password"');
  expect(generate).not.toContain('DATABASE_URL');
}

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
    expect(verifyStep?.env).toEqual({
      DATABASE_HOST: '127.0.0.1',
      DATABASE_PORT: '5432',
      DATABASE_NAME: 'postgres',
      DATABASE_USER: 'postgres',
      DATABASE_PASSWORD: 'postgres',
    });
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
    expect(Object.keys(workflow.jobs).sort()).toEqual(['backend', 'docker', 'podman']);
    expect(docker?.services).toBeUndefined();
  });

  test('generates the database password and session key in the job', () => {
    expectGeneratedEnv(runs[position(/> \.env$/m)] ?? '');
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
    expect(typeof readLiveConfig(env, { requireAccounts: true })).toBe('object');
  });

  test('generates a synthetic bookings file in the job, readable only by a non-default user', () => {
    const generate = runs[position(/scripts\/synthetic-bookings-file\.ts/)] ?? '';
    expect(generate).toContain('umask 077');
    expect(generate).toContain(
      'docker compose --profile bundled-db run --rm -T --entrypoint bun app run --no-env-file scripts/synthetic-bookings-file.ts </dev/null > "$RUNNER_TEMP/import/bookings.json"',
    );
    expect(generate).toContain('sudo chown 4321:4321 "$RUNNER_TEMP/import/bookings.json"');
  });

  test('imports the synthetic file through the live-check command as another user from a read-only mount', () => {
    const index = position(/ app import --file=\/import\/bookings\.json/);
    const step = runs[index] ?? '';
    const command = step.split('\n').find((line) => line.includes(' app import ')) ?? '';
    expect(command).toContain(
      'docker compose --profile bundled-db run --rm -T --user 4321:4321 --entrypoint live-check -v "$RUNNER_TEMP/import/bookings.json:/import/bookings.json:ro" app import --file=/import/bookings.json </dev/null',
    );
    expect(step).toContain("grep -Fx 'imported: 2 new, 0 already saved.'");
    expect(step).toContain("grep -Fx 'Start the next read on or before 2026-01-20.'");
    expect(index).toBeGreaterThan(position(/scripts\/synthetic-bookings-file\.ts/));
    expect(index).toBeGreaterThan(position(/^docker compose --profile bundled-db up --detach --wait postgres$/));
    expect(index).toBeLessThan(runs.length - 1);
  });

  test('restarts the bundled database from scratch before the import, so the import starts it cold', () => {
    const restart = runs.indexOf('docker compose --profile bundled-db down --volumes');
    expect(restart).toBeGreaterThan(position(/scripts\/synthetic-bookings-file\.ts/));
    expect(restart).toBeLessThan(position(/ app import --file=\/import\/bookings\.json/));
  });

  test('always removes the bundled database afterwards', () => {
    const cleanup = docker?.steps?.at(-1);
    expect(cleanup?.run).toBe('docker compose --profile bundled-db down --volumes');
    expect(cleanup?.if).toBe('always()');
  });
});

describe('backend.yml Podman job', () => {
  const workflow = Bun.YAML.parse(readFileSync(join(workflows, 'backend.yml'), 'utf8')) as { jobs: Record<string, Job> };
  const podman = workflow.jobs.podman;
  const steps = podman?.steps ?? [];
  const runs = steps.map((step) => step.run ?? '');
  const position = (pattern: RegExp) => runs.findIndex((run) => pattern.test(run));
  const importIndex = position(/ app import --file=\/import\/bookings\.json/);

  test('runs on the GitHub Ubuntu runner without services, step env or own permissions', () => {
    expect(podman?.['runs-on']).toBe('ubuntu-24.04');
    expect(podman?.services).toBeUndefined();
    expect(podman?.permissions).toBeUndefined();
    expect(steps.length).toBeGreaterThan(0);
    expect(steps.every((step) => step.env === undefined)).toBe(true);
  });

  test('starts the rootless Podman socket before using Compose', () => {
    const socket = position(/^systemctl --user enable --now podman\.socket$/m);
    expect(socket).toBeGreaterThan(-1);
    expect(socket).toBeLessThan(position(/^podman compose build app$/m));
  });

  test('generates the database password and session key in the job', () => {
    expectGeneratedEnv(runs[position(/> \.env$/m)] ?? '');
  });

  test('never skips dependencies, waits for healthchecks or overrides the container user', () => {
    const compose = runs.flatMap((run) => run.split('\n')).filter((line) => line.includes('podman compose'));
    expect(compose.length).toBeGreaterThan(0);
    for (const line of compose) expect(line).not.toContain('--user');
    for (const run of runs) {
      expect(run).not.toContain('--no-deps');
      expect(run).not.toContain('--wait');
    }
  });

  test('builds the image and generates the synthetic file with podman compose', () => {
    const build = position(/^podman compose build app$/m);
    const generate = position(/scripts\/synthetic-bookings-file\.ts/);
    expect(position(/> \.env$/m)).toBeLessThan(build);
    expect(build).toBeGreaterThan(-1);
    expect(generate).toBeGreaterThan(build);
    expect(runs[generate]).toContain('umask 077');
    expect(runs[generate]).toContain(
      'podman compose --profile bundled-db run --rm -T --entrypoint bun app run --no-env-file scripts/synthetic-bookings-file.ts </dev/null > "$RUNNER_TEMP/import/bookings.json"',
    );
    expect(runs[generate]).toContain('chmod 644 "$RUNNER_TEMP/import/bookings.json"');
  });

  test('imports the synthetic file cold through the live-check command from a read-only mount', () => {
    const restart = runs.indexOf('podman compose --profile bundled-db down --volumes');
    const step = runs[importIndex] ?? '';
    const command = step.split('\n').find((line) => line.includes(' app import ')) ?? '';
    expect(restart).toBeGreaterThan(position(/scripts\/synthetic-bookings-file\.ts/));
    expect(importIndex).toBeGreaterThan(restart);
    expect(importIndex).toBeLessThan(runs.length - 1);
    expect(command).toContain(
      'podman compose --profile bundled-db run --rm -T --entrypoint live-check -v "$RUNNER_TEMP/import/bookings.json:/import/bookings.json:ro" app import --file=/import/bookings.json </dev/null',
    );
    expect(step).toContain("grep -Fx 'imported: 2 new, 0 already saved.'");
    expect(step).toContain("grep -Fx 'Start the next read on or before 2026-01-20.'");
  });

  test('always removes the bundled database afterwards', () => {
    const cleanup = steps.at(-1);
    expect(cleanup?.run).toBe('podman compose --profile bundled-db down --volumes');
    expect(cleanup?.if).toBe('always()');
  });
});

describe('backend.yml API server steps', () => {
  const workflow = Bun.YAML.parse(readFileSync(join(workflows, 'backend.yml'), 'utf8')) as { jobs: Record<string, Job> };
  const jobs = ['docker', 'podman'];
  const stepsOf = (name: string) => workflow.jobs[name]?.steps ?? [];
  const named = (name: string, step: string) => stepsOf(name).findIndex((item) => item.name === step);
  const runOf = (name: string, step: string) => stepsOf(name)[named(name, step)]?.run ?? '';

  test.each(jobs)('the %s job starts the server after the import and before the cleanup', (name) => {
    const importIndex = stepsOf(name).findIndex((step) => importRun.test(step.run ?? ''));
    const start = named(name, 'Start the API server');
    const wait = named(name, 'Wait for the API server');
    const setup = named(name, 'Set up the first admin and see the imported account');
    expect(runOf(name, 'Start the API server')).toBe(`${name} compose --profile bundled-db up --detach app`);
    expect(start).toBe(importIndex + 1);
    expect(wait).toBe(start + 1);
    expect(setup).toBe(wait + 1);
    expect(setup).toBe(stepsOf(name).length - 2);
  });

  test.each(jobs)('the %s job waits for the health route in a bounded loop', (name) => {
    const run = runOf(name, 'Wait for the API server');
    expect(run).toStartWith('set -euo pipefail\n');
    expect(run).toContain('for attempt in $(seq 1 30); do');
    expect(run).toContain('curl -fsS --max-time 2 http://127.0.0.1:8080/api/health');
    expect(run).toContain('sleep 1');
    expect(run).toContain(`${name} compose --profile bundled-db logs app`);
    expect(run).toEndWith('exit 1\n');
  });

  test.each(jobs)('the %s job sets up an admin with a generated, masked password and reads the accounts', (name) => {
    const run = runOf(name, 'Set up the first admin and see the imported account');
    const lines = run.split('\n');
    expect(lines[0]).toBe('set -euo pipefail');
    expect(lines).toContain('password="$(openssl rand -hex 24)"');
    expect(lines.indexOf('echo "::add-mask::$password"')).toBe(lines.indexOf('password="$(openssl rand -hex 24)"') + 1);
    expect(run).toContain(`test "$(curl -fsS http://127.0.0.1:8080/api/setup | jq -r '.needed')" = true`);
    expect(run).toContain(`PASSWORD="$password" jq -n '{username: "ci-admin", password: env.PASSWORD}'`);
    expect(run).toContain(
      `-H 'Content-Type: application/json' -H 'Origin: http://127.0.0.1:8080' --data-binary @- http://127.0.0.1:8080/api/setup`,
    );
    expect(run).toContain('echo "::add-mask::$session"');
    expect(run).toContain('curl -fsS -H "Cookie: ft_session=$session" http://127.0.0.1:8080/api/accounts');
    expect(run).toContain(`jq -e '[.items[] | select(.kind == "account")] | length == 1'`);
    expect(run).not.toMatch(/echo "\$password"|printf '%s\\n' "\$password"/);
    expect(run).not.toContain('-b ');
    expect(run).not.toContain('--cookie');
  });

  test.each(jobs)('the %s job removes the header file on exit and prints the server log on failure', (name) => {
    const lines = runOf(name, 'Set up the first admin and see the imported account').split('\n');
    const create = lines.indexOf('headers="$(mktemp "$RUNNER_TEMP/setup-headers.XXXXXX")"');
    expect(lines[1]).toBe(`trap '${name} compose --profile bundled-db logs app' ERR`);
    expect(create).toBeGreaterThan(1);
    expect(lines[create + 1]).toBe(`trap 'rm -f "$headers"' EXIT`);
    expect(lines.findIndex((line) => line.includes('"$headers"'))).toBe(create + 1);
  });

  test.each(jobs)('the %s job never traces commands or passes the password as an argument', (name) => {
    for (const step of ['Wait for the API server', 'Set up the first admin and see the imported account']) {
      const run = runOf(name, step);
      expect(run).not.toMatch(/\bset -[a-z]*x|set -o xtrace/);
      expect(run).not.toMatch(/\bcurl\b[^\n]* -[a-zA-Z]*v\b/);
      expect(run).not.toMatch(/--trace|--verbose/);
      expect(run).not.toMatch(/--arg(?:json)?\b/);
    }
  });
});

type Step = NonNullable<Job['steps']>[number];
const coldStart = 'Restart the bundled database from scratch';
const importRun = / app import --file=\/import\/bookings\.json/;

function importFollowsColdRestart(steps: Step[], runtime: string): boolean {
  const restart = steps.findIndex((step) => step.name === coldStart);
  return (
    restart > -1 &&
    steps[restart]?.run === `${runtime} compose --profile bundled-db down --volumes` &&
    importRun.test(steps[restart + 1]?.run ?? '')
  );
}

describe('backend.yml cold start before the import', () => {
  const workflow = Bun.YAML.parse(readFileSync(join(workflows, 'backend.yml'), 'utf8')) as { jobs: Record<string, Job> };
  const jobs = ['docker', 'podman'];

  test.each(jobs)('the %s job runs the import directly after the restart', (name) => {
    expect(importFollowsColdRestart(workflow.jobs[name]?.steps ?? [], name)).toBe(true);
  });

  test.each(jobs)('the guard flags a step inserted between the restart and the import in a copy of the %s job', (name) => {
    for (const run of [
      `${name} compose --profile bundled-db run --rm -T --entrypoint bun app run --no-env-file scripts/synthetic-bookings-file.ts </dev/null`,
      `${name} compose --profile bundled-db up --detach postgres`,
      `${name} compose --profile bundled-db start --wait postgres`,
    ]) {
      const steps = structuredClone(workflow.jobs[name]?.steps ?? []);
      steps.splice(steps.findIndex((step) => step.name === coldStart) + 1, 0, { name: 'Start the bundled database', run });
      expect(importFollowsColdRestart(steps, name)).toBe(false);
    }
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

  test.each([
    [
      'the Docker import',
      'run: docker compose --profile bundled-db run --rm -T --user 4321:4321 --entrypoint live-check -v "$RUNNER_TEMP/import/bookings.json:/import/bookings.json:ro" app import --file=/import/bookings.json </dev/null',
    ],
    [
      'the Podman import',
      'run: podman compose --profile bundled-db run --rm -T --entrypoint live-check -v "$RUNNER_TEMP/import/bookings.json:/import/bookings.json:ro" app import --file=/import/bookings.json </dev/null',
    ],
    ['an import without options', 'run: docker compose run --rm -T --entrypoint live-check app import --file=/import/bookings.json'],
    [
      'every allowed option',
      'run: docker compose run --entrypoint live-check -T --rm --user 4321:4321 -v \'/a:/b:ro\' -v "/c:/d:ro" app import --file=/b',
    ],
  ])('accepts %s through the live-check entrypoint', (_name, text) => {
    expect(forbiddenWorkflowText(text)).toEqual([]);
  });

  test.each([
    ['read', 'run: docker compose run --rm -T --entrypoint live-check app read --from=2026-01-01 --to=2026-01-02'],
    ['accounts', 'run: docker compose run --rm -T --entrypoint live-check app accounts'],
    ['depot', 'run: docker compose run --rm -T --entrypoint live-check app depot'],
    ['reset-auth', 'run: docker compose run --rm -T --entrypoint live-check app reset-auth'],
    ['recover', 'run: docker compose run --rm -T --entrypoint live-check app recover'],
    ['exec', 'run: docker compose exec -T app live-check import --file=/import/bookings.json'],
    ['the script path', 'run: docker compose run --rm -T --entrypoint bun app run --no-env-file scripts/live-check.ts import --file=/x'],
    ['the wrapper path', 'run: sh backend/scripts/live-check.sh import --file=/x'],
    ['an equals entrypoint', 'run: docker compose run --rm -T --entrypoint=live-check app import --file=/x'],
    ['a longer command name', 'run: docker compose run --rm -T --entrypoint live-check app import-all --file=/x'],
    ['a longer entrypoint', 'run: docker compose run --rm -T --entrypoint live-checks app import --file=/x'],
    ['another service', 'run: docker compose run --rm -T --entrypoint live-check other import --file=/x'],
    [
      'a second command after the import',
      'run: docker compose run --rm -T --entrypoint live-check app import --file=/x && live-check read',
    ],
    ['live-check hidden in an option', 'run: docker compose run --rm -T --entrypoint live-check --label=live-check app import --file=/x'],
    [
      'live-check hidden in an option value',
      'run: docker compose run --rm -T --entrypoint live-check -v "/x/live-check.ts:/y" app import --file=/x',
    ],
    ['an option outside the list', 'run: docker compose run --rm -T --entrypoint live-check -w app import read'],
    ['an option with a value outside the list', 'run: docker compose run --rm -T --entrypoint live-check -w /tmp app import --file=/x'],
    ['a user name', 'run: docker compose run --rm -T --entrypoint live-check --user root app import --file=/x'],
    ['an unquoted mount', 'run: docker compose run --rm -T --entrypoint live-check -v /a:/b app import --file=/b'],
    ['a command after import', 'run: docker compose run --rm -T --entrypoint live-check app import read'],
    ['live-check in the file', 'run: docker compose run --rm -T --entrypoint live-check app import --file=/x/live-check.ts'],
    ['the allowed form in an env value', 'env:\n  X: docker compose run --rm -T --entrypoint live-check app import --file=/x'],
    ['the allowed form in a step name', '- name: docker compose run --rm -T --entrypoint live-check app import --file=/x'],
    ['the allowed form in a with value', 'with:\n  args: docker compose run --rm -T --entrypoint live-check app import --file=/x'],
    ['the allowed form as a key', 'docker compose run --rm -T --entrypoint live-check app import --file=/x: run'],
  ])('flags the live check with %s', (_name, text) => {
    expect(forbiddenWorkflowText(text)).toContain('live-check');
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
