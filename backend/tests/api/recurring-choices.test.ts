import { describe, expect, test } from 'bun:test';
import type { ApiServer } from '../fixtures/api-server';
import {
  type Booked,
  daysOf,
  type ForecastJson,
  forecastNow,
  forecastOf,
  monthly,
  person,
  seedBooked,
  seedCovered,
  upcomingOf,
} from '../fixtures/forecast-data';
import { type Member, seedBankAccount, seedLogin } from '../fixtures/net-worth-data';
import { sharedServer } from '../fixtures/shared-server';
import { databaseAvailable } from '../fixtures/test-database';

const months = ['2026-09', '2026-10', '2026-11'];

interface Saver {
  readonly member: Member;
  readonly checking: string;
}

/** What the forecast lists as monthly payments, as `<name> <day> <amount> <choice>`. */
function listed({ recurring }: ForecastJson): string[] {
  return recurring.map(({ name, dayOfMonth, amountMinor, choice }) => `${name} ${dayOfMonth} ${amountMinor} ${choice}`).sort();
}

/** How the rules change the cash over each full month. */
function monthChanges({ months: listedMonths }: ForecastJson): bigint[] {
  return listedMonths.slice(1).map(({ cashStartMinor, cashEndMinor }) => BigInt(cashEndMinor) - BigInt(cashStartMinor));
}

