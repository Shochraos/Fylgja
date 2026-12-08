import { describe, expect, test } from 'bun:test';
import { privateCanary } from '../../src/banking/fints/fake-ing-bank';
import { type Mt535Result, type Mt535Rule, type Mt535Statement, parseMt535 } from '../../src/banking/fints/mt535-statement';

type Lines = readonly string[];
type Rejected = Extract<Mt535Result, { kind: 'rejected' }>;

const safe = ':97A::SAFE//50010517/9999999901';

function genl(page = '1/ONLY', safekeeping = safe, stat = ':98C::STAT//20260125221440'): Lines {
  return [
    ':16R:GENL',
    `:28E:${page}`,
    ':20C::SEME//NONREF',
    ':23G:NEWM',
    stat,
    ':22F::STTY//CUST',
    safekeeping,
    ':17B::ACTI//Y',
    ':16S:GENL',
  ];
}

const shareFin: Lines = [
  ':16R:FIN',
  ':35B:ISIN IE00B5BMR087',
  '/DE/A0YEDG',
  'ISHSVII-CORE S+P500 DLACC',
  ':90B::MRKT//ACTU/EUR627,17',
  ':94B::PRIC//LMAR/XGAT',
  ':98A::PRIC//20260123',
  ':93B::AGGR//UNIT/15,5',
  ':16R:SUBBAL',
  ':93C::TAVI//UNIT/AVAI/15,5',
  ':16S:SUBBAL',
  ':19A::HOLD//EUR9721,14',
  ':70E::HOLD//1STK',
  '2456,114666+EUR',
  ':16S:FIN',
];

const secondFin: Lines = [
  ':16R:FIN',
  ':35B:ISIN IE00B3WJKG14',
  '/DE/A142N1',
  'ISHSV-S+500INF.T.SECT.DLA',
  ':90B::MRKT//ACTU/EUR34,975',
  ':94B::PRIC//LMAR/XGAT',
  ':98A::PRIC//20260123',
  ':93B::AGGR//UNIT/85,',
  ':16R:SUBBAL',
  ':93C::TAVI//UNIT/AVAI/85,',
  ':16S:SUBBAL',
  ':19A::HOLD//EUR2972,88',
  ':70E::HOLD//1STK',
  '225,208135+EUR',
  ':16S:FIN',
];

const addinfo = (total = 'EUR12694,02'): Lines => [':16R:ADDINFO', `:19A::HOLP//${total}`, ':16S:ADDINFO'];

const ingLines: Lines = [...genl(), ...shareFin, ...secondFin, ...addinfo()];

const dkbLines: Lines = [
  ':16R:GENL',
  ':28E:1/ONLY',
  ':20C::SEME//NONREF',
  ':23G:NEWM',
  ':98C::PREP//20260110153747',
  ':98A::STAT//20260110',
  ':22F::STTY//CUST',
  ':97A::SAFE//12030000/0000000002',
  ':17B::ACTI//Y',
  ':16S:GENL',
  ':16R:FIN',
  ':35B:ISIN LU0950674332',
  '/DE/A1W3CQ',
  'UBS MSCI WORLD SOC.RES. NAMENS-ANTE',
  'ILE A ACC. USD O.N.',
  ':90B::MRKT//ACTU/EUR33,22',
  ':98C::PRIC//20260109210244',
  ':93B::AGGR//UNIT/652,',
  ':16R:SUBBAL',
  ':93C::TAVI//UNIT/AVAI/652,',
  ':16S:SUBBAL',
  ':19A::HOLD//EUR18669,64',
  ':70E::HOLD//1STK++++20220902',
  '221,2012438+EUR',
  ':16S:FIN',
  ':16R:ADDINFO',
  ':19A::HOLP//EUR18669,64',
  ':16S:ADDINFO',
];

