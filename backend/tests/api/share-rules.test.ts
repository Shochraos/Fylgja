import { describe, expect, test } from 'bun:test';
import { canGrant, grantableRoles, maxSharesPerItem } from '../../src/access/share-rules';

describe('share rules', () => {
  test('accounts take owners and viewers, depots and manual accounts only viewers', () => {
    expect(grantableRoles('account')).toEqual(['owner', 'viewer']);
    expect(grantableRoles('depot')).toEqual(['viewer']);
    expect(grantableRoles('manualAccount')).toEqual(['viewer']);
    expect([canGrant('account', 'owner'), canGrant('depot', 'owner'), canGrant('manualAccount', 'viewer')]).toEqual([true, false, true]);
  });

  test('an item has at most 20 access rows', () => {
    expect(maxSharesPerItem).toBe(20);
  });
});
