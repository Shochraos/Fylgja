import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { apiReasons } from '../src/http/api-reasons';
import { routeSpecs } from '../src/http/route-table';

const readme = readFileSync(fileURLToPath(new URL('../../README.md', import.meta.url)), 'utf8');

function section(heading: string): string {
  const start = readme.indexOf(`\n${heading}\n`);
  const level = heading.split(' ')[0] ?? '';
  const next = readme.slice(start + heading.length + 2).search(new RegExp(`\\n#{1,${level.length}} `));
  expect(start).toBeGreaterThan(-1);
  return next === -1 ? readme.slice(start) : readme.slice(start, start + heading.length + 2 + next);
}

test('the API reason table lists exactly the API reasons, once each', () => {
  const start = readme.indexOf('| Reason | Meaning |');
  const end = readme.indexOf('\n\n', start);
  expect(start).toBeGreaterThan(-1);
  const rows = readme
    .slice(start, end === -1 ? undefined : end)
    .split('\n')
    .slice(2);
  const listed = rows.map((row) => /^\| `([A-Za-z]+)` \| [^|]+ \|$/.exec(row)?.[1]);
  expect(listed.every((reason) => reason !== undefined)).toBe(true);
  expect(new Set(listed).size).toBe(listed.length);
  expect([...listed].sort()).toEqual([...apiReasons].sort());
});

test('the API section names every route of the server', () => {
  const api = section('### API');
  for (const spec of routeSpecs()) expect(api).toContain(`\`${spec.method} ${spec.path}\``);
});

test('the README names no route that the server lacks', () => {
  const served = new Set(routeSpecs().map((spec) => `${spec.method} ${spec.path}`));
  const named = new Set([...readme.matchAll(/`((?:GET|POST|PUT|PATCH|DELETE) \/api\/[^`\s?]*)`/g)].map((match) => match[1] ?? ''));
  expect([...named].filter((route) => !served.has(route))).toEqual([]);
  expect([...served].filter((route) => !named.has(route))).toEqual([]);
});

test('the reverse proxy section states the proxy requirements and how to find its address', () => {
  const proxy = section('### Reverse proxy');
  expect(proxy).toContain('`FINANCE_TRACKER_PUBLIC_URL`');
  expect(proxy).toContain('`FINANCE_TRACKER_TRUSTED_PROXY`');
  expect(proxy).toContain('`X-Forwarded-For`');
  expect(proxy).toContain('`127.0.0.1:8080`');
  expect(proxy).toContain('docker network inspect');
  expect(proxy).toContain('rootless Podman');
});

test('the sign-in section gives the OIDC redirect URI', () => {
  expect(section('### Users and sign-in')).toContain('`<FINANCE_TRACKER_PUBLIC_URL>/api/auth/oidc/callback`');
});
