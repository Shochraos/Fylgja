import { expect, type Locator, type Page, test } from '@playwright/test';
import { messageFor } from '../src/lib/auth-messages';
import { formatAmount } from '../src/lib/format';
import type { DashboardViewOptions, ForecastViewOptions } from '../src/lib/view-options';
import {
  fixtureAssumptions,
  fixtureCodeGroup,
  fixtureForecast,
  fixtureLoginGroup,
  fixtureMe,
  fixtureOverview,
  fixturePlannedEvents,
  fixtureSharedGroup,
  type OverviewResponse,
} from './support/fixtures';
import {
  defaultMockApi,
  fixtureDefaultLayouts,
  forecastApi,
  type MockedApi,
  type MockReply,
  type MockRequest,
  mockApi,
} from './support/mock-api';

// The forecast page's right panel against the mocked API: the horizon slider,
// the spending basis, the assumptions and the planned events.

const ok = (json: unknown): MockReply => ({ status: 200, json });

// Tuesday 15 December 2026, 11:00 in Berlin.
const now = new Date('2026-12-15T10:00:00Z');
const today = '2026-12-15';
const locale = 'en-DE';
const euros = (minor: string) => formatAmount(minor, 'EUR', locale);
const fullDay = (day: string) =>
  new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }).format(
    new Date(`${day}T00:00:00Z`),
  );

const main = (page: Page) => page.getByRole('main');
const panel = (page: Page) => page.getByRole('complementary', { name: 'Page settings' });
const section = (page: Page, title: string) => panel(page).getByRole('region', { name: title });
const toggle = (page: Page) => main(page).getByRole('radiogroup', { name: 'Horizon' });
const basisGroup = (page: Page) => section(page, 'Spending basis').getByRole('radiogroup', { name: 'Spending basis' });
const eventRows = (page: Page) => section(page, 'Planned events').getByRole('listitem');

/** Answers the forecast page's options the last write left, as the server does; other pages get the defaults. */
function storedForecastOptions(initial: ForecastViewOptions) {
  let options = initial;
  const defaultRead = defaultMockApi['GET /api/preferences/views/:page'];
  const defaultWrite = defaultMockApi['PUT /api/preferences/views/:page'];
  return {
    'GET /api/preferences/views/:page': (request: MockRequest) =>
      request.params.page === 'forecast'
        ? ok({ options, defaultLayout: fixtureDefaultLayouts.forecast })
        : (defaultRead?.(request) ?? ok(null)),
    'PUT /api/preferences/views/:page': (request: MockRequest) => {
      if (request.params.page !== 'forecast') return defaultWrite?.(request) ?? ok(null);
      options = request.body as ForecastViewOptions;
      return ok({ options });
    },
  };
}

const dashboardOptions = (changes: Partial<DashboardViewOptions> = {}): DashboardViewOptions => ({
  panelOpen: true,
  trendAccounts: null,
  showProjection: true,
  showPreviousMonth: false,
  shadeWeekends: true,
  countInvestments: true,
  subtractCreditCards: true,
  history: '12m',
  layout: null,
  ...changes,
});

/** The `months` of every `GET /api/forecast`. */
function summaryReads(page: Page): string[] {
  const reads: string[] = [];
  page.on('request', (request) => {
    const url = new URL(request.url());
    if (request.method() === 'GET' && url.pathname === '/api/forecast') reads.push(url.searchParams.get('months') ?? '');
  });
  return reads;
}

const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const writesTo = (api: MockedApi, method: string, path: string | RegExp) =>
  api.writes.filter((write) => write.method === method && (typeof path === 'string' ? write.path === path : path.test(write.path)));
/** The colour an element's text takes and the opacity it is painted with, through every ancestor. */
const looks = (locator: Locator) =>
  locator.evaluate((element) => {
    let opacity = 1;
    for (let node: Element | null = element; node !== null; node = node.parentElement) opacity *= Number(getComputedStyle(node).opacity);
    return { color: getComputedStyle(element).color, opacity };
  });

const horizonWrites = (api: MockedApi) =>
  writesTo(api, 'PUT', '/api/preferences/views/forecast').map(({ body }) => (body as ForecastViewOptions).horizon);
const assumptionWrites = (api: MockedApi) => writesTo(api, 'PUT', '/api/forecast/assumptions').map(({ body }) => body);

test.beforeEach(async ({ page }) => {
  await page.clock.setFixedTime(now);
});