const baaderLines: Lines = [
  ':16R:GENL',
  ':28E:1/ONLY',
  ':20C::SEME//NONREF',
  ':23G:NEWM',
  ':98A::PREP//20260108',
  ':98A::STAT//20260108',
  ':22F::STTY//CUST',
  ':97A::SAFE//70033100/0000000003',
  ':17B::ACTI//Y',
  ':16S:GENL',
  ':16R:FIN',
  ':35B:ISIN IE000UQND7H4',
  'HSBC ETF- WORLD DLA',
  'HSBC MSCI WORLD UCITS ETF',
  ':93B::AGGR//UNIT/680',
  ':16R:SUBBAL',
  ':93C::TAVI//UNIT/AVAI/680',
  ':70C::SUBB//1 HSBC ETF- WORLD DLA',
  '2',
  '3 EDE 37.200000000EUR 2026-01-08T19:08:31.7',
  '4 25875.56EUR IE000UQND7H4, 1/SO',
  ':16S:SUBBAL',
  ':19A::HOLD//EUR25296',
  ':70E::HOLD//1STK++++20260107',
  '237,267+EUR',
  ':16S:FIN',
  ':16R:ADDINFO',
  ':19A::HOLP//EUR25296',
  ':16S:ADDINFO',
];

const bondFin: Lines = [
  ':16R:FIN',
  ':35B:ISIN DE0001102580',
  '/DE/110258',
  'BUNDESREP.DEUTSCHLAND ANL.V.2021',
  ':90A::MRKT//PRCT/98,50',
  ':98C::PRIC//20260123173000',
  ':93B::AGGR//FAMT/10000,',
  ':19A::HOLD//EUR9850,00',
  ':16S:FIN',
];

const crlf = (lines: Lines): string => `${lines.join('\r\n')}\r\n`;

function swap(lines: Lines, target: string, ...replacement: string[]): Lines {
  const index = lines.indexOf(target);
  if (index < 0) throw new Error(`fixture line missing: ${target}`);
  return [...lines.slice(0, index), ...replacement, ...lines.slice(index + 1)];
}

function after(lines: Lines, target: string, ...added: string[]): Lines {
  return swap(lines, target, target, ...added);
}

function lineOf(lines: Lines, target: string): number {
  const index = lines.indexOf(target);
  if (index < 0) throw new Error(`fixture line missing: ${target}`);
  return index + 1;
}

function parsed(text: string): Mt535Statement {
  const result = parseMt535(text);
  if (result.kind !== 'parsed') throw new Error(`rejected ${result.reason} ${result.position.expected} line ${result.position.line}`);
  return result.statement;
}

function rejected(text: string): Rejected {
  const result = parseMt535(text);
  if (result.kind !== 'rejected') throw new Error('parsed');
  return result;
}

