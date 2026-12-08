import { expect, test } from 'bun:test';
import {
  builtInCategories,
  colourSlots,
  maxAssignedBookings,
  maxCategoriesPerUser,
  parseCategoryName,
  parseColour,
  transferCategory,
} from '../../src/categories/category-rules';

test('the category limits and the built-in Transfer are fixed', () => {
  expect(builtInCategories).toEqual(['transfer']);
  expect(colourSlots).toBe(10);
  expect(maxCategoriesPerUser).toBe(100);
  expect(maxAssignedBookings).toBe(500);
  expect(transferCategory).toEqual({ name: 'Transfer', colour: 10, builtIn: 'transfer' });
});

test('a category name is trimmed and follows the display-label rule', () => {
  expect(parseCategoryName('  Food ')).toEqual({ name: 'Food' });
  expect(parseCategoryName('a'.repeat(100))).toEqual({ name: 'a'.repeat(100) });
  expect(parseCategoryName('Transfers')).toEqual({ name: 'Transfers' });
  for (const value of ['', '   ', 'a'.repeat(101), 'x\u0007', 42, null, undefined]) {
    expect(parseCategoryName(value)).toEqual({ reason: 'categoryNameInvalid' });
  }
});

test('a name that spells a reason code is still a name', () => {
  expect(parseCategoryName('categoryNameTaken')).toEqual({ name: 'categoryNameTaken' });
  expect(parseCategoryName('categoryNameInvalid')).toEqual({ name: 'categoryNameInvalid' });
});

test('the reserved names are taken in any case', () => {
  for (const value of ['transfer', 'Transfer', ' TRANSFER ', 'UNCATEGORIZED', 'uncategorized', 'Uncategorized']) {
    expect(parseCategoryName(value)).toEqual({ reason: 'categoryNameTaken' });
  }
});

test('a colour is an integer slot from 1 to 10', () => {
  expect(parseColour(1)).toBe(1);
  expect(parseColour(5)).toBe(5);
  expect(parseColour(10)).toBe(10);
  for (const value of [0, 11, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, '3', 3n, null, undefined]) {
    expect(parseColour(value)).toBe('colourInvalid');
  }
});
