import { expect, type Page, test } from '@playwright/test';
import { messageFor } from '../src/lib/auth-messages';
import { fixtureMe, fixtureUser, type MeResponse } from './support/fixtures';
import { type MockApi, type MockReply, mockApi } from './support/mock-api';

// The Profile tab: the photo (checked in the browser, saved on its own and
// shown again in the header), the profile form (name, language and region,
// week start; saved in two calls) and the password change dialog.

/** A 1×1 PNG: the smallest file with the signature the server checks. */
const pngBase64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';
const pngBytes = Buffer.from(pngBase64, 'base64');
const photoReply: MockReply = { status: 200, body: pngBytes, contentType: 'image/png' };

const photoTooLargeMessage = 'Choose a PNG or JPG of at most 2 MB.';

/** The signed-in user as a stateful mock: a rename and a photo change show in later reads of `me`. */
function signedInAs(me: Partial<MeResponse> = {}, user: Partial<MeResponse['user']> = {}): Partial<MockApi> {
  let displayName = user.displayName ?? fixtureUser.displayName;
  let hasPhoto = me.hasPhoto ?? fixtureMe.hasPhoto;
  return {
    'GET /api/auth/me': () => ({
      status: 200,
      json: { ...fixtureMe, ...me, hasPhoto, user: { ...fixtureUser, ...user, displayName } },
    }),
    'PATCH /api/profile': ({ body }) => {
      displayName = (body as { displayName: string }).displayName.trim();
      return { status: 200, json: { user: { ...fixtureUser, ...user, displayName } } };
    },
    'PUT /api/profile/photo': () => {
      hasPhoto = true;
      return { status: 204 };
    },
    'DELETE /api/profile/photo': () => {
      hasPhoto = false;
      return { status: 204 };
    },
    'GET /api/profile/photo': () => (hasPhoto ? photoReply : { status: 404, json: { error: 'notFound' } }),
  };
}

async function openProfile(page: Page) {
  await page.goto('/settings/profile');
  await expect(page.getByRole('heading', { name: 'Profile', level: 2 })).toBeVisible();
}

const photoInput = (page: Page) => page.locator('input[type="file"]');
const nameInput = (page: Page) => page.getByRole('textbox', { name: 'Name' });
const regionSelect = (page: Page) => page.getByRole('combobox', { name: /^Language and region/ });
const weekSelect = (page: Page) => page.getByRole('combobox', { name: /^Week starts on/ });
const saveButton = (page: Page) => page.getByRole('button', { name: 'Save profile' });
/** Every photo read of the page, as its query string, in order. */
function recordPhotoReads(page: Page): string[] {
  const reads: string[] = [];
  page.on('request', (request) => {
    const url = new URL(request.url());
    if (url.pathname === '/api/profile/photo' && request.method() === 'GET') reads.push(url.search);
  });
  return reads;
}

const writesOf = (writes: readonly { method: string; path: string; body: unknown }[]) =>
  writes.map(({ method, path, body }) => [method, path, body]);