test('the slider and the toggle show one horizon, and a slider step or drag saves and reads once', async ({ page }) => {
  const reads = summaryReads(page);
  const api = await mockApi(page, {
    ...forecastApi({ today }).handlers,
    ...storedForecastOptions({ panelOpen: true, horizon: 5, calendarEntries: 'recurring', layout: null }),
  });
  await page.goto('/forecast');

  const horizon = section(page, 'Horizon');
  const slider = horizon.getByRole('slider', { name: 'Months ahead' });
  const shown = horizon.locator('output');
  await expect(slider).toHaveAttribute('aria-valuenow', '5');
  await expect(slider).toHaveAttribute('aria-valuetext', '5 months');
  await expect(shown).toHaveText('5');
  // A horizon off the toggle's list presses no toggle item.
  await expect(toggle(page).getByRole('radio')).toHaveCount(5);
  await expect(toggle(page).getByRole('radio', { checked: true })).toHaveCount(0);

  await slider.focus();
  await page.keyboard.press('ArrowRight');
  await expect(toggle(page).getByRole('radio', { name: '6 months', exact: true })).toHaveAttribute('aria-checked', 'true');
  await expect.poll(() => horizonWrites(api)).toEqual([6]);
  await expect(main(page).getByRole('heading', { name: 'Net worth in 6 months', level: 2 })).toBeVisible();
  expect(reads.filter((months) => months === '6')).toHaveLength(1);

  await toggle(page).getByRole('radio', { name: '24 months' }).click();
  await expect(slider).toHaveAttribute('aria-valuenow', '24');
  await expect(slider).toHaveAttribute('aria-valuetext', '24 months');
  await expect(shown).toHaveText('24');
  await expect.poll(() => horizonWrites(api)).toEqual([6, 24]);

  // A drag shows each value as it goes, then saves and reads only the value it ends on.
  const thumb = await slider.boundingBox();
  const track = await horizon.locator('[data-slot="slider"]').boundingBox();
  if (thumb === null || track === null) throw new Error('The slider is not laid out.');
  const y = thumb.y + thumb.height / 2;
  await page.mouse.move(thumb.x + thumb.width / 2, y);
  await page.mouse.down();
  await page.mouse.move(track.x + track.width * 0.9, y, { steps: 8 });
  const dragged = Number(await slider.getAttribute('aria-valuenow'));
  expect(dragged).toBeGreaterThan(30);
  await expect(shown).toHaveText(String(dragged));
  expect(horizonWrites(api)).toEqual([6, 24]);
  await page.mouse.up();

  await expect.poll(() => horizonWrites(api)).toEqual([6, 24, dragged]);
  await expect(main(page).getByRole('heading', { name: `Net worth in ${dragged} months`, level: 2 })).toBeVisible();
  expect(reads.filter((months) => months === String(dragged))).toHaveLength(1);
  await expect(toggle(page).getByRole('radio', { checked: true })).toHaveCount(0);
});

/** The fixture's assumptions with an average that the user chose. */
const threeMonthBasis = { ...fixtureAssumptions(today), spendingBasis: '3m' as const };

test('the spending basis lists each basis with its spending and saves a choice with the full assumptions', async ({ page }) => {
  const reads = summaryReads(page);
  const api = await mockApi(page, forecastApi({ today, assumptions: threeMonthBasis }).handlers);
  await page.goto('/forecast');

  const basis = section(page, 'Spending basis');
  const threeMonths = basisGroup(page).getByRole('radio', { name: 'Average of the last 3 months', exact: true });
  await expect(threeMonths).toBeChecked();
  await expect(threeMonths).toHaveAccessibleDescription(`${euros('168900')} per month`);
  await expect(basisGroup(page).getByRole('radio', { name: 'Last month', exact: true })).toHaveAccessibleDescription(
    `${euros('172530')} per month`,
  );
  const twelveMonths = basisGroup(page).getByRole('radio', { name: 'Average of the last 12 months', exact: true });
  await expect(twelveMonths).toBeDisabled();
  await expect(twelveMonths).toHaveAccessibleDescription('Needs 12 complete months');
  await expect(basis.getByText('Needs 12 complete months', { exact: true })).toBeVisible();
  // The unavailable card dims its radio and its title, not the reason it gives.
  const reason = await looks(basis.getByText('Needs 12 complete months', { exact: true }));
  const figure = await looks(basis.getByText(`${euros('168900')} per month`, { exact: true }));
  expect(reason).toEqual(figure);
  expect((await looks(basis.getByText('Average of the last 12 months', { exact: true }))).opacity).toBeLessThan(1);

  const readsBefore = reads.length;
  await basisGroup(page).getByRole('radio', { name: 'Last month', exact: true }).click();
  await expect.poll(() => assumptionWrites(api)).toEqual([{ ...fixtureAssumptions(today), spendingBasis: 'lastMonth' }]);
  await expect.poll(() => reads.length).toBeGreaterThan(readsBefore);
  await expect(basisGroup(page).getByRole('radio', { name: 'Last month', exact: true })).toBeChecked();
  await expect(
    main(page).getByText('Estimate if you keep spending like last month with a 5 % return a year', { exact: true }),
  ).toBeVisible();
});

