import { describe, expect, test } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { forbiddenWorkflowText, runsSyntheticVerifier } from './fixtures/workflow-guard';

const workflows = fileURLToPath(new URL('../../.github/workflows/', import.meta.url));
const files = readdirSync(workflows).filter((name) => /\.ya?ml$/.test(name));

test('workflows exist', () => {
  expect(files).toContain('backend.yml');
});

test.each(files)('%s uses no secrets and never runs the live check', (name) => {
  expect(forbiddenWorkflowText(readFileSync(join(workflows, name), 'utf8'))).toEqual([]);
});

test('backend.yml still runs the synthetic verifier in a run step', () => {
  expect(runsSyntheticVerifier(readFileSync(join(workflows, 'backend.yml'), 'utf8'))).toBe(true);
});

const expression = (inner: string) => ['$', '{{ ', inner, ' }}'].join('');

describe('workflow guard matchers', () => {
  test.each([
    ['dotted secret', `env:\n  TOKEN: ${expression('secrets.TOKEN')}`, 'secret reference'],
    ['indexed secret', `env:\n  TOKEN: ${expression("secrets['TOKEN']")}`, 'secret reference'],
    ['spaced secret', `env:\n  TOKEN: ${expression('secrets . TOKEN')}`, 'secret reference'],
    ['inherited secrets', 'jobs:\n  call:\n    uses: ./.github/workflows/x.yml\n    secrets: inherit', 'secret inheritance'],
    ['spaced inherited secrets', 'secrets :  inherit', 'secret inheritance'],
    ['live check', '- run: bun run live-check read', 'live-check'],
  ])('flags %s', (_name, text, expected) => {
    expect(forbiddenWorkflowText(text)).toContain(expected);
  });

  test('accepts the backend steps', () => {
    expect(forbiddenWorkflowText('permissions:\n  contents: read\nsteps:\n  - run: bun test --no-env-file')).toEqual([]);
  });

  test.each([
    ['a run step', '      - name: Verify\n        run: bun run --no-env-file verify:fints --mode=synthetic </dev/null', true],
    ['a list item run', '      - run: bun run --no-env-file verify:fints --mode=synthetic', true],
    ['a commented line', '      # run: bun run --no-env-file verify:fints --mode=synthetic', false],
    ['a step name', '      - name: bun run --no-env-file verify:fints --mode=synthetic', false],
    ['an echo', '        run: echo bun run --no-env-file verify:fints --mode=synthetic', false],
  ])('verifier matcher on %s', (_name, text, expected) => {
    expect(runsSyntheticVerifier(text)).toBe(expected);
  });
});