describe('accepted layouts', () => {
  test('reads the ING-like statement exactly', () => {
    const statement = parsed(crlf(ingLines));
    expect(statement).toEqual({
      safekeeping: { bankCode: '50010517', account: '9999999901' },
      statementDate: '2026-01-25',
      pages: 1,
      holdings: [
        {
          isin: 'IE00B5BMR087',
          wkn: 'A0YEDG',
          name: 'ISHSVII-CORE S+P500 DLACC',
          quantity: '15.5',
          quantityKind: 'units',
          price: { kind: 'amount', value: '627.17', currency: 'EUR' },
          priceDate: '2026-01-23',
          value: { currency: 'EUR', value: '9721.14' },
          acquisitionPrice: { currency: 'EUR', value: '456.114666' },
        },
        {
          isin: 'IE00B3WJKG14',
          wkn: 'A142N1',
          name: 'ISHSV-S+500INF.T.SECT.DLA',
          quantity: '85',
          quantityKind: 'units',
          price: { kind: 'amount', value: '34.975', currency: 'EUR' },
          priceDate: '2026-01-23',
          value: { currency: 'EUR', value: '2972.88' },
          acquisitionPrice: { currency: 'EUR', value: '25.208135' },
        },
      ],
      total: { currency: 'EUR', value: '12694.02' },
    });
    expect(Object.isFrozen(statement)).toBe(true);
    expect(Object.isFrozen(statement.holdings)).toBe(true);
    expect(Object.isFrozen(statement.holdings[0])).toBe(true);
  });

  test('reads the DKB-like statement with a preparation date, a two-line name and a two-line 70E', () => {
    const statement = parsed(crlf(dkbLines));
    expect(statement.statementDate).toBe('2026-01-10');
    expect(statement.safekeeping).toEqual({ bankCode: '12030000', account: '0000000002' });
    expect(statement.holdings).toEqual([
      {
        isin: 'LU0950674332',
        wkn: 'A1W3CQ',
        name: 'UBS MSCI WORLD SOC.RES. NAMENS-ANTE ILE A ACC. USD O.N.',
        quantity: '652',
        quantityKind: 'units',
        price: { kind: 'amount', value: '33.22', currency: 'EUR' },
        priceDate: '2026-01-09',
        value: { currency: 'EUR', value: '18669.64' },
        acquisitionPrice: { currency: 'EUR', value: '21.2012438' },
      },
    ]);
    expect(statement.total).toEqual({ currency: 'EUR', value: '18669.64' });
  });

  test('reads the Baader-like statement with comma-less numbers and 70C inside SUBBAL', () => {
    const statement = parsed(crlf(baaderLines));
    expect(statement.statementDate).toBe('2026-01-08');
    expect(statement.holdings).toEqual([
      {
        isin: 'IE000UQND7H4',
        name: 'HSBC ETF- WORLD DLA HSBC MSCI WORLD UCITS ETF',
        quantity: '680',
        quantityKind: 'units',
        value: { currency: 'EUR', value: '25296' },
        acquisitionPrice: { currency: 'EUR', value: '37.267' },
      },
    ]);
    expect(statement.total).toEqual({ currency: 'EUR', value: '25296' });
  });

  test('reads a bond with a percent price and a nominal quantity', () => {
    const statement = parsed(crlf([...genl(), ...bondFin]));
    expect(statement.holdings).toEqual([
      {
        isin: 'DE0001102580',
        wkn: '110258',
        name: 'BUNDESREP.DEUTSCHLAND ANL.V.2021',
        quantity: '10000',
        quantityKind: 'nominal',
        price: { kind: 'percent', value: '98.5' },
        priceDate: '2026-01-23',
        value: { currency: 'EUR', value: '9850' },
      },
    ]);
    expect(statement.total).toBeUndefined();
  });

  test('reads a FIN wrapped in a SUBSAFE that names the statement depot', () => {
    const statement = parsed(crlf([...genl(), ':16R:SUBSAFE', safe, ...bondFin, ':16S:SUBSAFE', ...addinfo('EUR9850,')]));
    expect(statement.holdings.map((holding) => holding.isin)).toEqual(['DE0001102580']);
    expect(statement.total).toEqual({ currency: 'EUR', value: '9850' });
  });

  test('reads an inactive statement without holdings', () => {
    const statement = parsed(crlf(swap(genl(), ':17B::ACTI//Y', ':17B::ACTI//N')));
    expect(statement.holdings).toEqual([]);
    expect(statement.total).toBeUndefined();
  });

  test('joins three pages in order', () => {
    const text = crlf([...genl('1/MORE'), ...shareFin, ...genl('2/MORE'), ...secondFin, ...genl('3/LAST'), ...addinfo()]);
    const statement = parsed(text);
    expect(statement.pages).toBe(3);
    expect(statement.holdings.map((holding) => holding.isin)).toEqual(['IE00B5BMR087', 'IE00B3WJKG14']);
    expect(statement.total).toEqual({ currency: 'EUR', value: '12694.02' });
  });

  test('accepts a single message marked 1/LAST like 1/ONLY', () => {
    const statement = parsed(crlf(swap(ingLines, ':28E:1/ONLY', ':28E:1/LAST')));
    expect(statement).toEqual(parsed(crlf(ingLines)));
    expect(statement.pages).toBe(1);
  });

  test('accepts LF-only and CR-only line endings and a missing final line ending', () => {
    const expected = parsed(crlf(ingLines));
    expect(parsed(ingLines.join('\n'))).toEqual(expected);
    expect(parsed(`${ingLines.join('\r')}\r`)).toEqual(expected);
  });

  test('accepts a leading empty line, empty lines and a dash line between messages', () => {
    const text = crlf(['', ...genl('1/MORE'), ...shareFin, '-', '', ...genl('2/LAST'), ...secondFin, ...addinfo(), '-']);
    expect(parsed(text).holdings).toHaveLength(2);
  });

  test('ignores unknown nested sequences and unknown tags inside GENL, FIN and ADDINFO', () => {
    const lines = after(
      after(
        after(ingLines, ':23G:NEWM', ':16R:LINK', ':20C::RELA//NONREF', ':16S:LINK'),
        ':94B::PRIC//LMAR/XGAT',
        ':16R:FIA',
        ':16R:X',
        ':16S:X',
        ':16S:FIA',
      ),
      ':16R:ADDINFO',
      ':19A::OTHR//USD1,',
    );
    expect(parsed(crlf(lines)).holdings).toHaveLength(2);
  });

  test('ignores other price, date and amount qualifiers and keeps a holding without 70E acquisition line', () => {
    const lines = swap(
      after(
        shareFin,
        ':90B::MRKT//ACTU/EUR627,17',
        ':90B::INDC//ACTU/EUR1,',
        ':90A::INDC//PRCT/1,',
        ':98A::SETT//20991399',
        ':19A::ACRU//EUR1,',
      ),
      '2456,114666+EUR',
      '2456,11+EUR EXTRA',
    );
    const [holding] = parsed(crlf([...genl(), ...lines])).holdings;
    expect(holding?.price).toEqual({ kind: 'amount', value: '627.17', currency: 'EUR' });
    expect(holding?.value).toEqual({ currency: 'EUR', value: '9721.14' });
    expect(holding?.acquisitionPrice).toBeUndefined();
  });

  test('keeps a holding identified by WKN only and omits an empty name', () => {
    const lines = swap(swap(bondFin, ':35B:ISIN DE0001102580', ':35B:/DE/110258'), '/DE/110258');
    const [holding] = parsed(crlf([...genl(), ...swap(lines, 'BUNDESREP.DEUTSCHLAND ANL.V.2021')])).holdings;
    expect(holding?.isin).toBeUndefined();
    expect(holding?.wkn).toBe('110258');
    expect(holding !== undefined && 'name' in holding).toBe(false);
  });

  test('ignores other /XX/ lines in 35B and reads negative values', () => {
    const lines = swap(after(bondFin, '/DE/110258', '/XS/123456789'), ':19A::HOLD//EUR9850,00', ':19A::HOLD//NEUR12,5');
    const [holding] = parsed(crlf([...genl(), ...lines])).holdings;
    expect(holding?.name).toBe('BUNDESREP.DEUTSCHLAND ANL.V.2021');
    expect(holding?.value).toEqual({ currency: 'EUR', value: '-12.5' });
  });
});