test('a stored basis the history cannot fill shows the basis the figures use', async ({ page }) => {
  const forecast = fixtureForecast(12, today, { assumptions: threeMonthBasis, events: [] });
  // Only one complete month: the stored three months fall back to last month.
  const fallback = {
    ...forecast,
    bases: forecast.bases.map((entry) =>
      entry.basis === 'lastMonth' ? entry : { ...entry, available: false, incomeMinor: null, spendingMinor: null },
    ),
    basis: 'lastMonth' as const,
  };
  await mockApi(page, { ...forecastApi({ today, assumptions: threeMonthBasis }).handlers, 'GET /api/forecast': () => ok(fallback) });
  await page.goto('/forecast');

  await expect(basisGroup(page).getByRole('radio', { name: 'Last month', exact: true })).toBeChecked();
  const threeMonths = basisGroup(page).getByRole('radio', { name: 'Average of the last 3 months', exact: true });
  await expect(threeMonths).not.toBeChecked();
  await expect(threeMonths).toBeDisabled();
  await expect(threeMonths).toHaveAccessibleDescription('Needs 3 complete months');
  await expect(
    main(page).getByText('Estimate if you keep spending like last month with a 5 % return a year', { exact: true }),
  ).toBeVisible();
});

test('the return saves in canonical form on Enter and on blur, and nothing when unchanged or refused', async ({ page }) => {
  const api = await mockApi(page, forecastApi({ today }).handlers);
  await page.goto('/forecast');

  const assumptions = section(page, 'Assumptions');
  const field = assumptions.getByRole('textbox', { name: 'Investment return per year' });
  const returns = () => assumptionWrites(api).map((body) => (body as { investmentReturn: string }).investmentReturn);
  await expect(field).toHaveValue('5');

  await field.fill('5,25');
  await field.press('Enter');
  await expect.poll(returns).toEqual(['5.25']);
  await expect(field).toHaveValue('5.25');

  await field.fill('5.0');
  await field.press('Tab');
  await expect.poll(returns).toEqual(['5.25', '5']);
  await expect(field).toHaveValue('5');

  await field.fill('-0');
  await field.press('Enter');
  await expect.poll(returns).toEqual(['5.25', '5', '0']);
  await expect(field).toHaveValue('0');
  expect(assumptionWrites(api).at(-1)).toEqual({ ...fixtureAssumptions(today), investmentReturn: '0' });

  // The same value again, and a blur without a change, send nothing.
  await field.fill('0.00');
  await field.press('Enter');
  await field.focus();
  await field.press('Tab');

  await field.fill('50.01');
  await field.press('Tab');
  await expect(assumptions.getByText('Enter a percentage from −50 to 50 with at most 2 decimals.', { exact: true })).toBeVisible();
  await expect(field).toHaveAttribute('aria-invalid', 'true');
  await expect(field).toHaveAccessibleDescription('Enter a percentage from −50 to 50 with at most 2 decimals.');
  expect(returns()).toEqual(['5.25', '5', '0']);
});

test('an emptied income saves no income, and a signed amount is refused under its field', async ({ page }) => {
  const stored = { ...fixtureAssumptions(today), monthlyIncomeMinor: '250000' };
  const api = await mockApi(page, forecastApi({ today, assumptions: stored }).handlers);
  await page.goto('/forecast');

  const assumptions = section(page, 'Assumptions');
  const field = assumptions.getByRole('textbox', { name: 'Monthly income' });
  await expect(field).toHaveValue('2,500.00');
  // The basis income of the effective basis (three months), not the stored one.
  await expect(field).toHaveAttribute('placeholder', '2,100.00');
  await expect(field).toHaveAccessibleDescription(`Leave empty to use your average income, ${euros('210000')} a month.`);

  await field.focus();
  await field.press('Tab');
  await field.fill('-100');
  await field.press('Tab');
  await expect(assumptions.getByText('Enter an amount without a sign.', { exact: true })).toBeVisible();
  await expect(field).toHaveAttribute('aria-invalid', 'true');
  expect(assumptionWrites(api)).toEqual([]);

  await field.fill('');
  await field.press('Enter');
  await expect.poll(() => assumptionWrites(api)).toEqual([{ ...stored, monthlyIncomeMinor: null }]);
  await expect(assumptions.getByText('Enter an amount without a sign.', { exact: true })).toHaveCount(0);
  await expect(field).toHaveValue('');
});