test.describe('photo', () => {
  test('uploading a PNG sends it as base64 and the header shows the new photo', async ({ page }) => {
    const api = await mockApi(page, signedInAs({ hasPhoto: true }));
    const photoReads = recordPhotoReads(page);
    await openProfile(page);
    await expect.poll(() => photoReads.length).toBeGreaterThan(0);
    const readsBefore = new Set(photoReads);

    await photoInput(page).setInputFiles({ name: 'portrait.png', mimeType: 'image/png', buffer: pngBytes });
    await expect.poll(() => writesOf(api.writes)).toEqual([['PUT', '/api/profile/photo', { contentType: 'image/png', data: pngBase64 }]]);
    // The avatars ask for the photo again under a new address, so no cached copy shows.
    await expect.poll(() => photoReads.filter((search) => !readsBefore.has(search)).length).toBeGreaterThan(0);
    await expect(page.getByRole('button', { name: `Account menu for ${fixtureUser.displayName}` }).locator('img')).toBeVisible();
  });

  test('a file over 2 MB is refused in the browser and nothing is sent', async ({ page }) => {
    const api = await mockApi(page, signedInAs());
    await openProfile(page);
    const buffer = Buffer.alloc(2_097_153);
    pngBytes.copy(buffer);
    await photoInput(page).setInputFiles({ name: 'large.png', mimeType: 'image/png', buffer });
    await expect(page.getByText(photoTooLargeMessage)).toBeVisible();
    await page.waitForTimeout(200);
    expect(api.writes).toEqual([]);
  });

  test('a GIF is refused in the browser and nothing is sent', async ({ page }) => {
    const api = await mockApi(page, signedInAs());
    await openProfile(page);
    await photoInput(page).setInputFiles({ name: 'animated.gif', mimeType: 'image/gif', buffer: Buffer.from('GIF89a') });
    await expect(page.getByText(photoTooLargeMessage)).toBeVisible();
    await page.waitForTimeout(200);
    expect(api.writes).toEqual([]);
  });

  test('Remove deletes the photo and the initials show again', async ({ page }) => {
    const api = await mockApi(page, signedInAs({ hasPhoto: true }));
    await openProfile(page);
    await page.getByRole('button', { name: 'Remove photo' }).click();
    await expect.poll(() => writesOf(api.writes)).toEqual([['DELETE', '/api/profile/photo', undefined]]);
    await expect(page.getByRole('button', { name: 'Remove photo' })).toBeHidden();
    await expect(page.getByRole('button', { name: `Account menu for ${fixtureUser.displayName}` })).toHaveText('TA');
  });

  for (const { reason, status } of [
    { reason: 'photoInvalid', status: 400 },
    { reason: 'photoTooLarge', status: 413 },
  ] as const) {
    test(`a ${reason} refusal from the server says why and keeps the old photo`, async ({ page }) => {
      const api = await mockApi(page, {
        ...signedInAs({ hasPhoto: true }),
        'PUT /api/profile/photo': () => ({ status, json: { error: reason } }),
      });
      const photoReads = recordPhotoReads(page);
      await openProfile(page);
      const headerPhoto = page.getByRole('button', { name: `Account menu for ${fixtureUser.displayName}` }).locator('img');
      await expect(headerPhoto).toBeVisible();
      const readsBefore = new Set(photoReads);

      await photoInput(page).setInputFiles({ name: 'portrait.png', mimeType: 'image/png', buffer: pngBytes });
      await expect(page.getByText(messageFor(reason))).toBeVisible();
      expect(writesOf(api.writes)).toEqual([['PUT', '/api/profile/photo', { contentType: 'image/png', data: pngBase64 }]]);
      await page.waitForTimeout(200);
      // The old photo stays: same address, no new read, and the Remove button is still there.
      await expect(headerPhoto).toBeVisible();
      expect(photoReads.filter((search) => !readsBefore.has(search))).toEqual([]);
      await expect(page.getByRole('button', { name: 'Remove photo' })).toBeVisible();
    });
  }

  test('another user signed in later in the same tab gets their own photo address', async ({ page }) => {
    const userA = fixtureUser;
    const userB: MeResponse['user'] = {
      ...fixtureUser,
      id: '7c4e2b91-0d3f-4a58-b6e7-2f1a9c8d5e03',
      username: 'testperson.beta',
      displayName: 'Testperson Beta',
    };
    let current: MeResponse['user'] | null = userA;
    await mockApi(page, {
      'GET /api/auth/me': () =>
        current === null
          ? { status: 401, json: { error: 'signInRequired' } }
          : { status: 200, json: { ...fixtureMe, hasPhoto: true, user: current } },
      'GET /api/profile/photo': () => photoReply,
      'POST /api/auth/logout': () => {
        current = null;
        return { status: 204 };
      },
      'POST /api/auth/login': () => {
        current = userB;
        return { status: 200, json: { user: userB } };
      },
    });
    const photoReads = recordPhotoReads(page);
    await page.setViewportSize({ width: 1440, height: 900 });
    await openProfile(page);
    await expect(page.getByRole('button', { name: `Account menu for ${userA.displayName}` }).locator('img')).toBeVisible();
    const readsOfA = [...photoReads];
    expect(readsOfA.length).toBeGreaterThan(0);

    await page.getByRole('button', { name: `Account menu for ${userA.displayName}` }).click();
    await page.getByRole('menuitem', { name: 'Sign out' }).click();
    await expect(page).toHaveURL((url) => url.pathname === '/sign-in');
    await page.getByLabel('Username', { exact: true }).fill(userB.username);
    await page.getByLabel('Password', { exact: true }).fill('correct horse battery');
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await expect(page.getByRole('button', { name: `Account menu for ${userB.displayName}` }).locator('img')).toBeVisible();

    const readsOfB = photoReads.slice(readsOfA.length);
    expect(readsOfB.length).toBeGreaterThan(0);
    for (const search of readsOfA) expect(new URLSearchParams(search).get('u')).toBe(userA.id);
    for (const search of readsOfB) {
      expect(new URLSearchParams(search).get('u')).toBe(userB.id);
      expect(readsOfA).not.toContain(search);
    }
  });
});