describe('SUBSAFE safekeeping', () => {
  const wrapped = (account: string): Lines => [...genl(), ':16R:SUBSAFE', account, ...bondFin, ':16S:SUBSAFE'];

  test('keeps the holdings of a SUBSAFE that names the depot of the statement', () => {
    const statement = parsed(crlf(wrapped(safe)));
    expect(statement.holdings.map((holding) => holding.isin)).toEqual(['DE0001102580']);
  });

  test('keeps a SUBSAFE that names the depot of its own page', () => {
    const lines = [...genl('1/MORE'), ...shareFin, ...genl('2/LAST'), ':16R:SUBSAFE', safe, ...bondFin, ':16S:SUBSAFE'];
    expect(parsed(crlf(lines)).holdings.map((holding) => holding.isin)).toEqual(['IE00B5BMR087', 'DE0001102580']);
  });

  test('ignores other qualifiers in a SUBSAFE', () => {
    const statement = parsed(crlf(wrapped(':97A::OTHR//50010517/9999999902')));
    expect(statement.holdings).toHaveLength(1);
  });

  test.each([
    ['another depot', ':97A::SAFE//50010517/9999999902'],
    ['another bank', ':97A::SAFE//50010518/9999999901'],
    ['an unreadable account', ':97A::SAFE//50010517/9999-01'],
    ['a 97B account', ':97B::SAFE//ABRD/9999999901'],
    ['a 97B account with a data source scheme', ':97B::SAFE/OTHR/ABRD/9999999901'],
    ['a 97A account with a data source scheme', ':97A::SAFE/OTHR/50010517/9999999901'],
  ])('rejects a SUBSAFE that names %s at its line', (_name, account) => {
    const lines = wrapped(account);
    expect(rejected(crlf(lines))).toMatchObject({
      reason: 'depotInvalid',
      position: { line: lineOf(lines, account), expected: 'safekeeping', found: account.slice(0, 5) },
    });
  });
});