test('a failed assumption save shows the failure under the field and keeps the typed value', async ({ page }) => {
  const api = await mockApi(page, {
    ...forecastApi({ today }).handlers,
    'PUT /api/forecast/assumptions': () => ({ status: 500, json: { error: 'internalError' } }),
  });
  await page.goto('/forecast');

  const field = section(page, 'Assumptions').getByRole('textbox', { name: 'Warn when cash falls below' });
  await expect(field).toHaveValue('4,100.00');
  await field.fill('3,000');
  await field.press('Enter');

  await expect.poll(() => assumptionWrites(api)).toEqual([{ ...fixtureAssumptions(today), cashWarningMinor: '300000' }]);
  await expect(field).toHaveAccessibleDescription(messageFor('internalError'));
  await expect(field).toHaveAttribute('aria-invalid', 'true');
  await expect(field).toHaveValue('3,000');

  // Leaving the field does not send the failed value again; Enter does.
  await field.press('Tab');
  await expect(field).not.toBeFocused();
  await page.waitForTimeout(500);
  expect(assumptionWrites(api)).toHaveLength(1);
  await field.focus();
  await field.press('Enter');
  await expect.poll(() => assumptionWrites(api)).toHaveLength(2);
});

test('a failed save whose reread fails too puts the stored assumptions back, so Enter sends the value again', async ({ page }) => {
  const handlers = forecastApi({ today }).handlers;
  const read = handlers['GET /api/forecast/assumptions'];
  let reads = 0;
  const api = await mockApi(page, {
    ...handlers,
    'GET /api/forecast/assumptions': (request: MockRequest) => {
      reads += 1;
      return reads === 1 && read !== undefined ? read(request) : { status: 500, json: { error: 'internalError' } };
    },
    'PUT /api/forecast/assumptions': () => ({ status: 500, json: { error: 'internalError' } }),
  });
  await page.goto('/forecast');

  const field = section(page, 'Assumptions').getByRole('textbox', { name: 'Warn when cash falls below' });
  await expect(field).toHaveValue('4,100.00');
  await field.fill('3,000');
  await field.press('Enter');
  await expect(field).toHaveAccessibleDescription(messageFor('internalError'));
  await expect(field).toHaveValue('3,000');
  await expect.poll(() => reads).toBeGreaterThan(1);

  await field.press('Enter');
  await expect.poll(() => assumptionWrites(api)).toHaveLength(2);
  expect(assumptionWrites(api)[1]).toEqual({ ...fixtureAssumptions(today), cashWarningMinor: '300000' });
});

test('a save that fails while a later one waits keeps its typed value and error, and the later one sends the stored value', async ({
  page,
}) => {
  const stored = { ...fixtureAssumptions(today), monthlyIncomeMinor: '250000' };
  const handlers = forecastApi({ today, assumptions: stored }).handlers;
  const write = handlers['PUT /api/forecast/assumptions'];
  let release: () => void = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  let puts = 0;
  const api = await mockApi(page, {
    ...handlers,
    'PUT /api/forecast/assumptions': async (request: MockRequest) => {
      puts += 1;
      if (puts === 1) {
        await held;
        return { status: 500, json: { error: 'internalError' } };
      }
      return write === undefined ? ok(null) : write(request);
    },
  });
  await page.goto('/forecast');

  const assumptions = section(page, 'Assumptions');
  const income = assumptions.getByRole('textbox', { name: 'Monthly income' });
  const rate = assumptions.getByRole('textbox', { name: 'Investment return per year' });
  await expect(income).toHaveValue('2,500.00');
  await income.fill('3000');
  await income.press('Tab');
  await expect.poll(() => puts).toBe(1);
  await rate.fill('8');
  await rate.press('Enter');
  release();

  await expect.poll(() => assumptionWrites(api)).toHaveLength(2);
  expect(assumptionWrites(api)).toEqual([
    { ...stored, monthlyIncomeMinor: '300000' },
    { ...stored, investmentReturn: '8' },
  ]);
  await expect(income).toHaveAccessibleDescription(new RegExp(escaped(messageFor('internalError'))));
  await expect(income).toHaveAttribute('aria-invalid', 'true');
  await expect(income).toHaveValue('3000');
  await expect(rate).toHaveValue('8');
  await expect(rate).not.toHaveAttribute('aria-invalid', 'true');
});