test.describe('profile form', () => {
  test('Save profile sends the changed name, then only the changed preferences', async ({ page }) => {
    const api = await mockApi(page, signedInAs());
    await openProfile(page);
    await nameInput(page).fill('Testperson Beta');
    await regionSelect(page).click();
    await page.getByRole('option', { name: 'English (United Kingdom)' }).click();
    await saveButton(page).click();
    await expect
      .poll(() => writesOf(api.writes))
      .toEqual([
        ['PATCH', '/api/profile', { displayName: 'Testperson Beta' }],
        ['PATCH', '/api/preferences', { locale: 'en-GB' }],
      ]);
    await expect(page.getByRole('button', { name: 'Account menu for Testperson Beta' })).toBeVisible();
    await expect(regionSelect(page)).toContainText('English (United Kingdom)');
    await expect(saveButton(page)).toBeDisabled();
  });

  // Each save cancels the older read: the name save and, on its own, the preferences save.
  for (const { renamed, writes } of [
    { renamed: true, writes: ['PUT /api/profile/photo', 'PATCH /api/profile', 'PATCH /api/preferences'] },
    { renamed: false, writes: ['PUT /api/profile/photo', 'PATCH /api/preferences'] },
  ]) {
    test(`a user read under way when Save profile succeeds does not bring the old values back (${renamed ? 'name and language' : 'language only'})`, async ({
      page,
    }) => {
      const signedIn = signedInAs();
      const readMe = signedIn['GET /api/auth/me'];
      const savePhoto = signedIn['PUT /api/profile/photo'];
      if (readMe === undefined || savePhoto === undefined) throw new Error('signedInAs lacks a handler');
      let release: () => void = () => {};
      const held = new Promise<void>((resolve) => {
        release = resolve;
      });
      let holdReads = false;
      let heldReads = 0;
      const api = await mockApi(page, {
        ...signedIn,
        // Reads after the photo upload answer what the server held when they arrived, once released.
        'GET /api/auth/me': async (request) => {
          const reply = await readMe(request);
          if (!holdReads) return reply;
          heldReads += 1;
          await held;
          return reply;
        },
        'PUT /api/profile/photo': (request) => {
          holdReads = true;
          return savePhoto(request);
        },
      });
      await openProfile(page);
      await photoInput(page).setInputFiles({ name: 'portrait.png', mimeType: 'image/png', buffer: pngBytes });
      await expect.poll(() => heldReads).toBe(1);

      const name = renamed ? 'Testperson Beta' : fixtureUser.displayName;
      if (renamed) await nameInput(page).fill(name);
      await regionSelect(page).click();
      await page.getByRole('option', { name: 'English (United Kingdom)' }).click();
      await saveButton(page).click();
      await expect.poll(() => api.writes.map(({ method, path }) => `${method} ${path}`)).toEqual(writes);
      await expect(saveButton(page)).toBeDisabled();

      release();
      await page.waitForTimeout(300);
      await expect(page.getByRole('button', { name: `Account menu for ${name}` })).toBeVisible();
      await expect(nameInput(page)).toHaveValue(name);
      await expect(regionSelect(page)).toContainText('English (United Kingdom)');
    });
  }

  test('the example line follows the chosen language and region', async ({ page }) => {
    await mockApi(page, signedInAs());
    await openProfile(page);
    const example = (locale: string) => {
      const amount = new Intl.NumberFormat(locale, { style: 'currency', currency: 'EUR' }).format(1234.56);
      const day = new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }).format(
        new Date(Date.UTC(2026, 10, 18)),
      );
      return `Amounts look like ${amount} and dates like ${day}`;
    };
    await expect(page.getByText(example('en-DE'))).toBeVisible();
    await regionSelect(page).click();
    await page.getByRole('option', { name: 'Deutsch (Deutschland)' }).click();
    await expect(page.getByText(example('de-DE'))).toBeVisible();
  });

  test('a failed preferences save names what was not saved; the name stays saved and the form keeps the values', async ({ page }) => {
    const api = await mockApi(page, {
      ...signedInAs(),
      'PATCH /api/preferences': () => ({ status: 400, json: { error: 'invalidRequest' } }),
    });
    await openProfile(page);
    await nameInput(page).fill('Testperson Beta');
    await regionSelect(page).click();
    await page.getByRole('option', { name: 'English (United Kingdom)' }).click();
    await weekSelect(page).click();
    await page.getByRole('option', { name: 'Sunday' }).click();
    await saveButton(page).click();

    await expect(page.getByRole('alert')).toHaveText(`Language and week start were not saved. ${messageFor('invalidRequest')}`);
    expect(writesOf(api.writes)).toEqual([
      ['PATCH', '/api/profile', { displayName: 'Testperson Beta' }],
      ['PATCH', '/api/preferences', { locale: 'en-GB', weekStart: 'sunday' }],
    ]);
    await expect(page.getByRole('button', { name: 'Account menu for Testperson Beta' })).toBeVisible();
    await expect(nameInput(page)).toHaveValue('Testperson Beta');
    await expect(regionSelect(page)).toContainText('English (United Kingdom)');
    await expect(weekSelect(page)).toContainText('Sunday');
    await expect(saveButton(page)).toBeEnabled();
  });

  test('Discard puts the saved values back', async ({ page }) => {
    const api = await mockApi(page, signedInAs());
    await openProfile(page);
    await nameInput(page).fill('Someone Else');
    await weekSelect(page).click();
    await page.getByRole('option', { name: 'Sunday' }).click();
    await page.getByRole('button', { name: 'Discard' }).click();
    await expect(nameInput(page)).toHaveValue(fixtureUser.displayName);
    await expect(weekSelect(page)).toContainText('Monday');
    await expect(saveButton(page)).toBeDisabled();
    expect(api.writes).toEqual([]);
  });

  test('an empty name says how to fix it and sends nothing', async ({ page }) => {
    const api = await mockApi(page, signedInAs());
    await openProfile(page);
    await nameInput(page).fill('   ');
    await saveButton(page).click();
    await expect(nameInput(page)).toHaveAttribute('aria-invalid', 'true');
    await expect(page.getByText(messageFor('displayNameInvalid'))).toBeVisible();
    await page.waitForTimeout(200);
    expect(api.writes).toEqual([]);
  });
});

