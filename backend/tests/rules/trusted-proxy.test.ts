import { expect, test } from 'bun:test';
import { clientAddress, type ParsedCidr, parseTrustedProxies } from '../../src/http/trusted-proxy';

function trusted(text: string): readonly ParsedCidr[] {
  const parsed = parseTrustedProxies(text);
  if (parsed === undefined) throw new Error('invalid');
  return parsed;
}

test('a forwarded header from an untrusted peer is ignored', () => {
  expect(clientAddress('203.0.113.9', '198.51.100.7', [])).toBe('203.0.113.9');
  expect(clientAddress('203.0.113.9', '198.51.100.7', trusted('10.0.0.0/8'))).toBe('203.0.113.9');
});

test('right-most untrusted forwarded entry wins', () => {
  const proxies = trusted('10.0.0.0/8,192.168.1.5');
  expect(clientAddress('10.1.2.3', '1.1.1.1, 198.51.100.7, 192.168.1.5', proxies)).toBe('198.51.100.7');
  expect(clientAddress('10.1.2.3', '198.51.100.7,10.9.9.9', proxies)).toBe('198.51.100.7');
});

test('a trusted peer without a usable forwarded entry stays the peer', () => {
  const proxies = trusted('10.0.0.0/8');
  expect(clientAddress('10.1.2.3', null, proxies)).toBe('10.1.2.3');
  expect(clientAddress('10.1.2.3', '10.4.4.4', proxies)).toBe('10.1.2.3');
  expect(clientAddress('10.1.2.3', 'not-an-address', proxies)).toBe('10.1.2.3');
  expect(clientAddress('10.1.2.3', '', proxies)).toBe('10.1.2.3');
});

test('matches IPv4-mapped IPv6 peers against IPv4 proxies', () => {
  expect(clientAddress('::ffff:10.1.2.3', '198.51.100.7', trusted('10.0.0.0/8'))).toBe('198.51.100.7');
});

test('matches IPv6 prefixes', () => {
  const proxies = trusted('fd00::/8');
  expect(clientAddress('fd12::1', '2001:db8::7', proxies)).toBe('2001:db8::7');
  expect(clientAddress('fe80::1', '2001:db8::7', proxies)).toBe('fe80::1');
  expect(clientAddress('fd12::1', '2001:DB8:0:0::7', proxies)).toBe('2001:db8::7');
});

test('parses addresses and CIDRs, refusing malformed entries', () => {
  expect(parseTrustedProxies('10.0.0.1, 10.0.0.0/8, ::1, fd00::/8, 0.0.0.0/0')).toHaveLength(5);
  for (const value of [
    '',
    ' ',
    '10.0.0.1,',
    '10.0.0.0/33',
    '10.0.0.0/-1',
    '10.0.0.0/8/8',
    '01.2.3.4',
    '1.2.3',
    '[::1]',
    'fe80::1%eth0',
    ':::1',
    'fd00::/129',
  ]) {
    expect(parseTrustedProxies(value)).toBeUndefined();
  }
});
