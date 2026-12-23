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
  steps?: {
    name?: string;
    uses?: string;
    with?: Record<string, unknown>;
    run?: string;
    if?: string;
    env?: Record<string, string>;
    'working-directory'?: string;
  }[];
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
const expression = (inner: string) => ['$', '{{ ', inner, ' }}'].join('');
const askCategoryModel = `-c 'exec "$ML_PYTHON" -I -B -m fylgja_ml.categories' < ml/tests/category-request.json)"`;
const seeThreeAnswers = `jq -e '.answers | length == 3' <<<"$answer"`;
const askBalanceModel = `-c 'exec "$ML_PYTHON" -I -B -m fylgja_ml.balances' < ml/tests/balance-request.json)"`;
const seeTwoPaths = `jq -e '.paths | length == 2 and all(.middle | length == 180)' <<<"$answer"`;
const stepsOf = (name: string) => workflow.jobs[name]?.steps ?? [];
const runOf = (name: string, step: string) => stepsOf(name).find((item) => item.name === step)?.run ?? '';
const linesOf = (name: string, step: string) => runOf(name, step).split('\n');
const removalLine = /^(?:\S+ compose down\b|\S+ rm\b|\S+ network rm\b|rm -f\b)/;
const removesOnly = (run: string) => {
  const lines = run.split('\n').filter((line) => line !== '');
  return lines.length > 0 && lines.every((line) => removalLine.test(line));
};

