import { expect, test } from 'bun:test';
import { shareJson } from '../../src/http/share-json';

test('a share answers its fields with grantedAt as an ISO timestamp', () => {
  const share = {
    userId: '00000000-0000-4000-8000-000000000001',
    username: 'bob',
    displayName: 'Bob',
    role: 'viewer' as const,
    holder: false,
    sharedBy: { username: 'alice', displayName: 'Alice' },
    grantedAt: new Date('2026-12-05T09:00:00.000Z'),
  };
  expect(JSON.stringify(shareJson(share))).toBe(
    '{"userId":"00000000-0000-4000-8000-000000000001","username":"bob","displayName":"Bob","role":"viewer","holder":false,' +
      '"sharedBy":{"username":"alice","displayName":"Alice"},"grantedAt":"2026-12-05T09:00:00.000Z"}',
  );
});
