import { expect, test } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const workflows = fileURLToPath(new URL('../../.github/workflows/', import.meta.url));
const files = readdirSync(workflows).filter((name) => /\.ya?ml$/.test(name));

test('workflows exist', () => {
  expect(files).toContain('backend.yml');
});

test.each(files)('%s uses no secrets and never runs the live check', (name) => {
  const text = readFileSync(join(workflows, name), 'utf8');
  expect(text).not.toContain('secrets.');
  expect(text).not.toContain('live-check');
});

test('backend.yml still runs the synthetic verifier', () => {
  expect(readFileSync(join(workflows, 'backend.yml'), 'utf8')).toContain('verify:fints --mode=synthetic');
});