function runGeneration(generate: string): { masks: string[]; env: Map<string, string>; mode: number } {
  const directory = mkdtempSync(join(tmpdir(), 'fylgja-ci-env-'));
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

test('no workflow uses secrets', () => {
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
  const url = new URL(testStep?.env?.FYLGJA_TEST_DATABASE_URL ?? 'invalid:');
  expect(url.protocol).toBe('postgres:');
  expect(`${url.hostname}:${url.port}`).toBe('127.0.0.1:5432');
  expect(testStep?.env?.ML_PYTHON).toBe(`${expression('github.workspace')}/ml/.venv/bin/python`);
});

test('the backend job checks the Python part in its locked environment before the backend tests use it', () => {
  const steps = stepsOf('backend');
  const setup = steps.findIndex((step) => step.uses === 'astral-sh/setup-uv@36300bab3f61b84e19f32b6bd26b7897f3c7e951');
  expect(steps[setup]?.with).toEqual({ version: '0.13.7', 'python-version': '3.13', 'enable-cache': false });
  const python = steps.filter((step) => step['working-directory'] === 'ml');
  expect(python.map((step) => step.run)).toEqual([
    'uv sync --locked',
    './fetch-model.sh .venv/share/chronos-3-mini',
    'uv run --locked ruff format --check .',
    'uv run --locked ruff check .',
    'uv run --locked python -m unittest discover -s tests -t .',
  ]);
  expect(steps.slice(setup + 1, setup + 1 + python.length)).toEqual(python);
  expect(steps.findIndex((step) => step.name === 'Run backend tests')).toBeGreaterThan(setup + python.length);
});

describe.each(containerJobs)('the %s job', (name) => {
  const generate = stepsOf(name).find((step) => /> \.env$/m.test(step.run ?? ''))?.run ?? '';

  test('writes a private .env with a fresh random, masked database password and session passphrase', async () => {
    const { masks, env, mode } = runGeneration(generate);
    const again = runGeneration(generate);
    const password = env.get('DATABASE_PASSWORD') ?? '';
    const passphrase = env.get('SESSION_KEY') ?? '';
    expect(mode).toBe(0o600);
    expect(password).toMatch(/^[0-9a-f]{48}@:\/#%\?&$/);
    expect(passphrase).toMatch(/^[0-9a-f]{40}$/);
    expect(again.env.get('DATABASE_PASSWORD')).not.toBe(password);
    expect(again.env.get('SESSION_KEY')).not.toBe(passphrase);
    expect(masks).toEqual([password, passphrase]);
    expect(typeof (await deriveSessionKey(passphrase))).toBe('object');
    expect([...env.keys()]).toEqual(['DATABASE_PASSWORD', 'SESSION_KEY']);
    expect(password).not.toMatch(/[\s$'"\\`]/);
    expect(password).not.toContain(' #');
  });

  test('keeps the admin password and the session cookie out of the log and off the command line', () => {
    for (const step of ['Set up the first admin and see no accounts', 'Set up the first admin on the own PostgreSQL server']) {
      const lines = runOf(name, step).split('\n');
      const password = lines.indexOf(`password="${randomHex(24)}"`);
      expect(lines.slice(0, 2)).toEqual(['set -euo pipefail', `trap '${name} compose logs app' ERR`]);
      expect(password).toBeGreaterThan(1);
      expect(lines[password + 1]).toBe('echo "::add-mask::$password"');
      expect(lines.join('\n')).toContain(`PASSWORD="$password" jq -n '{username: "ci-admin", password: env.PASSWORD}'`);
    }
    expect(linesOf(name, 'Set up the first admin on the own PostgreSQL server')[2]).toBe('umask 077');
    const run = runOf(name, 'Set up the first admin and see no accounts');
    const lines = run.split('\n');
    const headers = lines.indexOf('headers="$(mktemp "$RUNNER_TEMP/setup-headers.XXXXXX")"');
    expect(run).toContain('echo "::add-mask::$session"');
    expect(run).toContain('curl -fsS -H "Cookie: fylgja_session=$session" http://127.0.0.1:8080/api/accounts');
    expect(run).not.toMatch(/echo "\$password"|printf '%s\\n' "\$password"/);
    expect(run).not.toContain('-b ');
    expect(run).not.toContain('--cookie');
    expect(headers).toBeGreaterThan(1);
    expect(lines[headers + 1]).toBe(`trap 'rm -f "$headers"' EXIT`);
    expect(lines.findIndex((line) => line.includes('"$headers"'))).toBe(headers + 1);
    for (const step of [
      'Wait for the API server',
      'Set up the first admin and see no accounts',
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

  test('asks both models right after the image is built and gets every answer', () => {
    const steps = ['Build the image', 'Ask the category model in the image', 'Ask the balance model in the image'];
    const names = stepsOf(name).map((step) => step.name);
    const start = names.indexOf('Build the image');
    expect(names.slice(start, start + steps.length)).toEqual(steps);
    for (const [step, ask, see] of [
      [steps[1], askCategoryModel, seeThreeAnswers],
      [steps[2], askBalanceModel, seeTwoPaths],
    ]) {
      expect(linesOf(name, step ?? '').filter((line) => line !== '')).toEqual([
        'set -euo pipefail',
        `answer="$(${name} compose run --rm -T --no-deps --entrypoint sh app ${ask}`,
        see ?? '',
      ]);
    }
  });

  test('starts the API server on the empty database right after the image checks and sees no account after setup', () => {
    const names = stepsOf(name).map((step) => step.name);
    const before = name === 'docker' ? 'Verify synthetic FinTS in the image' : 'Start the PostgreSQL container';
    expect(names.indexOf(before)).toBeGreaterThan(-1);
    expect(names.indexOf('Start the API server')).toBe(names.indexOf(before) + 1);
    expect(runOf(name, 'Set up the first admin and see no accounts')).toContain(`jq -e '.items == []' <<<"$accounts"`);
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
    expect(commands.some((line) => line.startsWith(`${name} network rm fylgja-own-db`))).toBe(true);
    expect(commands).toContain('rm -f compose.override.yaml');
    expect(cleanup.at(-1)?.run).toBe(`${name} compose down --volumes`);
    for (const step of cleanup) {
      const lines = (step.run ?? '').split('\n').filter((line) => line !== '');
      if (lines.length > 1) for (const line of lines.filter((item) => !item.startsWith('rm -f '))) expect(line).toEndWith(' || true');
    }
  });

  test('runs both containers as another user on folders that belong to it, right after the checks as the image users', () => {
    const steps = [
      'Start both containers as another user',
      'Wait for the API server as another user',
      'See both containers run as the other user',
    ];
    const names = stepsOf(name).map((step) => step.name);
    const start = runOf(name, steps[0] ?? '');
    const chown = name === 'docker' ? 'sudo chown' : 'podman unshare chown';
    expect(
      names.slice(names.indexOf('Set up the first admin and see no accounts') + 1, names.indexOf('Start an own PostgreSQL server')),
    ).toEqual(steps);
    expect(start.split('\n').slice(0, 4)).toEqual([
      'set -euo pipefail',
      `${name} compose down --volumes`,
      'mkdir user-config user-postgres',
      `${chown} 99:100 user-config user-postgres`,
    ]);
    expect(Bun.YAML.parse(start.slice(start.indexOf('services:'), start.indexOf('\nEOF')))).toEqual({
      services: {
        app: { user: '99:100', volumes: ['./user-config:/config'] },
        postgres: { user: '99:100', volumes: ['./user-postgres:/var/lib/postgresql'] },
      },
    });
    expect(start.trimEnd()).toEndWith(`EOF\n${name} compose up --detach`);
    expect(runOf(name, steps[1] ?? '')).toContain('http://127.0.0.1:8080/api/health');
    expect(runOf(name, steps[2] ?? '')).toContain(
      `test "$(${name} compose exec -T app stat -c '%u:%g' /config/config.yaml)" = 99:100\ntest -d user-postgres/18`,
    );
    expect(runOf(name, steps[2] ?? '').trimEnd()).toEndWith(
      [
        `answer="$(${name} compose exec -T app sh ${askCategoryModel}`,
        seeThreeAnswers,
        `answer="$(${name} compose exec -T app sh ${askBalanceModel}`,
        seeTwoPaths,
      ].join('\n'),
    );
  });

  test('starts its own PostgreSQL server from the pinned image with the password passed through the environment', () => {
    const lines = linesOf(name, 'Start an own PostgreSQL server');
    expect(composeImage).toMatch(pinnedPostgres);
    expect(lines).toContain(
      `POSTGRES_PASSWORD="$(sed -n 's/^DATABASE_PASSWORD=//p' .env)" ${name} run --detach --name own-postgres --network fylgja-own-db -e POSTGRES_USER=own -e POSTGRES_DB=own -e POSTGRES_PASSWORD docker.io/library/${composeImage}`,
    );
    expect(lines.join('\n')).not.toContain('--env-file');
  });
});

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
