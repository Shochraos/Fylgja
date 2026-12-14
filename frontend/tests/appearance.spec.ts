import { type APIRequestContext, expect, test } from '@playwright/test';

// Theme and colour scheme: the page server renders the scheme cookie on the
// first paint, and the app keeps theme, scheme and cookie in line with the
// account's preferences.

async function htmlTag(request: APIRequestContext, cookie?: string): Promise<string> {
  const response = await request.get('/sign-in', cookie === undefined ? {} : { headers: { Cookie: cookie } });
  expect(response.status()).toBe(200);
  const tag = (await response.text()).match(/<html[^>]*>/)?.[0];
  if (tag === undefined) throw new Error('The page has no <html> tag.');
  return tag;
}

test("page HTML carries the cookie's scheme", async ({ request }) => {
  expect(await htmlTag(request, 'a=1; ft_scheme=nord; b=2')).toContain('data-scheme="nord"');
  expect(await htmlTag(request, 'ft_scheme=rose-pine')).toContain('data-scheme="rose-pine"');
});

test('an unknown or malformed scheme cookie renders no scheme', async ({ request }) => {
  for (const cookie of [
    'ft_scheme=evil',
    'ft_scheme="nord"',
    'ft_scheme=nord%20',
    'ft_scheme=',
    'ft_scheme=Nord',
    'xft_scheme=nord',
    'ft_scheme=evil; ft_scheme=nord',
  ]) {
    expect(await htmlTag(request, cookie), cookie).not.toContain('data-scheme');
  }
  expect(await htmlTag(request)).not.toContain('data-scheme');
});