test('a change made while the forecast reads again after a save is saved too, with the first change', async ({ page }) => {
  const stored = { ...fixtureAssumptions(today), monthlyIncomeMinor: '250000' };
  const handlers = forecastApi({ today, assumptions: stored }).handlers;
  const read = handlers['GET /api/forecast'];
  const write = handlers['PUT /api/forecast/assumptions'];
  let release: () => void = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  let saved = false;
  let heldReads = 0;
  const api = await mockApi(page, {
    ...handlers,
    'PUT /api/forecast/assumptions': (request: MockRequest) => {
      saved = true;
      return write === undefined ? ok(null) : write(request);
    },
    // The forecast's reread after the first save waits until the second change is made.
    'GET /api/forecast': async (request: MockRequest) => {
      if (saved) {
        heldReads += 1;
        await held;
      }
      return read === undefined ? ok(null) : read(request);
    },
  });
  await page.goto('/forecast');

  const assumptions = section(page, 'Assumptions');
  const income = assumptions.getByRole('textbox', { name: 'Monthly income' });
  const rate = assumptions.getByRole('textbox', { name: 'Investment return per year' });
  await expect(income).toHaveValue('2,500.00');
  await income.fill('3000');
  await income.press('Enter');
  await expect.poll(() => heldReads).toBeGreaterThan(0);
  await rate.fill('8');
  await rate.press('Enter');
  release();

  await expect.poll(() => assumptionWrites(api)).toHaveLength(2);
  expect(assumptionWrites(api)[1]).toEqual({ ...stored, monthlyIncomeMinor: '300000', investmentReturn: '8' });
  await expect(income).toHaveValue('3,000.00');
  await expect(rate).toHaveValue('8');
  await expect(rate).not.toHaveAttribute('aria-invalid', 'true');
  await expect(assumptions.getByText(messageFor('unknown'), { exact: true })).toHaveCount(0);
});

test('a failed save does not overwrite a later save of the same field that succeeded', async ({ page }) => {
  const stored = { ...fixtureAssumptions(today), monthlyIncomeMinor: '250000' };
  const handlers = forecastApi({ today, assumptions: stored }).handlers;
  const write = handlers['PUT /api/forecast/assumptions'];
  let release: () => void = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  let releaseLater: () => void = () => {};
  const heldLater = new Promise<void>((resolve) => {
    releaseLater = resolve;
  });
  let puts = 0;
  const api = await mockApi(page, {
    ...handlers,
    'PUT /api/forecast/assumptions': async (request: MockRequest) => {
      puts += 1;
      if (puts === 1) {
        await held;
        return { status: 500, json: { error: 'internalError' } };
      }
      await heldLater;
      return write === undefined ? ok(null) : write(request);
    },
  });
  await page.goto('/forecast');

  const income = section(page, 'Assumptions').getByRole('textbox', { name: 'Monthly income' });
  await expect(income).toHaveValue('2,500.00');
  await income.fill('3000');
  await income.press('Enter');
  await expect.poll(() => puts).toBe(1);
  // Type again only once the field shows the pending value, as a person would; typing earlier races its re-render.
  await expect(income).toHaveValue('3,000.00');
  await income.fill('4000');
  await income.press('Enter');
  release();

  // The later save is sent only once the failed one settled; while it runs, the field keeps its value.
  await expect.poll(() => puts).toBe(2);
  await expect(income).toHaveValue('4,000.00');
  const saved = page.waitForResponse(
    (response) =>
      response.request().method() === 'PUT' && new URL(response.url()).pathname === '/api/forecast/assumptions' && response.ok(),
  );
  releaseLater();
  await saved;

  expect(assumptionWrites(api)).toHaveLength(2);
  expect(assumptionWrites(api)[1]).toEqual({ ...stored, monthlyIncomeMinor: '400000' });
  await expect(income).toHaveValue('4,000.00');
  await expect(income).not.toHaveAttribute('aria-invalid', 'true');
  await expect(income).toHaveAccessibleDescription(`Leave empty to use your average income, ${euros('210000')} a month.`);
});

test('leaving the field while its save runs still shows that save failing', async ({ page }) => {
  const stored = { ...fixtureAssumptions(today), monthlyIncomeMinor: '250000' };
  const handlers = forecastApi({ today, assumptions: stored }).handlers;
  let release: () => void = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  let puts = 0;
  await mockApi(page, {
    ...handlers,
    'PUT /api/forecast/assumptions': async () => {
      puts += 1;
      await held;
      return { status: 500, json: { error: 'internalError' } };
    },
  });
  await page.goto('/forecast');

  const income = section(page, 'Assumptions').getByRole('textbox', { name: 'Monthly income' });
  await expect(income).toHaveValue('2,500.00');
  await income.fill('3000');
  await income.press('Enter');
  await expect.poll(() => puts).toBe(1);
  // The field already shows the pending value, so leaving it changes nothing.
  await expect(income).toHaveValue('3,000.00');
  await income.press('Tab');
  release();

  await expect(income).toHaveAttribute('aria-invalid', 'true');
  await expect(income).toHaveValue('3000');
  expect(puts).toBe(1);
});

test('a basis choice saves over the forecast assumptions when their own read failed', async ({ page }) => {
  const api = await mockApi(page, {
    ...forecastApi({ today }).handlers,
    'GET /api/forecast/assumptions': () => ({ status: 500, json: { error: 'internalError' } }),
  });
  await page.goto('/forecast');

  const lastMonth = basisGroup(page).getByRole('radio', { name: 'Last month', exact: true });
  await expect(lastMonth).toBeVisible();
  await lastMonth.click();
  await expect.poll(() => assumptionWrites(api)).toEqual([{ ...fixtureAssumptions(today), spendingBasis: 'lastMonth' }]);
});

