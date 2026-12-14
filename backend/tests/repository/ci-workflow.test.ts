import { describe, expect, test } from 'bun:test';
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deriveSessionKey } from '../../src/crypto/session-key';
import { forbiddenWorkflowText, runsSyntheticVerifier } from '../fixtures/workflow-guard';

type Job = {
  'runs-on'?: string;
  permissions?: unknown;
  services?: { postgres?: { image?: string } };
  steps?: { name?: string; run?: string; if?: string; env?: Record<string, string> }[];
};

const workflows = fileURLToPath(new URL('../../../.github/workflows/', import.meta.url));
const files = readdirSync(workflows).filter((name) => /\.ya?ml$/.test(name));
const verifier = 'bun run --no-env-file verify:fints --mode=synthetic </dev/null';
const workflowText = readFileSync(join(workflows, 'backend.yml'), 'utf8');
const workflow = Bun.YAML.parse(workflowText) as { permissions?: unknown; jobs: Record<string, Job> };
const pinnedPostgres = /^postgres:18-alpine@sha256:[0-9a-f]{64}$/;
const randomHex = (bytes: number) => `$(od -An -tx1 -N${bytes} /dev/urandom | tr -d ' \\n')`;
const composeImage = (
  Bun.YAML.parse(readFileSync(join(workflows, '../../docker-compose.yml'), 'utf8')) as {
    services: { postgres: { image: string } };
  }
).services.postgres.image;
const containerJobs = ['docker', 'podman'];
const stepsOf = (name: string) => workflow.jobs[name]?.steps ?? [];
const runOf = (name: string, step: string) => stepsOf(name).find((item) => item.name === step)?.run ?? '';
const linesOf = (name: string, step: string) => runOf(name, step).split('\n');
const removalLine = /^(?:\S+ compose down\b|\S+ rm\b|\S+ network rm\b|rm -f\b)/;
const removesOnly = (run: string) => {
  const lines = run.split('\n').filter((line) => line !== '');
  return lines.length > 0 && lines.every((line) => removalLine.test(line));
};

