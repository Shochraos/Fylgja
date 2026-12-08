import { expect, test } from 'bun:test';
import { setupStateResponse } from '../../src/http/setup-schemas';

test('the setup state is a boolean flag', () => {
  expect(setupStateResponse.parse({ needed: true })).toEqual({ needed: true });
  expect(setupStateResponse.safeParse({ needed: 'yes' }).success).toBe(false);
});
