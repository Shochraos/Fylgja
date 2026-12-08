import { expect, test } from 'bun:test';
import {
  acquisitionPrice,
  isValidIsin,
  marketPrice,
  pageMark,
  qualified,
  quantity,
  safekeeping,
  security,
  swiftAmount,
  swiftDate,
} from '../../src/banking/fints/mt535-fields';

test('validates ISIN check digits', () => {
  for (const isin of ['DE0001102580', 'DE0005190003', 'LU0950674332', 'IE000UQND7H4', 'IE00B5BMR087', 'IE00B3WJKG14', 'US0378331005']) {
    expect(isValidIsin(isin)).toBe(true);
  }
  for (const isin of ['DE0001102581', 'IE00B5BMR08', 'ie00b5bmr087', '0E0001102580', 'DE000110258X', 'DE00011025800']) {
    expect(isValidIsin(isin)).toBe(false);
  }
});

test('splits qualified values', () => {
  expect(qualified(':HOLD//1STK\n2456,1+EUR')).toEqual({ qualifier: 'HOLD', rest: '1STK\n2456,1+EUR' });
  expect(qualified('SAFE//1')).toBeUndefined();
  expect(qualified(':SAFE/ISSR/1')).toBeUndefined();
});

test('reads pages, safekeeping and dates', () => {
  expect(pageMark('12/MORE')).toEqual({ number: 12, mark: 'MORE' });
  expect(pageMark('123456/LAST')).toBeUndefined();
  expect(safekeeping('50010517/ABC123')).toEqual({ bankCode: '50010517', account: 'ABC123' });
  expect(safekeeping('50010517/')).toBeUndefined();
  expect(safekeeping('5001051/9999999901')).toBeUndefined();
  expect(swiftDate('98A', '20240229')).toBe('2024-02-29');
  expect(swiftDate('98A', '20250229')).toBeUndefined();
  expect(swiftDate('98C', '20240229235959')).toBe('2024-02-29');
  expect(swiftDate('98C', '20240229236000')).toBeUndefined();
  expect(swiftDate('98C', '20240229240000')).toBeUndefined();
  expect(swiftDate('98C', '20240229')).toBeUndefined();
});

test('reads the security identification', () => {
  expect(security('ISIN DE0001102580\n/DE/110258\n/XS/1\n  BUND  \nANL')).toEqual({
    isin: 'DE0001102580',
    wkn: '110258',
    name: 'BUND ANL',
  });
  expect(security('/DE/110258')).toEqual({ wkn: '110258' });
  expect(security('NAME ONLY')).toBeUndefined();
  expect(security('ISIN DE0001102581\n/DE/110258')).toBeUndefined();
  expect(security('/DE/11025')).toBeUndefined();
});

test('refuses a security name with a control character', () => {
  for (const name of ['BUND\tANL', 'BUND ANL\t', 'BUND\u007fANL', 'BUND\u0085ANL', 'BUND\u0000ANL', '\u009f']) {
    expect(security(`ISIN DE0001102580\n/DE/110258\n${name}`)).toBeUndefined();
    expect(security(`/DE/110258\nBUND\n${name}`)).toBeUndefined();
  }
  expect(security('/DE/110258\nBUND\u00a0ANL')).toEqual({ wkn: '110258', name: 'BUND\u00a0ANL' });
});

test('reads quantities, prices and amounts exactly', () => {
  expect(quantity('UNIT/15,5')).toEqual({ value: '15.5', kind: 'units' });
  expect(quantity('FAMT/10000,')).toEqual({ value: '10000', kind: 'nominal' });
  expect(quantity('UNIT/N1,')).toBeUndefined();
  expect(marketPrice('90A', 'PRCT/98,50')).toEqual({ kind: 'percent', value: '98.5' });
  expect(marketPrice('90B', 'DISC/USD1,25')).toEqual({ kind: 'amount', value: '1.25', currency: 'USD' });
  expect(marketPrice('90B', 'PRCT/98,50')).toBeUndefined();
  expect(swiftAmount('NOK12,')).toEqual({ currency: 'NOK', value: '12' });
  expect(swiftAmount('NNOK12,')).toEqual({ currency: 'NOK', value: '-12' });
  expect(swiftAmount('EURN12,')).toBeUndefined();
});

test('reads the acquisition price only from a matching 70E line', () => {
  expect(acquisitionPrice('1STK\n2456,114666+EUR')).toEqual({ currency: 'EUR', value: '456.114666' });
  expect(acquisitionPrice('1STK\n2456,11+EUR X')).toBeUndefined();
  expect(acquisitionPrice('1STK\n21,123456789012+EUR')).toBeUndefined();
});