function runGeneration(generate: string): { masks: string[]; env: Map<string, string>; mode: number } {
  const directory = mkdtempSync(join(tmpdir(), 'ft-ci-env-'));
  try {
    const result = Bun.spawnSync(['bash', '-eo', 'pipefail', '-c', generate], { cwd: directory, stdout: 'pipe', stderr: 'pipe' });
    expect(result.exitCode).toBe(0);
    const masks = result.stdout
      .toString()
      .split('\n')
      .filter((line) => line.startsWith('::add-mask::'))
      .map((line) => line.slice('::add-mask::'.length));
    const env = new Map<string, string>();
    for (const line of readFileSync(join(directory, '.env'), 'utf8')
      .split('\n')
      .filter((item) => item !== '')) {
      const separator = line.indexOf('=');
      env.set(line.slice(0, separator), line.slice(separator + 1));
    }
    return { masks, env, mode: statSync(join(directory, '.env')).mode & 0o777 };
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

test('no workflow uses secrets or runs the live check other than through the offline import', () => {
  expect(files).toContain('backend.yml');
  for (const name of files) expect([name, ...forbiddenWorkflowText(readFileSync(join(workflows, name), 'utf8'))]).toEqual([name]);
});

test('every workflow reads the repository only, only the publish job may also write packages, and container steps pass no environment', () => {
  expect(files).toContain('frontend.yml');
  expect(files).toContain('publish.yml');
  for (const name of files) {
    const each = Bun.YAML.parse(readFileSync(join(workflows, name), 'utf8')) as { permissions?: unknown; jobs: Record<string, Job> };
    expect([name, each.permissions]).toEqual([name, { contents: 'read' }]);
    for (const [jobName, job] of Object.entries(each.jobs)) {
      const allowed = name === 'publish.yml' && jobName === 'publish' ? { contents: 'read', packages: 'write' } : undefined;
      expect([name, jobName, job.permissions]).toEqual([name, jobName, allowed]);
    }
  }
  for (const name of containerJobs) {
    expect(stepsOf(name).length).toBeGreaterThan(0);
    expect(stepsOf(name).every((step) => step.env === undefined)).toBe(true);
  }
  expect(workflow.jobs.podman?.['runs-on']).toBe('ubuntu-24.04');
  expect(workflow.jobs.podman?.services).toBeUndefined();
});

test('main and version tags publish only after both check workflows pass, and pull requests run the checks directly', () => {
  const read = (name: string) =>
    Bun.YAML.parse(readFileSync(join(workflows, name), 'utf8')) as { on: unknown; jobs: Record<string, unknown> };
  const publish = read('publish.yml');
  expect(publish.on).toEqual({ push: { branches: ['main'], tags: ['v*'] } });
  expect(publish.jobs.backend).toEqual({ name: 'Backend checks', uses: './.github/workflows/backend.yml' });
  expect(publish.jobs.frontend).toEqual({ name: 'Frontend checks', uses: './.github/workflows/frontend.yml' });
  const job = publish.jobs.publish as { needs?: unknown; if?: unknown };
  expect(job.needs).toEqual(['backend', 'frontend']);
  expect(job.if).toBeUndefined();
  for (const name of ['backend.yml', 'frontend.yml']) {
    expect([name, read(name).on]).toEqual([name, { pull_request: { branches: ['main'] }, workflow_call: null }]);
  }
});

test('the backend job runs the tests and the synthetic verifier against the PostgreSQL service pinned by digest', () => {
  const backend = workflow.jobs.backend;
  expect(backend?.services?.postgres?.image).toMatch(pinnedPostgres);
  expect(runsSyntheticVerifier(workflowText)).toBe(true);
  expect(backend?.steps?.find((step) => step.run === verifier)?.env).toEqual({
    DATABASE_HOST: '127.0.0.1',
    DATABASE_PORT: '5432',
    DATABASE_NAME: 'postgres',
    DATABASE_USER: 'postgres',
    DATABASE_PASSWORD: 'postgres',
  });
  const testStep = backend?.steps?.find((step) => step.run === 'bun test --no-env-file --timeout 20000');
  const url = new URL(testStep?.env?.FINANCE_TRACKER_TEST_DATABASE_URL ?? 'invalid:');
  expect(url.protocol).toBe('postgres:');
  expect(`${url.hostname}:${url.port}`).toBe('127.0.0.1:5432');
});

describe.each(containerJobs)('the %s job', (name) => {
  const generate = stepsOf(name).find((step) => /> \.env$/m.test(step.run ?? ''))?.run ?? '';

  test('writes a private .env with a fresh random, masked database password and session passphrase', async () => {
    const { masks, env, mode } = runGeneration(generate);
    const again = runGeneration(generate);
    const password = env.get('DATABASE_PASSWORD') ?? '';
    const passphrase = env.get('FINANCE_TRACKER_SESSION_KEY') ?? '';
    expect(mode).toBe(0o600);
    expect(password).toMatch(/^[0-9a-f]{48}@:\/#%\?&$/);
    expect(passphrase).toMatch(/^[0-9a-f]{40}$/);
    expect(again.env.get('DATABASE_PASSWORD')).not.toBe(password);
    expect(again.env.get('FINANCE_TRACKER_SESSION_KEY')).not.toBe(passphrase);
    expect(masks).toEqual([password, passphrase]);
    expect(typeof (await deriveSessionKey(passphrase))).toBe('object');
    expect([...env.keys()]).toEqual([
      'DATABASE_PASSWORD',
      'FINANCE_TRACKER_SESSION_KEY',
      'FINANCE_TRACKER_ACCOUNT_KEY',
      'FINANCE_TRACKER_IBAN',
    ]);
    expect(password).not.toMatch(/[\s$'"\\`]/);
    expect(password).not.toContain(' #');
  });

  test('keeps the admin password and the session cookie out of the log and off the command line', () => {
    for (const step of ['Set up the first admin and see the imported account', 'Set up the first admin on the own PostgreSQL server']) {
      const lines = runOf(name, step).split('\n');
      const password = lines.indexOf(`password="${randomHex(24)}"`);
      expect(lines.slice(0, 2)).toEqual(['set -euo pipefail', `trap '${name} compose logs app' ERR`]);
      expect(password).toBeGreaterThan(1);
      expect(lines[password + 1]).toBe('echo "::add-mask::$password"');
      expect(lines.join('\n')).toContain(`PASSWORD="$password" jq -n '{username: "ci-admin", password: env.PASSWORD}'`);
    }
    expect(linesOf(name, 'Set up the first admin on the own PostgreSQL server')[2]).toBe('umask 077');
    const run = runOf(name, 'Set up the first admin and see the imported account');
    const lines = run.split('\n');
    const headers = lines.indexOf('headers="$(mktemp "$RUNNER_TEMP/setup-headers.XXXXXX")"');
    expect(run).toContain('echo "::add-mask::$session"');
    expect(run).toContain('curl -fsS -H "Cookie: ft_session=$session" http://127.0.0.1:8080/api/accounts');
    expect(run).not.toMatch(/echo "\$password"|printf '%s\\n' "\$password"/);
    expect(run).not.toContain('-b ');
    expect(run).not.toContain('--cookie');
    expect(headers).toBeGreaterThan(1);
    expect(lines[headers + 1]).toBe(`trap 'rm -f "$headers"' EXIT`);
    expect(lines.findIndex((line) => line.includes('"$headers"'))).toBe(headers + 1);
    for (const step of [
      'Wait for the API server',
      'Set up the first admin and see the imported account',
      'Start an own PostgreSQL server',
      'Wait for the API server on the own PostgreSQL server',
      'Set up the first admin on the own PostgreSQL server',
    ]) {
      const text = runOf(name, step);
      expect(text).not.toBe('');
      expect(text).not.toMatch(/\bset -[a-z]*x|set -o xtrace/);
      expect(text).not.toMatch(/\bcurl\b[^\n]* -[a-zA-Z]*v\b/);
      expect(text).not.toMatch(/--trace|--verbose/);
      expect(text).not.toMatch(/--arg(?:json)?\b/);
    }
  });

  test('checks the web page and the API answer as soon as the server is up, without printing the page', () => {
    const names = stepsOf(name).map((step) => step.name);
    const run = runOf(name, 'See the web page beside the API');
    expect(names.indexOf('See the web page beside the API')).toBe(names.indexOf('Wait for the API server') + 1);
    expect(run.split('\n').slice(0, 2)).toEqual(['set -euo pipefail', `trap '${name} compose logs app' ERR`]);
    expect(run).toContain(`-o "$page" -w '%{http_code}' http://127.0.0.1:8080/)" = 200`);
    expect(run).toContain("'nonce-");
    expect(run).toContain('http://127.0.0.1:8080/api/health');
    expect(run).not.toMatch(/\bcat\b|--verbose|--trace|\bset -[a-z]*x|\bcurl\b[^\n]* -[a-zA-Z]*v\b/);
  });

  test('imports the synthetic bookings file only through the offline live-check import from a read-only mount', () => {
    const steps = stepsOf(name).filter((step) => / app import --file=/.test(step.run ?? ''));
    expect(steps).toHaveLength(1);
    const run = steps[0]?.run ?? '';
    const command = run.split('\n').find((line) => line.includes(' app import ')) ?? '';
    expect(command).toStartWith(`out="$(${name} compose run --rm -T `);
    expect(command).toContain('--entrypoint live-check');
    expect(command).toContain(' -v "$RUNNER_TEMP/import/bookings.json:/import/bookings.json:ro" ');
    expect(command).toEndWith(' app import --file=/import/bookings.json </dev/null)"');
    expect(forbiddenWorkflowText(`run: ${command}`)).toEqual([]);
    expect(run).toContain("grep -Fx 'imported: 2 new, 0 already saved.'");
    expect(run).toContain("grep -Fx 'Start the next read on or before 2026-01-20.'");
  });

  test('ends with cleanup steps that always run and keep going after a failed command', () => {
    const steps = stepsOf(name);
    const lastWork = steps.map((step) => removesOnly(step.run ?? '')).lastIndexOf(false);
    const cleanup = steps.slice(lastWork + 1);
    const commands = cleanup.flatMap((step) => (step.run ?? '').split('\n').filter((line) => line !== ''));
    expect(cleanup.length).toBeGreaterThanOrEqual(2);
    for (const step of cleanup) expect(step.if).toBe('always()');
    expect(commands).toContain(`${name} compose down --volumes`);
    expect(commands.some((line) => line.startsWith(`${name} rm --force --volumes own-postgres`))).toBe(true);
    expect(commands.some((line) => line.startsWith(`${name} network rm ft-own-db`))).toBe(true);
    expect(commands).toContain('rm -f compose.override.yaml');
    expect(cleanup.at(-1)?.run).toBe(`${name} compose down --volumes`);
    for (const step of cleanup) {
      const lines = (step.run ?? '').split('\n').filter((line) => line !== '');
      if (lines.length > 1) for (const line of lines.filter((item) => !item.startsWith('rm -f '))) expect(line).toEndWith(' || true');
    }
  });

  test('starts its own PostgreSQL server from the pinned image with the password passed through the environment', () => {
    const lines = linesOf(name, 'Start an own PostgreSQL server');
    expect(composeImage).toMatch(pinnedPostgres);
    expect(lines).toContain(
      `POSTGRES_PASSWORD="$(sed -n 's/^DATABASE_PASSWORD=//p' .env)" ${name} run --detach --name own-postgres --network ft-own-db -e POSTGRES_USER=own -e POSTGRES_DB=own -e POSTGRES_PASSWORD docker.io/library/${composeImage}`,
    );
    expect(lines.join('\n')).not.toContain('--env-file');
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
      'run: docker compose run --rm -T --user 4321:4321 --entrypoint live-check -v "$RUNNER_TEMP/import/bookings.json:/import/bookings.json:ro" app import --file=/import/bookings.json </dev/null',
    ],
    [
      'the Podman import',
      'run: podman compose run --rm -T --entrypoint live-check -v "$RUNNER_TEMP/import/bookings.json:/import/bookings.json:ro" app import --file=/import/bookings.json </dev/null',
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