type Fault = readonly [name: string, lines: Lines, expected: Mt535Rule, reason?: 'depotIncomplete'];

const twoPages = (first: Lines, second: Lines): Lines => [...first, ...shareFin, ...second, ...secondFin];

const faults: readonly Fault[] = [
  ['payload starts without GENL', [...shareFin], 'genl'],
  ['tag before the first sequence', [':20C::SEME//NONREF', ...ingLines], 'genl'],
  ['FIN after an empty line ends the message', [...genl(), '', ...shareFin], 'genl'],
  ['two ACTI flags', after(ingLines, ':17B::ACTI//Y', ':17B::ACTI//Y'), 'genl'],
  ['bad ACTI flag', swap(ingLines, ':17B::ACTI//Y', ':17B::ACTI//X'), 'genl'],
  ['unknown top-level sequence', after(ingLines, ':16S:GENL', ':16R:OTHER', ':16S:OTHER'), 'sequence'],
  ['16S closes the wrong sequence', swap(ingLines, ':16S:SUBBAL', ':16S:FIN'), 'sequence'],
  ['16S without open sequence', [...ingLines, ':16S:ADDINFO'], 'sequence'],
  ['lowercase sequence name', swap(ingLines, ':16R:SUBBAL', ':16R:subbal'), 'sequence'],
  ['sequence name too long', after(ingLines, ':23G:NEWM', ':16R:ABCDEFGHI', ':16S:ABCDEFGHI'), 'sequence'],
  ['FIN inside FIN', after(ingLines, ':93B::AGGR//UNIT/15,5', ...bondFin), 'sequence'],
  ['FIN inside GENL', after(ingLines, ':23G:NEWM', ...bondFin), 'sequence'],
  ['GENL nested', after(ingLines, ':93B::AGGR//UNIT/15,5', ':16R:GENL', ':16S:GENL'), 'sequence'],
  ['SUBSAFE with a non-FIN sequence', [...genl(), ':16R:SUBSAFE', ':16R:SUBBAL', ':16S:SUBBAL', ':16S:SUBSAFE'], 'sequence'],
  ['two ADDINFO', [...ingLines, ...addinfo('EUR0,')], 'sequence'],
  ['FIN after ADDINFO', [...genl(), ...addinfo('EUR0,'), ...bondFin], 'sequence'],
  ['tag between top-level sequences', after(ingLines, ':16S:GENL', ':20C::SEME//NONREF'), 'sequence'],
  ['missing page', swap(ingLines, ':28E:1/ONLY'), 'page'],
  ['bad page', swap(ingLines, ':28E:1/ONLY', ':28E:1/SOME'), 'page'],
  ['two pages in one GENL', after(ingLines, ':28E:1/ONLY', ':28E:1/ONLY'), 'page'],
  ['ONLY on page 2', swap(ingLines, ':28E:1/ONLY', ':28E:2/ONLY'), 'page', 'depotIncomplete'],
  ['first page is not page 1', swap(ingLines, ':28E:1/ONLY', ':28E:2/LAST'), 'page', 'depotIncomplete'],
  ['MORE without LAST', swap(ingLines, ':28E:1/ONLY', ':28E:1/MORE'), 'page', 'depotIncomplete'],
  ['ONLY followed by a second message', twoPages(genl('1/ONLY'), genl('2/LAST')), 'page', 'depotIncomplete'],
  ['skipped page', twoPages(genl('1/MORE'), genl('3/LAST')), 'page', 'depotIncomplete'],
  ['repeated page', twoPages(genl('1/MORE'), genl('1/LAST')), 'page', 'depotIncomplete'],
  ['ONLY as second page', twoPages(genl('1/MORE'), genl('2/ONLY')), 'page', 'depotIncomplete'],
  ['LAST followed by a page', twoPages(genl('1/LAST'), genl('2/LAST')), 'page', 'depotIncomplete'],
  ['missing safekeeping', swap(ingLines, safe), 'safekeeping'],
  ['short bank code', swap(ingLines, safe, ':97A::SAFE//5001051/9999999901'), 'safekeeping'],
  ['depot number with a dash', swap(ingLines, safe, ':97A::SAFE//50010517/9999-01'), 'safekeeping'],
  ['two safekeeping accounts', after(ingLines, safe, safe), 'safekeeping'],
  ['other depot on page 2', twoPages(genl('1/MORE'), genl('2/LAST', ':97A::SAFE//50010517/9999999902')), 'safekeeping', 'depotIncomplete'],
  ['other bank on page 2', twoPages(genl('1/MORE'), genl('2/LAST', ':97A::SAFE//50010518/9999999901')), 'safekeeping', 'depotIncomplete'],
  ['missing statement date', swap(ingLines, ':98C::STAT//20260125221440', ':98C::PREP//20260125221440'), 'date'],
  ['impossible statement date', swap(ingLines, ':98C::STAT//20260125221440', ':98C::STAT//20260230221440'), 'date'],
  ['impossible statement time', swap(ingLines, ':98C::STAT//20260125221440', ':98C::STAT//20260125241440'), 'date'],
  ['short statement date', swap(ingLines, ':98C::STAT//20260125221440', ':98A::STAT//2026012'), 'date'],
  ['two statement dates', after(ingLines, ':98C::STAT//20260125221440', ':98A::STAT//20260125'), 'date'],
  ['bad price date', swap(ingLines, ':98A::PRIC//20260123', ':98A::PRIC//20261323'), 'date'],
  ['two price dates', after(ingLines, ':98A::PRIC//20260123', ':98C::PRIC//20260123120000'), 'date'],
  ['other date on page 2', twoPages(genl('1/MORE'), genl('2/LAST', safe, ':98A::STAT//20260124')), 'date', 'depotIncomplete'],
  ['missing 35B', swap(ingLines, ':35B:ISIN IE00B5BMR087', ':70D::NAME//X'), 'holding'],
  ['two 35B', after(ingLines, 'ISHSVII-CORE S+P500 DLACC', ':35B:ISIN IE00B5BMR087'), 'holding'],
  ['35B without ISIN and WKN', swap(swap(ingLines, ':35B:ISIN IE00B5BMR087', ':35B:/XS/123456789'), '/DE/A0YEDG'), 'holding'],
  ['ISIN check digit wrong', swap(ingLines, ':35B:ISIN IE00B5BMR087', ':35B:ISIN IE00B5BMR088'), 'holding'],
  ['ISIN too short', swap(ingLines, ':35B:ISIN IE00B5BMR087', ':35B:ISIN IE00B5BMR08'), 'holding'],
  ['ISIN in lowercase', swap(ingLines, ':35B:ISIN IE00B5BMR087', ':35B:ISIN ie00b5bmr087'), 'holding'],
  ['WKN too long', swap(ingLines, '/DE/A0YEDG', '/DE/A0YEDGX'), 'holding'],
  ['two WKN lines', after(ingLines, '/DE/A0YEDG', '/DE/A0YEDG'), 'holding'],
  ['tab in a 35B name', swap(ingLines, 'ISHSVII-CORE S+P500 DLACC', 'ISHSVII-CORE\tS+P500 DLACC'), 'holding'],
  ['trailing tab in a 35B name', swap(ingLines, 'ISHSVII-CORE S+P500 DLACC', 'ISHSVII-CORE S+P500 DLACC\t'), 'holding'],
  ['DEL in a 35B name', swap(ingLines, 'ISHSVII-CORE S+P500 DLACC', 'ISHSVII-CORE\u007fS+P500 DLACC'), 'holding'],
  ['NEL in a 35B name', swap(ingLines, 'ISHSVII-CORE S+P500 DLACC', 'ISHSVII-CORE\u0085S+P500 DLACC'), 'holding'],
  ['holding in an inactive statement', swap(ingLines, ':17B::ACTI//Y', ':17B::ACTI//N'), 'holding'],
  ['missing quantity', swap(ingLines, ':93B::AGGR//UNIT/15,5'), 'quantity'],
  ['negative quantity', swap(ingLines, ':93B::AGGR//UNIT/15,5', ':93B::AGGR//UNIT/N15,5'), 'quantity'],
  ['unknown quantity kind', swap(ingLines, ':93B::AGGR//UNIT/15,5', ':93B::AGGR//AMOR/15,5'), 'quantity'],
  ['quantity without digits', swap(ingLines, ':93B::AGGR//UNIT/15,5', ':93B::AGGR//UNIT/,5'), 'quantity'],
  ['two quantities', after(ingLines, ':93B::AGGR//UNIT/15,5', ':93B::AGGR//UNIT/15,5'), 'quantity'],
  ['two market prices', after(ingLines, ':90B::MRKT//ACTU/EUR627,17', ':90A::MRKT//PRCT/100,'), 'price'],
  ['price without currency', swap(ingLines, ':90B::MRKT//ACTU/EUR627,17', ':90B::MRKT//ACTU/627,17'), 'price'],
  ['unknown price type', swap(ingLines, ':90B::MRKT//ACTU/EUR627,17', ':90B::MRKT//YIEL/EUR627,17'), 'price'],
  [
    'percent price with too many digits',
    [...genl(), ...swap(bondFin, ':90A::MRKT//PRCT/98,50', ':90A::MRKT//PRCT/98,123456789012')],
    'price',
  ],
  ['two holding values', after(ingLines, ':19A::HOLD//EUR9721,14', ':19A::HOLD//EUR9721,14'), 'value'],
  ['holding value without amount', swap(ingLines, ':19A::HOLD//EUR9721,14', ':19A::HOLD//EUR'), 'value'],
  ['holding value with a dot', swap(ingLines, ':19A::HOLD//EUR9721,14', ':19A::HOLD//EUR9721.14'), 'value'],
  ['two totals in one ADDINFO', after(ingLines, ':19A::HOLP//EUR12694,02', ':19A::HOLP//EUR12694,02'), 'total'],
  ['two totals across pages', [...genl('1/MORE'), ...addinfo(), ...genl('2/LAST'), ...addinfo()], 'total'],
  ['total without currency', swap(ingLines, ':19A::HOLP//EUR12694,02', ':19A::HOLP//12694,02'), 'total'],
  ['whitespace-only line', after(ingLines, 'ISHSVII-CORE S+P500 DLACC', '   '), 'text'],
  ['colon line that is not a tag', after(ingLines, ':23G:NEWM', ':2X:NEWM'), 'text'],
  ['continuation after 16R', after(ingLines, ':16R:FIN', 'ORPHAN'), 'text'],
  ['indented tag after 94B', after(ingLines, ':94B::PRIC//LMAR/XGAT', ' :19A::HOLD//EUR5,'), 'text'],
  ['continuation at the start', ['ORPHAN', ...ingLines], 'text'],
  ['continuation after an empty line', ['', 'ORPHAN', ...ingLines], 'text'],
  ['empty line inside a sequence', after(ingLines, ':16S:SUBBAL', ''), 'text'],
  ['dash line inside a sequence', after(ingLines, ':16S:SUBBAL', '-'), 'text'],
  ['text ends inside a sequence', ingLines.slice(0, -1), 'end'],
  ['only empty lines', ['', '', '-'], 'end'],
];

