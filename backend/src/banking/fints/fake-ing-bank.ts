import type { FinTSTransport, Segment } from 'lib-fints';
import { Message } from 'lib-fints';
import { daysBefore } from './checks';
import {
  type DepotOrder,
  type DepotScenario,
  depotBankParameters,
  depotOrders,
  depotPinTanOrder,
  depotUserParameter,
  fakeDepotAnswer,
  isDepotScenario,
} from './fake-ing-depot';
import { ingCamtFormat } from './ing-statements';
import type { ReadWindow } from './types';

export { fakeDepot, fakeDepotStatement } from './fake-ing-depot';

export const fakeIng = {
  accountKey: 'ing-giro-fixture',
  iban: 'DE57500105170000000042',
  productId: 'SYNTHETIC-ING-PRODUCT',
  userId: 'synthetic-ing-customer',
  pin: 'SYNTHETIC_WIRE_SECRET',
};
export const fakeExtraAccounts = {
  listed: { accountKey: 'ing-extra-a-fixture', iban: 'DE30500105170000000043' },
  discovered: { accountKey: 'ing-extra-b-fixture', iban: 'DE03500105170000000044' },
  depot: { accountKey: 'ing-depot-fixture', iban: 'DE73500105170000000045' },
};
export const fakeWindow = { accountKey: fakeIng.accountKey, from: '2026-01-01', to: '2026-01-31' };
export const lastDayWindow = { ...fakeWindow, from: fakeWindow.to };
export const fakeNow = () => new Date('2026-02-01T12:34:56.000Z');
export const privateCanary = 'SYNTHETIC_PRIVATE_WIRE';
export const foreignCurrency = 'XTS';
export const otherBankCode = '12345678';
export const fakePending = {
  amountMinor: -500n,
  currency: 'EUR',
  bookingDate: '2026-02-01',
  valueDate: '2026-02-02',
  description: 'Fixture pending',
} as const;
const endpoint = 'https://fints.ing.de/fints/';
const bankId = '50010517';
const national = `0000000042::280:${bankId}`;
const systemId = 'FAKE-ING-SYSTEM';
const escapeField = (text: string) => text.replace(/[?:+@']/g, '?$&');
const businessOrders = ['HKSPA', 'HKKAZ', 'HKCAZ', 'HKSAL', 'HKTAB', 'HKWPD'];
const binary = (value: string) => `@${value.length}@${value}`;

export type IngScenario =
  | 'initial'
  | 'repeat'
  | 'empty'
  | 'empty-period'
  | 'empty-period-booking'
  | 'empty-period-continued'
  | 'empty-period-balance'
  | 'challenge'
  | 'interrupted'
  | 'malformed'
  | 'rejected'
  | 'init-rejected'
  | 'login-refusal-undecodable'
  | 'init-garbage'
  | 'statement-undecodable'
  | 'login-rejected-with-zero-system-id'
  | 'init-rejected-with-zero-system-id'
  | 'uncorrelated-message-refusal'
  | 'missing'
  | 'repeated-mark'
  | 'uncorrelated'
  | 'unclosed'
  | 'unclear-empty'
  | 'bad-amount'
  | 'bad-booking-date'
  | 'wrong-account'
  | 'wrong-balance'
  | 'stale-balance'
  | 'redirect-bpd'
  | 'early-close'
  | 'duplicate-report'
  | 'uncorrelated-auth'
  | 'wrong-message-ref'
  | 'literal-message-ref'
  | 'unrequested-system-id'
  | 'wrong-system-ref'
  | 'sepa-refresh'
  | 'sepa-conflict'
  | 'sepa-iban-only'
  | 'sepa-iban-absent'
  | 'savings'
  | 'savings-without-orders'
  | 'fixed-deposit'
  | 'foreign-currency'
  | 'other-bank'
  | 'type-absent'
  | 'type-other'
  | 'type-absent-without-statements'
  | 'type-absent-without-balance'
  | 'type-absent-withdrawn'
  | 'checking-without-statements'
  | 'several-accounts'
  | 'no-pending'
  | 'pending-wrong-account'
  | 'pending-floor'
  | 'pending-sum'
  | 'pending-frame'
  | 'pending-bad-date';

type FakeScenario = IngScenario | DepotScenario;

const emptyPeriodAnswer = '3010::No entries';
const emptyPeriodFeedback: Partial<Record<FakeScenario, string>> = {
  'empty-period': emptyPeriodAnswer,
  'empty-period-booking': emptyPeriodAnswer,
  'empty-period-continued': `${emptyPeriodAnswer}+3040::More:PAGE?+2`,
};
const emptyStatementScenarios: readonly FakeScenario[] = ['empty', 'empty-period', 'empty-period-continued', 'empty-period-balance'];

type RequestHeader = Segment & { dialogId: string; msgNr: number };
type Order = Segment & { from: Date; to: Date; allAccounts: boolean; continuationMark?: string };
type MtBalance = readonly [amount: string, date: string];
type AccountOrder = Order & { account?: { accountNumber?: string; iban?: string } };
type FixtureAccount = { readonly iban: string; readonly purchase: number; readonly balance: string };

const giroFixture: FixtureAccount = { iban: fakeIng.iban, purchase: 1234, balance: '80,00' };
const severalAccounts: Readonly<Record<string, FixtureAccount>> = {
  '0000000042': giroFixture,
  '0000000043': { iban: fakeExtraAccounts.listed.iban, purchase: 500, balance: '43,00' },
  '0000000044': { iban: fakeExtraAccounts.discovered.iban, purchase: 750, balance: '44,00' },
};
const money = (minor: number) => (minor / 100).toFixed(2);

function requestedNumber(order: AccountOrder): string {
  const number = order.account?.accountNumber ?? order.account?.iban?.slice(-10);
  fixtureAssert(typeof number === 'string');
  return number.padStart(10, '0');
}

function reply(
  header: RequestHeader,
  segments: readonly string[],
  dialogId = header.dialogId === '0' ? 'INGFAKE-01' : header.dialogId,
  refMsg = `${dialogId}:${header.msgNr}`,
) {
  const body = `+300+${dialogId}+${header.msgNr}+${refMsg}'${segments.join("'")}'HNHBS:${segments.length + 2}:1+${header.msgNr}'`;
  const prefix = 'HNHBK:1:3+';
  return prefix + String(prefix.length + 12 + body.length).padStart(12, '0') + body;
}

function fixtureAssert(condition: unknown): asserts condition {
  if (!condition) throw new Error('Unexpected ING fixture request');
}

function nextSegmentNumber(segments: readonly string[]): number {
  const last = Number(segments.at(-1)?.split(':')[1]);
  fixtureAssert(Number.isInteger(last));
  return last + 1;
}

export function fakeIngBank(
  scenario: FakeScenario,
  format: 'mt940' | 'camt' = 'mt940',
  expectedWindow: ReadWindow = scenario === 'duplicate-report' ? lastDayWindow : fakeWindow,
) {
  const seen: string[] = [];
  const synchronizedIds: string[] = [];
  let synchronizationDialog = false;
  const statementId = format === 'mt940' ? 'HKKAZ' : 'HKCAZ';
  const ibanOnlyInDiscovery = scenario === 'sepa-iban-only' || scenario === 'sepa-iban-absent';
  const several = scenario === 'several-accounts';
  const depot = isDepotScenario(scenario) ? scenario : undefined;
  const depotSepa = depot === 'depot-sepa';
  const sepaRefresh = scenario === 'sepa-refresh' || scenario === 'sepa-conflict' || ibanOnlyInDiscovery || several;
  const fixtureAccount = (order: AccountOrder) => {
    if (!several) return { number: '0000000042', ...giroFixture };
    const number = requestedNumber(order);
    const account = severalAccounts[number];
    fixtureAssert(account);
    return { number, ...account };
  };
  const statement = format === 'mt940' ? 'HIKAZS:7:6+1+1+0+90:N:N' : `HICAZS:7:1+1+1+0+90:N:N:${escapeField(ingCamtFormat)}`;
  const sepaParameters = (nr: number) => `HISPAS:${nr}:3+1+1+0+J:N:N:N:0`;
  const typeAbsent = scenario.startsWith('type-absent');
  const accountTypes: Partial<Record<FakeScenario, string>> = {
    savings: '10',
    'savings-without-orders': '10',
    'fixed-deposit': '20',
    'type-other': '90',
  };
  const accountType = accountTypes[scenario] ?? (typeAbsent ? '' : '1');
  const permissions = (orders: readonly string[]) => orders.map((order) => `${order}:1`).join('+');
  const withoutStatements: readonly FakeScenario[] = [
    'type-absent-without-statements',
    'checking-without-statements',
    'savings-without-orders',
  ];
  const accountOrders = [
    ...(withoutStatements.includes(scenario) ? [] : [statementId]),
    ...(scenario === 'type-absent-without-balance' ? [] : ['HKSAL']),
  ];
  const giro = (orders: readonly string[]) =>
    `${scenario === 'other-bank' ? `0000000042::280:${otherBankCode}` : national}+${ibanOnlyInDiscovery ? '' : fakeIng.iban}+${fakeIng.userId}+${accountType}+${scenario === 'foreign-currency' ? foreignCurrency : 'EUR'}+${privateCanary}++++${permissions(orders)}`;
  const userParameters = (first: number) => [
    `HIUPA:${first}:4+${fakeIng.userId}+11+0`,
    `HIUPD:${first + 1}:6+0000000041::280:${bankId}+DE43500105170000000041+${fakeIng.userId}+1+EUR+Other fixture++++${statementId}:1+HKSAL:1`,
    `HIUPD:${first + 2}:6+${giro(accountOrders)}`,
    ...(several
      ? [
          `HIUPD:${first + 3}:6+0000000043::280:${bankId}+${fakeExtraAccounts.listed.iban}+${fakeIng.userId}+10+EUR+${privateCanary}++++${permissions(['HKKAZ', 'HKCAZ', 'HKSAL'])}`,
          `HIUPD:${first + 4}:6+0000000044::280:${bankId}++${fakeIng.userId}+10+EUR+${privateCanary}++++${permissions([statementId, 'HKSAL'])}`,
          depotUserParameter(first + 5, fakeIng.userId, privateCanary, ['HKWPD']),
        ]
      : []),
    ...(depot ? [depotUserParameter(first + 3, fakeIng.userId, privateCanary, depotOrders(depot))] : []),
  ];
  const parameters = (version: number, sepa: boolean) => [
    `HIBPA:4:3+${version}+280:${bankId}+Fixture ING+1+1+300`,
    `HIPINS:5:1+1+1+0+4:30:8:::${statementId}:N:HKSAL:N${sepa ? ':HKSPA:N' : ''}${depot ? depotPinTanOrder(depot) : ''}`,
    'HISALS:6:6+1+1+0',
    statement,
  ];
  const exchange: FinTSTransport = async (url, wire) => {
    fixtureAssert(url === endpoint);
    const request = Message.decode(wire);
    const header = request.findSegment<RequestHeader>('HNHBK');
    const version = request.findSegment<Segment & { bpdVersion: number; updVersion: number; productId: string }>('HKVVB');
    const identity = request.findSegment<Segment & { customerId: string; systemId: string }>('HKIDN');
    const signed = request.findSegment<Segment & { customSignature?: { pin: string; tan?: string } }>('HNSHA');
    fixtureAssert(header && signed?.customSignature?.pin === fakeIng.pin && !signed.customSignature.tan);
    fixtureAssert(!request.findSegment('HKTAN'));
    const received = 'HIRMG:2:2+0010::Received';
    const businessOrder = request.segments.find((segment) => businessOrders.includes(segment.header.segId));
    const abort = (order: Segment) => {
      seen.push(order.header.segId);
      return reply({ ...header, msgNr: 9999 }, ['HIRMG:2:2+9800::Dialog abgebrochen+9120::Nicht erwartet'], header.dialogId);
    };
    if (identity) {
      const startReference = scenario === 'literal-message-ref' ? `0:${header.msgNr}` : undefined;
      const synchronization = request.findSegment('HKSYN');
      seen.push(synchronization ? 'HKSYN' : 'HKIDN');
      synchronizationDialog = !!synchronization;
      fixtureAssert(version?.productId === fakeIng.productId && identity.customerId === fakeIng.userId);
      if (synchronization && businessOrder) return abort(businessOrder);
      if (scenario === 'init-rejected') return reply(header, [`HIRMG:2:2+9800::Stopped+9010::${privateCanary}`], '0');
      if (scenario === 'login-refusal-undecodable') {
        fixtureAssert(synchronization);
        return reply(header, [`HIRMG:2:2:${synchronization.header.segNr}+9942::${privateCanary}`, 'HIBPA:3:3+7'], '0');
      }
      if (scenario === 'login-rejected-with-zero-system-id' || scenario === 'init-rejected-with-zero-system-id') {
        fixtureAssert(synchronization);
        const ref = synchronization.header.segNr;
        return reply(
          header,
          [
            `HIRMG:2:2:${ref}+${scenario === 'login-rejected-with-zero-system-id' ? '9942' : '9010'}::${privateCanary}`,
            `HISYN:3:4:${ref}+0`,
          ],
          '0',
        );
      }
      if (scenario === 'uncorrelated-message-refusal') return reply(header, [`HIRMG:2:2:777+9942::${privateCanary}`], '0');
      if (version.bpdVersion > 0 && version.updVersion > 0) {
        fixtureAssert(identity.systemId === systemId && !synchronization);
        if (scenario === 'init-garbage') return privateCanary;
        const preceding = [
          'HIRMG:2:2+0020::Accepted+3920::One step:999',
          ...(scenario === 'unrequested-system-id' ? ['HISYN:3:4+UNREQUESTED-FIXTURE-ID'] : []),
          ...(sepaRefresh && version.bpdVersion === 7 ? [...parameters(8, true), sepaParameters(8)] : []),
        ];
        return reply(
          header,
          [
            ...preceding,
            ...(sepaRefresh ? userParameters(nextSegmentNumber(preceding)) : []),
            ...(scenario === 'type-absent-withdrawn' ? [`HIUPA:3:4+${fakeIng.userId}+12+0`, `HIUPD:4:6+${giro([statementId])}`] : []),
          ],
          undefined,
          startReference,
        );
      }
      synchronizedIds.push(identity.systemId);
      const synchronizedUser = userParameters(8);
      const afterUser = 8 + synchronizedUser.length;
      return reply(
        header,
        [
          'HIRMG:2:2+0020::Accepted+3920::One step:999',
          ...(identity.systemId === '0' ? [`HISYN:3:4${scenario === 'wrong-system-ref' ? ':777' : ''}+${systemId}`] : []),
          ...parameters(7, sepaRefresh || depotSepa),
          ...synchronizedUser,
          `HIKIM:${afterUser}:2+Private+${privateCanary}`,
          ...(sepaRefresh || depotSepa ? [sepaParameters(afterUser + 1)] : []),
          ...(depot ? depotBankParameters(depot, afterUser + (depotSepa ? 2 : 1)) : []),
          ...(scenario === 'redirect-bpd' ? [`HIKOM:${afterUser + 1}:4+280:50010517+1+3:https?:?/?/synthetic.invalid`] : []),
        ],
        undefined,
        startReference,
      );
    }
    if (businessOrder && synchronizationDialog) return abort(businessOrder);
    const sepa = request.findSegment('HKSPA');
    if (sepa) {
      seen.push('HKSPA');
      fixtureAssert((sepaRefresh || depotSepa) && (!several || seen.filter((request) => request === 'HKSPA').length === 1));
      const account = scenario === 'sepa-conflict' ? 'DE84500105170000000041' : fakeIng.iban;
      const otherRow = `J:DE43500105170000000041:INGDDEFFXXX:0000000041::280:${bankId}`;
      const severalRows = [
        otherRow,
        `J:${fakeIng.iban}:INGDDEFFXXX:${national}`,
        `J:${fakeExtraAccounts.listed.iban}:INGDDEFFXXX:0000000043::280:${bankId}`,
        `J:${fakeExtraAccounts.discovered.iban}:INGDDEFFXXX:0000000044::280:${bankId}`,
      ];
      const listed = several ? severalRows.join('+') : scenario === 'sepa-iban-absent' ? otherRow : `J:${account}:INGDDEFFXXX:${national}`;
      return reply(header, [received, `HIRMS:3:2:${sepa.header.segNr}+0020::Executed`, `HISPA:4:3:${sepa.header.segNr}+${listed}`]);
    }
    if (request.findSegment('HKEND')) {
      seen.push('HKEND');
      return reply(header, [scenario === 'unclosed' ? 'HIRMG:2:2+0010::Received' : 'HIRMG:2:2+0100::Ended']);
    }
    const depotOrder = request.findSegment<DepotOrder>('HKWPD');
    if (depotOrder) {
      fixtureAssert(depot);
      const answer = fakeDepotAnswer(depot, depotOrder, privateCanary);
      seen.push(answer.request);
      return reply(header, answer.segments);
    }
    const balance = request.findSegment<AccountOrder>('HKSAL');
    if (balance) {
      seen.push('HKSAL');
      fixtureAssert(balance.allAccounts === false);
      const target = fixtureAccount(balance);
      const id = scenario === 'wrong-balance' ? `0000000041::280:${bankId}` : `${target.number}::280:${bankId}`;
      const date = scenario === 'stale-balance' ? '20260130' : '20260201';
      return reply(header, [
        received,
        `HIRMS:3:2:${balance.header.segNr}+${scenario === 'empty-period-balance' ? `0020::Executed+${emptyPeriodAnswer}` : '0020::Executed'}`,
        `HISAL:4:6:${balance.header.segNr}+${id}+Fixture+EUR+C:${target.balance}:EUR:${date}+C:999,99:EUR:${date}`,
      ]);
    }
    const order = request.findSegment<AccountOrder>(statementId);
    fixtureAssert(
      order &&
        order.allAccounts === false &&
        order.from.toISOString().slice(0, 10) === expectedWindow.from &&
        order.to.toISOString().slice(0, 10) === expectedWindow.to,
    );
    const continued = order.continuationMark !== undefined;
    seen.push(continued ? `${statementId}:next` : statementId);
    fixtureAssert(!continued || order.continuationMark === 'PAGE+2');
    const ref = order.header.segNr;
    if (scenario === 'statement-undecodable') {
      const payload = format === 'mt940' ? `HIKAZ:4:6:${ref}+` : `HICAZ:4:1:${ref}+`;
      return reply(header, [received, `HIRMS:3:2:${ref}+0020::Executed`, payload]);
    }
    if (continued && scenario === 'challenge') return reply(header, [received, `HIRMS:3:2:${ref}+3955::${privateCanary}`]);
    if (continued && scenario === 'rejected') return reply(header, [received, `HIRMS:3:2:${ref}+9942::${privateCanary}`]);
    if (continued && scenario === 'uncorrelated-auth') return reply(header, [received, `HIRMS:3:2:777+9942::${privateCanary}`]);
    if (continued && scenario === 'interrupted') throw new Error(privateCanary);
    if (continued && scenario === 'missing') return reply(header, [received, `HIRMS:3:2:${ref}+0020::Executed`]);
    if (scenario === 'unclear-empty') return reply(header, [received, `HIRMS:3:2:${ref}+3010::Invalid fixture reference`]);
    if (scenario === 'duplicate-report') {
      fixtureAssert(format === 'mt940');
      const report = [
        ':20:One-day report',
        `:25:${bankId}/0000000042`,
        ':28C:00001/1',
        ':60F:C260131EUR100,00',
        ':61:2601310131D12,34NMSCNONREF',
        ':61:2601310131C12,34NMSCNONREF',
        ':62F:C260131EUR100,00',
        '-',
        '',
      ].join('\r\n');
      return reply(header, [
        received,
        `HIRMS:3:2:${ref}+${continued ? '0020::Executed' : '3040::More:PAGE?+2'}`,
        `HIKAZ:4:6:${ref}+${binary(report)}`,
      ]);
    }
    const target = fixtureAccount(order);
    const purchaseMinor = target.purchase;
    const purchaseText = money(purchaseMinor);
    const empty = emptyStatementScenarios.includes(scenario);
    const last = empty || continued || scenario === 'empty-period-booking';
    const page = continued ? 2 : 1;
    const includeRefund = continued && scenario === 'repeat' && expectedWindow.to >= '2026-01-29';
    const twoPurchases = 10000 - 2 * purchaseMinor;
    const closingMinor = empty
      ? 10000
      : scenario === 'bad-amount'
        ? 10001
        : continued
          ? twoPurchases + (includeRefund ? 1 : 0)
          : 10000 - purchaseMinor;
    const closing = money(closingMinor);
    const opening = money(continued ? 10000 - purchaseMinor : 10000);
    const end = last ? (scenario === 'early-close' ? daysBefore(expectedWindow.to, 1) : expectedWindow.to) : '2026-01-06';
    const start = continued ? '2026-01-06' : daysBefore(expectedWindow.from, 1);
    const account = scenario === 'wrong-account' ? 'DE43500105170000000041' : target.iban;
    const bookingDay = scenario === 'bad-booking-date' ? '0230' : '0106';
    const purchase = [
      `:61:260107${bookingDay}D${purchaseText.replace('.', ',')}NMSCNONREF`,
      `/OCMT/EUR${purchaseText.replace('.', ',')}/`,
      ':86:106?00Kartenzahlung?20EREF+NOTPROVIDED',
      '?21SVWZ+Fixture shop',
      '?32Fixture merchant',
    ].join('\r\n');
    const refund = [':61:2601300129C0,01NMSCNONREF', ':86:166?00Gutschrift?20EREF+NOTPROVIDED', '?21SVWZ+Fixture refund'].join('\r\n');
    const shortDate = (date: string) => date.replaceAll('-', '').slice(2);
    const decimal = (value: string) => value.replace('.', ',');
    const nativeAccount = scenario === 'wrong-account' ? '50010517/0000000041' : `${bankId}/${target.number}`;
    const entries = empty ? [] : [purchase, ...(includeRefund ? [refund] : [])];
    const mtBalance = ([amount, date]: MtBalance) => `C${shortDate(date)}EUR${decimal(amount)}`;
    const report = (number: string, open: MtBalance, rows: readonly string[], close: MtBalance, final: boolean) => [
      ':20:Example archive',
      `:25:${nativeAccount}`,
      `:28C:${number}`,
      `:60${number.endsWith('/1') ? 'F' : 'M'}:${mtBalance(open)}`,
      ...rows,
      `:62${final ? 'F' : 'M'}:${mtBalance(close)}`,
      '-',
    ];
    const firstDayClosing: MtBalance = [money(twoPurchases), '2026-01-06'];
    const reports = includeRefund
      ? [
          ...report(`00001/${page}`, [opening, start], [purchase], firstDayClosing, true),
          '',
          ...report('00002/1', firstDayClosing, [refund], [closing, end], true),
        ]
      : report(`00001/${page}`, [opening, start], entries, [closing, end], last);
    const mt940 = ['', ...reports, ''].join('\r\n');
    const camtEntry = (row: string) => {
      const isRefund = row === refund;
      return (
        `<Ntry><Amt Ccy="EUR">${isRefund ? '0.01' : purchaseText}</Amt><CdtDbtInd>${isRefund ? 'CRDT' : 'DBIT'}</CdtDbtInd>` +
        `<Sts><Cd>BOOK</Cd></Sts><BookgDt><Dt>${isRefund ? '2026-01-29' : '2026-01-06'}</Dt></BookgDt>` +
        `<ValDt><Dt>${isRefund ? '2026-01-30' : '2026-01-07'}</Dt></ValDt>` +
        `<NtryDtls><TxDtls>${isRefund ? '' : '<RltdPties><Cdtr><Nm>Fixture merchant</Nm></Cdtr></RltdPties>'}` +
        `<RmtInf><Ustrd>${isRefund ? 'Fixture refund' : 'Fixture shop'}</Ustrd></RmtInf></TxDtls></NtryDtls></Ntry>`
      );
    };
    const booked = (type: string, amount: string, date: string) =>
      `<Bal><Tp><CdOrPrtry><Cd>${type}</Cd></CdOrPrtry></Tp><Amt Ccy="EUR">${amount}</Amt><CdtDbtInd>CRDT</CdtDbtInd><Dt><Dt>${date}</Dt></Dt></Bal>`;
    const camt =
      `<Document xmlns="${ingCamtFormat}"><BkToCstmrAcctRpt><GrpHdr><MsgId>ING-PAGE-${page}</MsgId>` +
      `<CreDtTm>2026-02-01T10:00:00+01:00</CreDtTm></GrpHdr><Rpt><Id>Archive/fixture</Id>` +
      `<RptPgntn><PgNb>${page}</PgNb><LastPgInd>${last}</LastPgInd></RptPgntn><ElctrncSeqNb>1</ElctrncSeqNb>` +
      `<Acct><Id><IBAN>${account}</IBAN></Id><Ccy>EUR</Ccy></Acct>${booked('OPBD', opening, start)}${booked('CLBD', closing, end)}` +
      `<TxsSummry><TtlNtries><NbOfNtries>${entries.length}</NbOfNtries></TtlNtries></TxsSummry>${entries.map(camtEntry).join('')}</Rpt></BkToCstmrAcctRpt></Document>`;
    const pendingElsewhere = scenario === 'pending-wrong-account';
    const pendingAmount = money(Number(-fakePending.amountMinor));
    const pendingValueDay = scenario === 'pending-bad-date' ? '260230' : shortDate(fakePending.valueDate);
    const mt942 = [
      '',
      ':20:Pending fixture',
      `:21:${privateCanary}`,
      `:25:${pendingElsewhere ? `${bankId}/0000000041` : nativeAccount}`,
      ':28C:0',
      `:34F:EUR${scenario === 'pending-floor' ? 'D10,00' : '0,'}`,
      ':13D:2602011200+0100',
      `:61:${pendingValueDay}${fakePending.bookingDate.slice(5).replace('-', '')}D${decimal(pendingAmount)}NMSCNONREF`,
      `:86:106?00Kartenzahlung?20SVWZ+${fakePending.description}`,
      ...(scenario === 'pending-floor' ? [] : [`:90D:1EUR${scenario === 'pending-sum' ? '6,00' : decimal(pendingAmount)}`, ':90C:0EUR0,']),
      ...(scenario === 'pending-frame' ? [] : ['-']),
      '',
    ].join('\r\n');
    const pendingDates =
      scenario === 'pending-bad-date'
        ? ''
        : `<BookgDt><Dt>${fakePending.bookingDate}</Dt></BookgDt><ValDt><Dt>${fakePending.valueDate}</Dt></ValDt>`;
    const pendingCamt =
      `<Document xmlns="${ingCamtFormat}"><BkToCstmrAcctRpt><GrpHdr><MsgId>${privateCanary}</MsgId>` +
      `<CreDtTm>2026-02-01T12:00:00+01:00</CreDtTm></GrpHdr><Rpt><Id>Pending/fixture</Id>` +
      `<Acct><Id><IBAN>${pendingElsewhere ? 'DE43500105170000000041' : account}</IBAN></Id><Ccy>EUR</Ccy></Acct>` +
      `<TxsSummry><TtlNtries><NbOfNtries>${scenario === 'pending-sum' ? 2 : 1}</NbOfNtries></TtlNtries></TxsSummry>` +
      `<Ntry><Amt Ccy="${fakePending.currency}">${pendingAmount}</Amt><CdtDbtInd>DBIT</CdtDbtInd>` +
      `<Sts><Cd>${scenario === 'pending-frame' ? 'BOOK' : 'PDNG'}</Cd></Sts>${pendingDates}` +
      `<NtryDtls><TxDtls><RmtInf><Ustrd>${fakePending.description}</Ustrd></RmtInf></TxDtls></NtryDtls></Ntry></Rpt></BkToCstmrAcctRpt></Document>`;
    const pendingPart = (part: string) => (last && scenario !== 'no-pending' ? `+${binary(part)}` : '');
    const payloadRef = scenario === 'uncorrelated' ? ref + 1 : ref;
    const malformed = continued && scenario === 'malformed';
    const payload =
      format === 'mt940'
        ? `HIKAZ:4:6:${payloadRef}+${binary(malformed ? mt940.replace(':60M:', ':67:') : mt940)}${pendingPart(mt942)}`
        : `HICAZ:4:1:${payloadRef}+${account}+${escapeField(ingCamtFormat)}+${binary(malformed ? camt.replace('<Cd>OPBD</Cd>', '<Cd>CLAV</Cd>') : camt)}${pendingPart(pendingCamt)}`;
    const orderAnswer = emptyPeriodFeedback[scenario] ?? (!last || scenario === 'repeated-mark' ? '3040::More:PAGE?+2' : '0020::Executed');
    return reply(
      header,
      [received, `HIRMS:3:2:${ref}+${orderAnswer}`, payload],
      undefined,
      continued && scenario === 'wrong-message-ref' ? `${header.dialogId}:${header.msgNr + 1}` : undefined,
    );
  };
  return { exchange, seen, synchronizedIds };
}