test.describe('password', () => {
  test('the password row says when it last changed', async ({ page }) => {
    await mockApi(page, signedInAs({}, { passwordChangedAt: '2026-09-02T09:15:00.000Z' }));
    await openProfile(page);
    // The fixture's locale is en-DE, whose short September is "Sept" in the browser's CLDR data.
    await expect(page.getByText('Last changed on 2 Sept 2026')).toBeVisible();
  });

  test('on a phone the date stays on one line and Change password moves under the text', async ({ page }) => {
    await mockApi(page, signedInAs({}, { passwordChangedAt: '2026-09-02T09:15:00.000Z' }));
    for (const { width, height, below } of [
      { width: 390, height: 844, below: true },
      { width: 1440, height: 900, below: false },
    ]) {
      await page.setViewportSize({ width, height });
      await openProfile(page);
      const description = page.getByText('Last changed on 2 Sept 2026');
      // The lines the date's text runs over: one, however narrow the row.
      const dateLines = await description.evaluate((element) => {
        const text = element.textContent ?? '';
        const range = document.createRange();
        const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
        let offset = 0;
        const start = text.indexOf('2 Sept');
        for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
          const length = node.textContent?.length ?? 0;
          if (start >= offset && start < offset + length) range.setStart(node, start - offset);
          if (offset + length === text.length) range.setEnd(node, length);
          offset += length;
        }
        return new Set([...range.getClientRects()].map((rect) => Math.round(rect.top))).size;
      });
      expect(dateLines, `date lines at ${width}`).toBe(1);
      const text = await description.boundingBox();
      const button = await page.getByRole('button', { name: 'Change password' }).boundingBox();
      const under = (button?.y ?? 0) >= (text?.y ?? 0) + (text?.height ?? 0);
      expect(under, `button under the text at ${width}`).toBe(below);
    }
  });

  test('a password that never changed says so', async ({ page }) => {
    await mockApi(page, signedInAs({}, { passwordChangedAt: null }));
    await openProfile(page);
    await expect(page.getByText('Never changed')).toBeVisible();
  });

  test('the dialog checks the repeat, shows a refusal, closes on success and opens empty again', async ({ page }) => {
    let refuse = true;
    const api = await mockApi(page, {
      ...signedInAs(),
      'POST /api/auth/password': () => (refuse ? { status: 400, json: { error: 'currentPasswordRejected' } } : { status: 204 }),
    });
    await openProfile(page);
    const opener = page.getByRole('button', { name: 'Change password' });
    await opener.click();
    const dialog = page.getByRole('dialog', { name: 'Change password' });
    const current = dialog.getByLabel('Current password', { exact: true });
    const next = dialog.getByLabel('New password', { exact: true });
    const repeat = dialog.getByLabel('Repeat new password', { exact: true });
    const submit = dialog.getByRole('button', { name: 'Change password' });
    // The length hint shows once, under the new password, not again under the repeat.
    await expect(dialog.getByText('12 to 256 characters')).toHaveCount(1);

    await current.fill('old password value');
    await next.fill('new password value');
    await repeat.fill('another password value');
    await submit.click();
    await expect(dialog.getByText('The new passwords do not match.')).toBeVisible();
    await page.waitForTimeout(200);
    expect(api.writes).toEqual([]);

    await repeat.fill('new password value');
    await submit.click();
    await expect(dialog.getByText(messageFor('currentPasswordRejected'))).toBeVisible();
    expect(writesOf(api.writes)).toEqual([['POST', '/api/auth/password', { current: 'old password value', next: 'new password value' }]]);

    refuse = false;
    await submit.click();
    await expect(dialog).toBeHidden();
    await expect(opener).toBeFocused();
    expect(api.writes).toHaveLength(2);

    await opener.click();
    await expect(dialog).toBeVisible();
    for (const field of [current, next, repeat]) await expect(field).toHaveValue('');
    await expect(dialog.getByText(messageFor('currentPasswordRejected'))).toBeHidden();
  });
});