test('a new planned event checks its amount, is added in the forecast currency and the forecast reads again', async ({ page }) => {
  const reads = summaryReads(page);
  const api = await mockApi(page, forecastApi({ today }).handlers);
  await page.goto('/forecast');

  const events = section(page, 'Planned events');
  await expect(eventRows(page)).toHaveCount(2);
  await expect(eventRows(page).nth(0)).toContainText(`Alpha Employer Bonus${fullDay('2027-05-15')} · yearly+${euros('120000')}`);
  await expect(eventRows(page).nth(1)).toContainText(`Testgarage Car Service${fullDay('2027-02-10')}${euros('-65000')}`);

  await events.getByRole('button', { name: 'Add a planned event' }).click();
  const dialog = page.getByRole('dialog', { name: 'Add a planned event' });
  await expect(dialog.getByRole('radio', { name: 'Money out' })).toBeChecked();
  await expect(dialog.getByRole('radio', { name: 'Once' })).toBeChecked();
  await dialog.getByRole('textbox', { name: 'Name' }).fill('Testlottery Prize');
  await dialog.getByLabel('Date').fill('2027-03-01');
  const amount = dialog.getByRole('textbox', { name: 'Amount' });
  const add = dialog.getByRole('button', { name: 'Add event' });
  for (const [typed, message] of [
    ['0', 'Enter an amount above 0.'],
    ['-5', 'Enter an amount without a sign.'],
    ['-0', 'Enter an amount without a sign.'],
    ['\u22120', 'Enter an amount without a sign.'],
    ['-1000000000000000', 'Enter an amount without a sign.'],
    ['10000000000.01', `Enter at most ${euros('1000000000000')}.`],
  ] as const) {
    await amount.fill(typed);
    await add.click();
    await expect(dialog.getByText(message, { exact: true })).toBeVisible();
    await expect(amount).toHaveAttribute('aria-invalid', 'true');
  }
  expect(writesTo(api, 'POST', '/api/forecast/events')).toEqual([]);

  await amount.fill('250.00');
  await dialog.getByRole('radio', { name: 'Money in' }).click();
  await dialog.getByRole('radio', { name: 'Every year' }).click();
  const readsBefore = reads.length;
  await add.click();

  await expect(dialog).toHaveCount(0);
  expect(writesTo(api, 'POST', '/api/forecast/events').map(({ body }) => body)).toEqual([
    { name: 'Testlottery Prize', day: '2027-03-01', amountMinor: '25000', currency: 'EUR', repeat: 'yearly' },
  ]);
  await expect.poll(() => reads.length).toBeGreaterThan(readsBefore);
  await expect(eventRows(page)).toHaveCount(3);
  await expect(eventRows(page).nth(2)).toContainText(`Testlottery Prize${fullDay('2027-03-01')} · yearly+${euros('25000')}`);
});