describe.skipIf(!databaseAvailable)('choices on monthly payments', () => {
  const shared = sharedServer({ clock: () => forecastNow });

  async function seedSaver(name: string, bookings: readonly Booked[]): Promise<Saver> {
    const server = shared();
    const member = await person(server, name);
    const loginId = await seedLogin(server.sql, member.userId, `${name}-login`);
    const checking = await seedBankAccount(server.sql, member.userId, { loginId, key: `${name}-checking`, kind: 'checking' });
    await seedCovered(server.sql, checking, '2026-09-01', 500_000n);
    await seedBooked(server, member.userId, checking, [...monthly(months, 27, 300_000n, 'Employer'), ...bookings]);
    return { member, checking };
  }

  async function idOf(server: ApiServer, { cookie }: Member, name: string): Promise<string> {
    const payment = (await forecastOf(server, cookie)).recurring.find((entry) => entry.name === name);
    if (payment === undefined) throw new Error(`no ${name}`);
    return payment.id;
  }

  async function choose(server: ApiServer, { cookie }: Member, id: string, body: unknown): Promise<string> {
    const response = await server.send('PUT', `/api/forecast/recurring/${id}`, body, cookie);
    return `${response.status} ${await response.text()}`.trim();
  }

  async function clear(server: ApiServer, { cookie }: Member, id: string): Promise<string> {
    const response = await fetch(`${server.base}/api/forecast/recurring/${id}`, {
      method: 'DELETE',
      headers: { cookie, origin: server.origin, 'content-type': 'application/json' },
    });
    return `${response.status} ${await response.text()}`.trim();
  }

  test('a dismissed payment stays listed, leaves the coming entries and the kinds of the booked days, and its amount goes back into the average until it is restored', async () => {
    const server = shared();
    const { member, checking } = await seedSaver('c-anna', monthly(months, 20, -2_500n, 'Old gym'));
    const bob = await person(server, 'c-anna-bob');
    await server.sql`insert into account_access (account_id, user_id, role) values (${checking}, ${bob.userId}, 'owner')`;
    const entriesNamed = async (month: string) =>
      (await daysOf(server, member.cookie, `?month=${month}`)).days
        .flatMap(({ entries }) => entries)
        .filter(({ name }) => name === 'Old gym')
        .map(({ day, kind }) => `${day} ${kind}`);
    const upcomingNames = async () => (await upcomingOf(server, member.cookie)).entries.map(({ name }) => name);
    const before = await forecastOf(server, member.cookie);
    expect(listed(before)).toEqual(['Employer 27 300000 null', 'Old gym 20 -2500 null']);
    expect(await upcomingNames()).toContain('Old gym');
    expect(await entriesNamed('2026-11')).toEqual(['2026-11-20 payment']);
    expect(await entriesNamed('2027-01')).toEqual(['2027-01-20 payment']);

    const id = await idOf(server, member, 'Old gym');
    expect(await choose(server, member, id, { choice: 'confirmed' })).toBe('204');
    expect(await choose(server, member, id, { choice: 'dismissed' })).toBe('204');
    const dismissed = await forecastOf(server, member.cookie);
    expect(listed(dismissed)).toEqual(['Employer 27 300000 null', 'Old gym 20 -2500 dismissed']);
    expect(await upcomingNames()).toEqual(Array(5).fill('Employer'));
    expect(await entriesNamed('2026-11')).toEqual(['2026-11-20 other']);
    expect(await entriesNamed('2027-01')).toEqual([]);
    expect(monthChanges(dismissed)).toEqual(monthChanges(before));
    expect(dismissed).toMatchObject({ bases: before.bases, incomeMinor: before.incomeMinor, spendingMinor: before.spendingMinor });
    expect(listed(await forecastOf(server, bob.cookie))).toEqual(listed(before));

    expect(await clear(server, member, id)).toBe('204');
    expect(await forecastOf(server, member.cookie)).toEqual(before);
    expect(await clear(server, member, id)).toBe('404 {"error":"notFound"}');
  });

  test('a confirmed payment stays while its amount or day changes, its run breaks or it skips a month, and goes after two empty complete months', async () => {
    const server = shared();
    const names = ['Dearer', 'Later', 'Two months', 'Twice', 'Skipped', 'Ended'];
    const pairs = names.flatMap((name) => [name, `${name} unconfirmed`]);
    const { member, checking } = await seedSaver(
      'c-bert',
      pairs.flatMap((name) => monthly(months, 5, -5_000n, name)),
    );
    for (const name of names) expect(await choose(server, member, await idOf(server, member, name), { choice: 'confirmed' })).toBe('204');
    expect(listed(await forecastOf(server, member.cookie))).toHaveLength(1 + pairs.length);

    const both = (name: string) => [name, `${name} unconfirmed`];
    const { sql } = server;
    const ofPayee = (name: string, month: string) =>
      sql`account_id = ${checking} and counterparty in ${sql(both(name))} and booking_date = ${`${month}-05`}`;
    await sql`update bookings set amount_minor = -7000 where ${ofPayee('Dearer', '2026-11')}`;
    await sql`update bookings set booking_date = '2026-11-19' where ${ofPayee('Later', '2026-11')}`;
    await sql`delete from bookings where ${ofPayee('Two months', '2026-09')}`;
    await sql`update bookings set booking_date = '2026-11-06' where ${ofPayee('Twice', '2026-10')}`;
    await sql`delete from bookings where ${ofPayee('Skipped', '2026-11')}`;
    for (const month of ['2026-10', '2026-11']) await sql`delete from bookings where ${ofPayee('Ended', month)}`;

    expect(listed(await forecastOf(server, member.cookie))).toEqual([
      'Dearer 5 -7000 confirmed',
      'Employer 27 300000 null',
      'Later 5 -5000 confirmed',
      'Skipped 5 -5000 confirmed',
      'Twice 5 -5000 confirmed',
      'Two months 5 -5000 confirmed',
    ]);
    const entriesOf = async (month: string) =>
      (await daysOf(server, member.cookie, `?month=${month}`)).days
        .flatMap(({ entries }) => entries)
        .filter(({ kind }) => kind === 'payment')
        .map(({ day, name, amountMinor }) => `${day.slice(8)} ${name} ${amountMinor}`);
    expect(await entriesOf('2027-01')).toEqual([
      '05 Dearer -7000',
      '05 Later -5000',
      '05 Skipped -5000',
      '05 Twice -5000',
      '05 Two months -5000',
    ]);
    expect(await entriesOf('2026-11')).toEqual([
      '05 Dearer -7000',
      '05 Twice -5000',
      '05 Two months -5000',
      '06 Twice -5000',
      '19 Later -5000',
    ]);
  });

  test('a payment that is not in the user’s list and a body without a choice are refused, and nothing is stored', async () => {
    const server = shared();
    const { member } = await seedSaver('c-cara', []);
    const other = await seedSaver('c-dora', []);
    const [own, foreign] = [await idOf(server, member, 'Employer'), await idOf(server, other.member, 'Employer')];
    expect(own).toMatch(/[a-f]/);
    for (const id of [foreign, '0123456789abcdef', own.toUpperCase(), own.slice(1), `${own}0`, 'not-an-id', '%00', '%F0']) {
      expect(`${id} ${await choose(server, member, id, { choice: 'dismissed' })}`).toBe(`${id} 404 {"error":"notFound"}`);
      expect(`${id} ${await clear(server, member, id)}`).toBe(`${id} 404 {"error":"notFound"}`);
    }
    for (const body of [{}, { choice: 'paused' }, { choice: null }, { choice: 'confirmed', userId: other.member.userId }, []])
      expect(await choose(server, member, own, body)).toBe('400 {"error":"invalidRequest"}');
    expect(await server.sql`select * from recurring_choices where user_id in ${server.sql([member.userId, other.member.userId])}`).toEqual(
      [],
    );
  });
});
