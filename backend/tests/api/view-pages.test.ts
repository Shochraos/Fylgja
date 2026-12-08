import { describe, expect, test } from 'bun:test';
import { viewPages } from '../../src/preferences/view-pages';

describe('viewPages', () => {
  test('lists the two pages', () => {
    expect(viewPages).toEqual(['dashboard', 'categories']);
  });
});