test('a planned event edits only what changed, and a confirmed delete removes it and moves the focus to the section', async ({ page }) => {
  const reads = summaryReads(page);
  const api = await mockApi(page, forecastApi({ today }).handlers);
  await page.goto('/forecast');

  const row = section(page, 'Planned events').getByRole('button', { name: /^Testgarage Car Service/ });
  await row.click();
  const dialog = page.getByRole('dialog', { name: 'Edit planned event' });
  await expect(dialog.getByRole('textbox', { name: 'Name' })).toHaveValue('Testgarage Car Service');
  await expect(dialog.getByLabel('Date')).toHaveValue('2027-02-10');
  await expect(dialog.getByRole('textbox', { name: 'Amount' })).toHaveValue('650.00');
  await expect(dialog.getByRole('radio', { name: 'Money out' })).toBeChecked();
  await expect(dialog.getByRole('radio', { name: 'Once' })).toBeChecked();

  await dialog.getByRole('textbox', { name: 'Amount' }).fill('700');
  let readsBefore = reads.length;
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(dialog).toHaveCount(0);
  expect(writesTo(api, 'PATCH', /^\/api\/forecast\/events\//).map(({ body }) => body)).toEqual([{ amountMinor: '-70000' }]);
  await expect.poll(() => reads.length).toBeGreaterThan(readsBefore);
  await expect(eventRows(page).nth(1)).toContainText(euros('-70000'));
  await expect(row).toBeFocused();

  await row.click();
  await dialog.getByRole('button', { name: 'Delete event' }).click();
  const confirm = page.getByRole('alertdialog', { name: 'Delete Testgarage Car Service?' });
  await expect(confirm.getByText('It leaves the forecast.', { exact: true })).toBeVisible();
  expect(writesTo(api, 'DELETE', /^\/api\/forecast\/events\//)).toEqual([]);
  readsBefore = reads.length;
  await confirm.getByRole('button', { name: 'Delete', exact: true }).click();

  await expect(confirm).toHaveCount(0);
  await expect(dialog).toHaveCount(0);
  expect(writesTo(api, 'DELETE', /^\/api\/forecast\/events\//)).toHaveLength(1);
  await expect.poll(() => reads.length).toBeGreaterThan(readsBefore);
  await expect(eventRows(page)).toHaveCount(1);
  await expect(section(page, 'Planned events').getByRole('heading', { name: 'Planned events' })).toBeFocused();
});

test('a failed delete says why, and the confirmation opens again without it', async ({ page }) => {
  await mockApi(page, {
    ...forecastApi({ today }).handlers,
    'DELETE /api/forecast/events/:id': () => ({ status: 500, json: { error: 'internalError' } }),
  });
  await page.goto('/forecast');

  await section(page, 'Planned events')
    .getByRole('button', { name: /^Testgarage Car Service/ })
    .click();
  const dialog = page.getByRole('dialog', { name: 'Edit planned event' });
  await dialog.getByRole('button', { name: 'Delete event' }).click();
  const confirm = page.getByRole('alertdialog', { name: 'Delete Testgarage Car Service?' });
  await confirm.getByRole('button', { name: 'Delete', exact: true }).click();
  const failure = confirm.getByText(messageFor('internalError'), { exact: true });
  await expect(failure).toBeVisible();

  await confirm.getByRole('button', { name: 'Cancel' }).click();
  await expect(confirm).toHaveCount(0);
  await dialog.getByRole('button', { name: 'Delete event' }).click();
  await expect(confirm.getByText('It leaves the forecast.', { exact: true })).toBeVisible();
  await expect(failure).toHaveCount(0);
});

test('a delete that fails after its confirmation was closed shows nothing when it opens again', async ({ page }) => {
  let release: () => void = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  let deletes = 0;
  let answered = false;
  await mockApi(page, {
    ...forecastApi({ today }).handlers,
    'DELETE /api/forecast/events/:id': async () => {
      deletes += 1;
      await held;
      answered = true;
      return { status: 500, json: { error: 'internalError' } };
    },
  });
  await page.goto('/forecast');

  await section(page, 'Planned events')
    .getByRole('button', { name: /^Testgarage Car Service/ })
    .click();
  const dialog = page.getByRole('dialog', { name: 'Edit planned event' });
  await dialog.getByRole('button', { name: 'Delete event' }).click();
  const confirm = page.getByRole('alertdialog', { name: 'Delete Testgarage Car Service?' });
  await confirm.getByRole('button', { name: 'Delete', exact: true }).click();
  await expect.poll(() => deletes).toBe(1);
  await confirm.getByRole('button', { name: 'Cancel' }).click();
  await expect(confirm).toHaveCount(0);
  release();
  await expect.poll(() => answered).toBe(true);
  // The failure reaches the page after its answer.
  await page.waitForTimeout(500);

  await dialog.getByRole('button', { name: 'Delete event' }).click();
  await expect(confirm.getByText('It leaves the forecast.', { exact: true })).toBeVisible();
  await expect(confirm.getByText(messageFor('internalError'), { exact: true })).toHaveCount(0);
});

test('a yearly event shows its next day, on 28 February in years without the 29th, and a once event before today says Past', async ({
  page,
}) => {
  const [bonus, carService] = fixturePlannedEvents(today);
  if (bonus === undefined || carService === undefined) throw new Error('The fixture has two planned events.');
  const events = [
    { ...bonus, day: '2024-02-29' },
    { ...bonus, id: '7c6d5e4f-3a2b-4c1d-8e9f-0a1b2c3d4e5f', name: 'Alpha Club Fee', day: '2025-12-20', amountMinor: '-9000' },
    { ...carService, day: '2026-11-02' },
  ];
  await mockApi(page, forecastApi({ today, events }).handlers);
  await page.goto('/forecast');

  await expect(eventRows(page)).toHaveCount(3);
  await expect(eventRows(page).nth(0)).toContainText(`Alpha Employer Bonus${fullDay('2027-02-28')} · yearly+`);
  await expect(eventRows(page).nth(1)).toContainText(`Alpha Club Fee${fullDay('2026-12-20')} · yearly${euros('-9000')}`);
  await expect(eventRows(page).nth(2)).toContainText(`Testgarage Car Service${fullDay('2026-11-02')} · Past${euros('-65000')}`);
});

test('the event limit shows its message in the dialog', async ({ page }) => {
  await mockApi(page, {
    ...forecastApi({ today }).handlers,
    'POST /api/forecast/events': () => ({ status: 409, json: { error: 'eventLimitReached' } }),
  });
  await page.goto('/forecast');

  await section(page, 'Planned events').getByRole('button', { name: 'Add a planned event' }).click();
  const dialog = page.getByRole('dialog', { name: 'Add a planned event' });
  await dialog.getByRole('textbox', { name: 'Name' }).fill('Testlottery Prize');
  await dialog.getByLabel('Date').fill('2027-03-01');
  await dialog.getByRole('textbox', { name: 'Amount' }).fill('250');
  await dialog.getByRole('button', { name: 'Add event' }).click();

  await expect(dialog.getByText('You can plan up to 200 events. Delete one to add another.', { exact: true })).toBeVisible();
  await expect(dialog).toBeVisible();
});

test('trend accounts the forecast cannot read leave out the spending basis, and events take the first checking account currency', async ({
  page,
}) => {
  const forecastReads: string[] = [];
  page.on('request', (request) => {
    const { pathname } = new URL(request.url());
    if (request.method() === 'GET' && ['/api/forecast', '/api/forecast/days', '/api/forecast/upcoming'].includes(pathname)) {
      forecastReads.push(pathname);
    }
  });
  // The first owned checking account keeps its francs; the trend sums a share the user only views.
  const loginGroup = fixtureLoginGroup();
  const overview: OverviewResponse = {
    ...fixtureOverview,
    banks: [
      {
        ...loginGroup,
        items: loginGroup.items.map((item, index) => (index === 0 && item.kind === 'account' ? { ...item, currency: 'CHF' } : item)),
      },
      fixtureCodeGroup,
    ],
  };
  const viewed = fixtureSharedGroup.items[0]?.id ?? '';
  const defaultRead = defaultMockApi['GET /api/preferences/views/:page'];
  const api = await mockApi(page, {
    ...forecastApi({ today }).handlers,
    'GET /api/overview': () => ok(overview),
    'GET /api/preferences/views/:page': (request: MockRequest) =>
      request.params.page === 'dashboard'
        ? ok({ options: dashboardOptions({ trendAccounts: [viewed] }), defaultLayout: fixtureDefaultLayouts.dashboard })
        : (defaultRead?.(request) ?? ok(null)),
  });
  await page.goto('/forecast');

  await expect(main(page).getByRole('heading', { name: 'No forecast for these accounts', level: 2 })).toBeVisible();
  await expect(panel(page).getByRole('heading', { level: 2 })).toHaveText(['Layout', 'Horizon', 'Assumptions', 'Planned events']);
  // Without a forecast there are no cards to arrange.
  await expect(section(page, 'Layout').getByRole('button', { name: 'Edit layout' })).toHaveAttribute('aria-disabled', 'true');
  await expect(section(page, 'Spending basis')).toHaveCount(0);
  await expect(section(page, 'Assumptions').getByRole('textbox', { name: 'Monthly income' })).toBeVisible();

  await section(page, 'Planned events').getByRole('button', { name: 'Add a planned event' }).click();
  const dialog = page.getByRole('dialog', { name: 'Add a planned event' });
  await dialog.getByRole('textbox', { name: 'Name' }).fill('Testlottery Prize');
  await dialog.getByLabel('Date').fill('2027-03-01');
  await dialog.getByRole('textbox', { name: 'Amount' }).fill('250');
  await dialog.getByRole('button', { name: 'Add event' }).click();
  await expect(dialog).toHaveCount(0);

  expect(writesTo(api, 'POST', '/api/forecast/events').map(({ body }) => (body as { currency: string }).currency)).toEqual(['CHF']);
  expect(forecastReads).toEqual([]);
});

test('hidden amounts mask the basis figures, the income hint and the event amounts while the sections show', async ({ page }) => {
  await mockApi(page, {
    ...forecastApi({ today }).handlers,
    'GET /api/auth/me': () => ok({ ...fixtureMe, preferences: { ...fixtureMe.preferences, hideAmounts: true } }),
  });
  await page.goto('/forecast');

  const basis = section(page, 'Spending basis');
  await expect(basis.getByRole('heading', { name: 'Spending basis' })).toBeVisible();
  await expect(basisGroup(page).getByRole('radio', { name: 'Last month', exact: true })).toHaveAccessibleDescription('•••• per month');
  await expect(basis).not.toContainText('€');

  const income = section(page, 'Assumptions').getByRole('textbox', { name: 'Monthly income' });
  await expect(income).toHaveAccessibleDescription('Leave empty to use your average income, •••• a month.');
  await expect(income).toHaveAttribute('placeholder', '••••');

  const events = section(page, 'Planned events');
  await expect(events.getByRole('heading', { name: 'Planned events' })).toBeVisible();
  await expect(eventRows(page)).toHaveCount(2);
  await expect(eventRows(page).nth(0)).toContainText('Alpha Employer Bonus');
  await expect(eventRows(page).nth(0)).toContainText('••••');
  await expect(events).not.toContainText('€');
});
