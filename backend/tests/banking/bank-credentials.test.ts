import { expect, test } from 'bun:test';
import { parseBankCredentials } from '../../src/banking/bank-credentials';
import { fakeIng } from '../../src/banking/fints/fake-ing-bank';

const valid = { username: fakeIng.userId, pin: fakeIng.pin };

test.each([
  ['the synthetic login', valid],
  ['a one-character username and PIN', { username: 'a', pin: 'b' }],
  ['a 30-character username', { ...valid, username: 'u'.repeat(30) }],
  ['a 128-character PIN', { ...valid, pin: 'p'.repeat(128) }],
  ['Latin-1 letters and inner spaces', { username: 'Jürgen Müller', pin: 'a b' }],
])('accept %s', (_name, input) => {
  expect(parseBankCredentials(input)).toEqual(input);
});

test.each([
  ['an empty username', { ...valid, username: '' }],
  ['an empty PIN', { ...valid, pin: '' }],
  ['a blank username', { ...valid, username: '   ' }],
  ['a blank PIN', { ...valid, pin: ' ' }],
  ['a 31-character username', { ...valid, username: 'u'.repeat(31) }],
  ['a 129-character PIN', { ...valid, pin: 'p'.repeat(129) }],
  ['a control character in the username', { ...valid, username: `${fakeIng.userId}\n` }],
  ['a control character in the PIN', { ...valid, pin: `${fakeIng.pin}\u0007` }],
  ['a character outside Latin-1', { ...valid, pin: `${fakeIng.pin}\u20ac` }],
  ['a numeric username', { ...valid, username: 12345 }],
  ['a missing PIN', { username: fakeIng.userId }],
  ['an array', [fakeIng.userId, fakeIng.pin]],
  ['null', null],
  ['a string', fakeIng.pin],
])('refuse %s', (_name, input) => {
  expect(parseBankCredentials(input)).toBeUndefined();
});

test('keep only the username and the PIN', () => {
  expect(parseBankCredentials({ ...valid, extra: 'value' })).toEqual(valid);
});
