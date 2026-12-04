import type { Segment } from 'lib-fints';
import type { DepotStatement } from './types';

export const fakeDepot = { depotKey: 'fixture-depot', depotNumber: '0000000045' } as const;

export const depotScenarios = [
  'depot',
  'depot-pages',
  'depot-repeated-mark',
  'depot-sepa',
  'depot-wrong-account',
  'depot-total',
  'depot-frame',
  'depot-empty',
  'depot-tan',
  'depot-no-order',
  'depot-unsupported',
] as const;

export type DepotScenario = (typeof depotScenarios)[number];

export type DepotOrder = Segment & {
  depot?: { accountNumber?: string; subAccountId?: string; bank?: { bankId?: string } };
  currency?: unknown;
  priceQuality?: unknown;
  maxEntries?: unknown;
  continuationMark?: string;
};

export interface DepotAnswer {
  readonly request: 'HKWPD' | 'HKWPD:next';
  readonly segments: readonly string[];
}

export const fakeDepotStatement: DepotStatement = {
  statementDate: '2026-01-31',
  holdings: [
    {
      isin: 'DE0005190003',
      wkn: '519000',
      name: 'BAYERISCHE MOTOREN WERKE AG STAMMAKTIEN EO 1',
      quantity: '50',
      quantityKind: 'units',
      price: { kind: 'amount', value: '89.5', currency: 'EUR' },
      priceDate: '2026-01-30',
      value: { amountMinor: 447500n, currency: 'EUR' },
      acquisitionPrice: { value: '81.25', currency: 'EUR' },
    },
    {
      isin: 'DE0001102580',
      wkn: '110258',
      name: 'BUNDESREP.DEUTSCHLAND ANL.V.2021',
      quantity: '10000',
      quantityKind: 'nominal',
      price: { kind: 'percent', value: '98.5' },
      priceDate: '2026-01-30',
      value: { amountMinor: 985000n, currency: 'EUR' },
    },
  ],
  total: { amountMinor: 1432500n, currency: 'EUR' },
};

const bankId = '50010517';
const nextPage = 'PAGE+2';
const binary = (value: string) => `@${value.length}@${value}`;

function fixtureAssert(condition: unknown): asserts condition {
  if (!condition) throw new Error('Unexpected ING depot fixture request');
}

export function isDepotScenario(scenario: string): scenario is DepotScenario {
  return depotScenarios.some((candidate) => candidate === scenario);
}

export function depotUserParameter(segmentNumber: number, userId: string, name: string, orders: readonly string[]): string {
  const permissions = orders.map((order) => `${order}:1`).join('+');
  return `HIUPD:${segmentNumber}:6+${fakeDepot.depotNumber}::280:${bankId}++${userId}+30+EUR+${name}++++${permissions}`;
}

export function depotOrders(scenario: DepotScenario): readonly string[] {
  return scenario === 'depot-unsupported' ? [] : ['HKWPD'];
}

export function depotPinTanOrder(scenario: DepotScenario): string {
  return `:HKWPD:${scenario === 'depot-tan' ? 'J' : 'N'}`;
}

export function depotBankParameters(scenario: DepotScenario, segmentNumber: number): readonly string[] {
  return scenario === 'depot-no-order' ? [] : [`HIWPDS:${segmentNumber}:6+1+1+0`];
}

function general(scenario: DepotScenario, page: string, canary: string): readonly string[] {
  const depot = scenario === 'depot-wrong-account' ? '0000000046' : fakeDepot.depotNumber;
  return [
    ':16R:GENL',
    `:28E:${page}`,
    `:20C::SEME//${canary}`,
    ':23G:NEWM',
    ':98C::PREP//20260201101500',
    ':98A::STAT//20260131',
    ':22F::STTY//CUST',
    `:97A::SAFE//${bankId}/${depot}`,
    `:17B::ACTI//${scenario === 'depot-empty' ? 'N' : 'Y'}`,
    ':16S:GENL',
  ];
}

const share: readonly string[] = [
  ':16R:FIN',
  ':35B:ISIN DE0005190003',
  '/DE/519000',
  'BAYERISCHE MOTOREN WERKE AG',
  'STAMMAKTIEN EO 1',
  ':90B::MRKT//ACTU/EUR89,50',
  ':94B::PRIC//LMAR/XETR',
  ':98A::PRIC//20260130',
  ':93B::AGGR//UNIT/50,',
  ':16R:SUBBAL',
  ':93C::TAVI//UNIT/AVAI/50,',
  ':16S:SUBBAL',
  ':19A::HOLD//EUR4475,00',
  ':70E::HOLD//1STK',
  '2081,25+EUR',
  ':16S:FIN',
];

function bond(scenario: DepotScenario): readonly string[] {
  return [
    ':16R:FIN',
    ':35B:ISIN DE0001102580',
    '/DE/110258',
    'BUNDESREP.DEUTSCHLAND ANL.V.2021',
    ':90A::MRKT//PRCT/98,5',
    ':98C::PRIC//20260130173000',
    ':93B::AGGR//FAMT/10000,',
    ':19A::HOLD//EUR9850,',
    ...(scenario === 'depot-frame' ? [] : [':16S:FIN']),
  ];
}

function additional(scenario: DepotScenario): readonly string[] {
  return [':16R:ADDINFO', `:19A::HOLP//EUR${scenario === 'depot-total' ? '14325,01' : '14325,00'}`, ':16S:ADDINFO'];
}

function message(lines: readonly string[]): string {
  return ['', ...lines, ''].join('\r\n');
}

function statementText(scenario: DepotScenario, part: 'only' | 'first' | 'second', canary: string): string {
  if (scenario === 'depot-empty') return message(general(scenario, '1/ONLY', canary));
  if (part === 'first') return message([...general(scenario, '1/MORE', canary), ...share]);
  if (part === 'second') return message([...general(scenario, '2/LAST', canary), ...bond(scenario), ...additional(scenario)]);
  return message([...general(scenario, '1/ONLY', canary), ...share, ...bond(scenario), ...additional(scenario)]);
}

export function fakeDepotAnswer(scenario: DepotScenario, order: DepotOrder, canary: string): DepotAnswer {
  const { depot, continuationMark } = order;
  fixtureAssert(depot?.accountNumber?.padStart(10, '0') === fakeDepot.depotNumber && depot.bank?.bankId === bankId);
  fixtureAssert(depot.subAccountId === undefined && order.currency === undefined);
  fixtureAssert(order.priceQuality === undefined && order.maxEntries === undefined);
  const paged = scenario === 'depot-pages' || scenario === 'depot-repeated-mark';
  fixtureAssert(continuationMark === undefined || (paged && continuationMark === nextPage));
  const continued = continuationMark !== undefined;
  const ref = order.header.segNr;
  const part = paged ? (continued ? 'second' : 'first') : 'only';
  const marked = part === 'first' || scenario === 'depot-repeated-mark';
  const feedback = marked ? '3040::More:PAGE?+2' : '0020::Executed';
  return {
    request: continued ? 'HKWPD:next' : 'HKWPD',
    segments: [
      'HIRMG:2:2+0010::Received',
      `HIRMS:3:2:${ref}+${feedback}`,
      `HIWPD:4:6:${ref}+${binary(statementText(scenario, part, canary))}`,
    ],
  };
}
