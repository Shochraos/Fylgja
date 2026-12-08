import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { runResults } from '../../src/banking/run-summary';
import { defaultAppConfig } from '../../src/config/app-config';
import { serializeConfigDocument } from '../../src/config/config-document';
import type { ConfigFileProblem } from '../../src/config/config-loader';
import { configProblemMessage } from '../../src/config/config-messages';
import { apiReasons } from '../../src/http/api-reasons';
import { createServerApp } from '../../src/http/server-app';
import { setupMessages } from '../../src/live-check/settings';
import { servedRoutes, withOfflineContext } from '../fixtures/api-routes';

const readme = readFileSync(fileURLToPath(new URL('../../../README.md', import.meta.url)), 'utf8');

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

test('the API section names every route of the server', async () => {
  const api = section('### API');
  for (const route of await servedRoutes()) expect(api).toContain(`\`${route}\``);
});

test('the README names no route that the server lacks', async () => {
  const served = new Set(await servedRoutes());
  const named = new Set([...readme.matchAll(/`((?:GET|POST|PUT|PATCH|DELETE) \/api\/[^`\s?]*)`/g)].map((match) => match[1] ?? ''));
  expect([...named].filter((route) => !served.has(route))).toEqual([]);
  expect([...served].filter((route) => !named.has(route))).toEqual([]);
});

test('the API section describes the headers, the access log and the OpenAPI file', () => {
  const api = section('### API');
  for (const text of [
    '`X-Request-Id`',
    '`Content-Security-Policy:',
    '`backend/openapi/openapi.json`',
    '`bun run --no-env-file openapi:generate`',
    '`hc<AppType>`',
  ])
    expect(api).toContain(text);
});

test('the security header list matches the headers of a real /api/health response', async () => {
  const sentence = /Every response carries browser security headers: ([^\n]*?)\. Browsers ignore/.exec(section('### API'))?.[1] ?? '';
  const named: Record<string, string | null> = {};
  for (const match of sentence.matchAll(/`([A-Za-z-]+): ([^`]+)`/g)) named[(match[1] ?? '').toLowerCase()] = match[2] ?? '';
  const shared = /and `([A-Za-z-]+)` and `([A-Za-z-]+)` set to `([a-z-]+)`$/.exec(sentence);
  for (const name of [shared?.[1], shared?.[2]]) named[(name ?? '').toLowerCase()] = shared?.[3] ?? '';
  expect(Object.keys(named).length).toBe(7);
  const health = await withOfflineContext((context) => createServerApp(context, { accessLog: () => undefined }).request('/api/health'));
  expect(Object.fromEntries(Object.keys(named).map((name) => [name, health.headers.get(name)]))).toEqual(named);
});

test('the API section shows the content type header for writes without a body', () => {
  const api = section('### API');
  expect(api).toContain('This also holds for writes without a body');
  expect(api).toContain("const jsonType = { headers: { 'Content-Type': 'application/json' } };");
  expect(api).toContain('client.api.auth.logout.$post(undefined, jsonType)');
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

test('the bank login section explains every run result, the stop grace period and the product ID on the server', () => {
  const logins = section('#### Bank logins and Sync now');
  const rows = [...logins.matchAll(/^\| `([A-Za-z]+)` \| [^|]+ \|$/gm)].map((match) => match[1]);
  expect(rows).toEqual([...runResults]);
  for (const route of [
    'PUT /api/bank-logins/:id/credentials',
    'POST /api/bank-logins/:id/recover',
    'POST /api/bank-logins/:id/web-sign-in',
    'DELETE /api/bank-logins/:id',
  ])
    expect(logins).toContain(`\`${route}\``);
  expect(readme).toContain('(`stop_grace_period: 40s`)');
  expect(readme).toContain(
    'While `fints.productId` is `null`, the server still starts, but every listing or sync of a login with stored credentials ends with `bankAccessUnconfigured`',
  );
  expect(readme).toContain('`DELETE /api/accounts/:id` and `DELETE /api/depots/:id`.');
});

test('the config.yaml section shows the default file the server writes and its start messages', () => {
  const settings = section('### App settings in config.yaml');
  expect(settings).toContain(`\`\`\`yaml\n${serializeConfigDocument(defaultAppConfig)}\`\`\``);
  const shown: readonly ConfigFileProblem[] = [
    { kind: 'configUnreadable' },
    { kind: 'configUnwritable' },
    { kind: 'configSyntaxInvalid' },
    { kind: 'configKeyUnknown' },
    { kind: 'configVersionUnsupported' },
    { kind: 'configValueInvalid', path: 'sync.time' },
  ];
  for (const problem of shown) expect(settings).toContain(`\`${configProblemMessage(problem)}\``);
  expect(settings).toContain(`\`${setupMessages.productIdMissing}\``);
});

test('the config.yaml section changes the product ID and the sync through the admin API with the write headers', () => {
  const settings = section('### App settings in config.yaml');
  const put = settings.split('\n').find((line) => line.includes('-X PUT'));
  expect(put).toStartWith(`curl -fsS -b "$JAR" -H 'Content-Type: application/json' -H "Origin: $URL" -X PUT -d '{"productId": `);
  expect(put).toContain('"sync": {"enabled": true, "time": "06:00"}');
  expect(put).toEndWith(` "$URL/api/admin/settings"`);
});
