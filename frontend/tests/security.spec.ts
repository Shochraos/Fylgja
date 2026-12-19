import { expect, test } from '@playwright/test';
import { fixtureLoginLabel, fixtureUser } from './support/fixtures';
import { mockApi } from './support/mock-api';

const expectedCsp = (nonce: string) =>
  `default-src 'self'; script-src 'nonce-${nonce}' 'strict-dynamic'; style-src 'self' 'nonce-${nonce}'; ` +
  `style-src-attr 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self'; connect-src 'self'; object-src 'none'; ` +
  `base-uri 'none'; form-action 'self'; frame-ancestors 'none'`;

// The API's `secureHeaders` set apart from its CSP (backend/tests/api/server-basics.test.ts).
const securityHeaders = {
  'cross-origin-opener-policy': 'same-origin',
  'cross-origin-resource-policy': 'same-origin',
  'origin-agent-cluster': '?1',
  'referrer-policy': 'no-referrer',
  'strict-transport-security': 'max-age=15552000; includeSubDomains',
  'x-content-type-options': 'nosniff',
  'x-dns-prefetch-control': 'off',
  'x-download-options': 'noopen',
  'x-frame-options': 'DENY',
  'x-permitted-cross-domain-policies': 'none',
  'x-xss-protection': '0',
};

const pages = [
  '/',
  '/sign-in',
  '/setup',
  '/register',
  '/change-password',
  '/settings/profile',
  '/settings/site',
  '/settings/banks',
  '/no-such-page',
];

const icons = [
  { path: '/favicon.svg', type: 'image/svg+xml' },
  { path: '/favicon.ico', type: 'image/x-icon' },
  { path: '/apple-touch-icon.png', type: 'image/png' },
];

function nonceOf(csp: string | undefined): string {
  const nonce = /'nonce-([A-Za-z0-9+/=]+)'/.exec(csp ?? '')?.[1];
  if (nonce === undefined) throw new Error('The page CSP carries no nonce.');
  return nonce;
}

test('page responses carry a fresh nonce CSP', async ({ request }) => {
  const nonces: string[] = [];
  for (const _ of [1, 2]) {
    const response = await request.get('/');
    expect(response.status()).toBe(200);
    const headers = response.headers();
    const nonce = nonceOf(headers['content-security-policy']);
    expect(headers['content-security-policy']).toBe(expectedCsp(nonce));
    expect(Buffer.from(nonce, 'base64')).toHaveLength(16);
    expect(headers['cache-control']).toBe('no-store');
    expect(headers).toMatchObject(securityHeaders);
    nonces.push(nonce);
  }
  expect(nonces[0]).not.toBe(nonces[1]);
});

test('every page carries the security headers and its CSP', async ({ request }) => {
  for (const path of pages) {
    const headers = (await request.get(path)).headers();
    expect(headers, path).toMatchObject(securityHeaders);
    expect(headers['content-security-policy'], path).toBe(expectedCsp(nonceOf(headers['content-security-policy'])));
    expect(headers['cache-control'], path).toBe('no-store');
  }
});

test('inline scripts carry the nonce', async ({ request }) => {
  const response = await request.get('/');
  const nonce = nonceOf(response.headers()['content-security-policy']);
  const scripts = (await response.text()).match(/<script\b[^>]*>/g) ?? [];
  expect(scripts.length).toBeGreaterThan(0);
  for (const script of scripts) expect(script).toContain(`nonce="${nonce}"`);
});

test('no CSP violation', async ({ page }) => {
  const violations: string[] = [];
  page.on('console', (message) => {
    if (message.text().includes('Content Security Policy')) violations.push(message.text());
  });
  await mockApi(page);
  await page.goto('/');
  await page.waitForLoadState('networkidle');
  expect(violations).toEqual([]);
});

test('server HTML holds no user data', async ({ request }) => {
  for (const path of pages) {
    const html = await (await request.get(path)).text();
    expect(html, path).not.toContain(fixtureUser.displayName);
    expect(html, path).not.toContain(fixtureLoginLabel);
  }
});

test('files outside the build answer 404', async ({ request }) => {
  for (const path of ['/../package.json', '/%2e%2e/package.json', '/assets/../server/server.js', '/server/server.js']) {
    const response = await request.get(path);
    expect(response.status(), path).toBe(404);
    const body = await response.text();
    expect(body, path).not.toContain('export');
    expect(body, path).not.toContain('"name"');
  }
});

test('hashed assets are immutable', async ({ request }) => {
  const html = await (await request.get('/')).text();
  const asset = /["'](\/assets\/[^"']+\.js)["']/.exec(html)?.[1];
  if (asset === undefined) throw new Error('The page references no /assets/*.js file.');
  const response = await request.get(asset);
  expect(response.status()).toBe(200);
  expect(response.headers()['cache-control']).toBe('public, max-age=31536000, immutable');
  expect(response.headers()).toMatchObject(securityHeaders);
});

test('the icon files answer with their type and the security headers, and every page links them', async ({ request }) => {
  for (const { path, type } of icons) {
    const response = await request.get(path);
    expect(response.status(), path).toBe(200);
    expect(response.headers()['content-type'], path).toBe(type);
    expect(response.headers()['cache-control'], path).toBe('no-cache');
    expect(response.headers(), path).toMatchObject(securityHeaders);
    expect((await response.body()).length, path).toBeGreaterThan(0);
  }
  for (const path of pages) {
    const html = await (await request.get(path)).text();
    for (const icon of icons) expect(html, path).toContain(`href="${icon.path}"`);
    expect(html, path).toMatch(/<title>[^<]*Fylgja<\/title>/);
  }
});