describe('one-fault rejections', () => {
  for (const [name, lines, expected, reason] of faults) {
    test(`${name} is ${reason ?? 'depotInvalid'} at ${expected}`, () => {
      const result = rejected(crlf(lines));
      expect({ reason: result.reason, expected: result.position.expected }).toEqual({ reason: reason ?? 'depotInvalid', expected });
      expect(result.position.lines).toBe(lines.length);
      expect(result.position.endings).toBe('crlf');
      expect(result.position.line).toBeGreaterThanOrEqual(1);
      expect(result.position.line).toBeLessThanOrEqual(lines.length + 1);
    });
  }
});

describe('rejection positions', () => {
  test('an empty payload has no line', () => {
    expect(rejected('')).toEqual({
      kind: 'rejected',
      reason: 'depotInvalid',
      position: { line: 0, lines: 0, expected: 'end', found: 'none', previous: 'none', endings: 'none' },
    });
  });

  test('a whitespace-only line is located with its neighbour', () => {
    const lines = after(ingLines, 'ISHSVII-CORE S+P500 DLACC', ' ');
    expect(rejected(lines.join('\n')).position).toEqual({
      line: lineOf(ingLines, 'ISHSVII-CORE S+P500 DLACC') + 1,
      lines: lines.length,
      expected: 'text',
      found: 'text',
      previous: 'text',
      endings: 'lf',
    });
  });

  test('a missing quantity is reported at the closing FIN line', () => {
    const lines = swap(ingLines, ':93B::AGGR//UNIT/15,5');
    expect(rejected(crlf(lines)).position).toEqual({
      line: lineOf(lines, ':16S:FIN'),
      lines: lines.length,
      expected: 'quantity',
      found: ':16S:',
      previous: 'text',
      endings: 'crlf',
    });
  });

  test('a duplicate value is reported at the second tag line', () => {
    const lines = after(ingLines, ':19A::HOLD//EUR9721,14', ':19A::HOLD//EUR1,');
    expect(rejected(crlf(lines)).position).toMatchObject({ line: lineOf(lines, ':19A::HOLD//EUR1,'), found: ':19A:', previous: ':19A:' });
  });

  test('text ending inside a sequence points past the last line', () => {
    const lines = ingLines.slice(0, -1);
    expect(rejected(`${lines.join('\r')}\r`).position).toEqual({
      line: lines.length + 1,
      lines: lines.length,
      expected: 'end',
      found: 'none',
      previous: ':19A:',
      endings: 'cr',
    });
  });

  test('a colon line, a dash text and mixed endings are classified like the MT940 frame', () => {
    const colon = rejected(`${crlf(ingLines.slice(0, 3))}:X\n`);
    expect(colon.position).toMatchObject({ line: 4, found: 'colonText', previous: ':20C:', endings: 'mixed' });
    const dash = rejected(crlf(after(ingLines, ':16S:SUBBAL', '-')));
    expect(dash.position).toMatchObject({ found: 'dash', previous: ':16S:' });
    const blank = rejected(crlf(['', '-x']));
    expect(blank.position).toMatchObject({ line: 2, expected: 'text', found: 'dashText', previous: 'blank' });
  });

  test('a later page conflict is located at the conflicting line', () => {
    const lines = twoPages(genl('1/MORE'), genl('2/LAST', ':97A::SAFE//50010517/9999999902'));
    expect(rejected(crlf(lines)).position).toMatchObject({
      line: lineOf(lines, ':97A::SAFE//50010517/9999999902'),
      expected: 'safekeeping',
      found: ':97A:',
    });
    const paged = twoPages(genl('1/MORE'), genl('3/LAST'));
    expect(rejected(crlf(paged)).position).toMatchObject({ line: lineOf(paged, ':28E:3/LAST'), expected: 'page' });
  });

  test('never carries payload text', () => {
    const lines = swap(
      swap(ingLines, ':20C::SEME//NONREF', `:20C::SEME//${privateCanary}`),
      'ISHSVII-CORE S+P500 DLACC',
      privateCanary,
      '  ',
    );
    const result = rejected(crlf(lines));
    const text = JSON.stringify(result);
    for (const secret of [privateCanary, '9999999901', 'IE00B5BMR087', '9721']) expect(text).not.toContain(secret);
  });
});
