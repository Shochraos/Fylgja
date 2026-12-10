export interface ParsedCidr {
  readonly bytes: readonly number[];
  readonly prefix: number;
}

export interface ParsedAddress {
  readonly bytes: readonly number[];
  readonly text: string;
}

const ipv4Pattern = /^(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/;
const ipv6Pattern = /^[0-9A-Fa-f:.]+$/;
const mappedPrefix = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 255, 255];
const bracketedPattern = /^\[([^\]]+)\](?::\d{1,5})?$/;
const portPattern = /:\d{1,5}$/;

function parseIpv4(text: string): ParsedAddress | undefined {
  return ipv4Pattern.test(text) ? { bytes: text.split('.').map(Number), text } : undefined;
}

function canonicalIpv6(text: string): string | undefined {
  if (!text.includes(':') || !ipv6Pattern.test(text)) return undefined;
  try {
    return new URL(`http://[${text}]/`).hostname.slice(1, -1);
  } catch {
    return undefined;
  }
}

function ipv6Groups(canonical: string): string[] {
  const [left = '', right] = canonical.split('::');
  const head = left === '' ? [] : left.split(':');
  if (right === undefined) return head;
  const tail = right === '' ? [] : right.split(':');
  return [...head, ...Array<string>(8 - head.length - tail.length).fill('0'), ...tail];
}

function parseIpv6(text: string): ParsedAddress | undefined {
  const canonical = canonicalIpv6(text);
  if (canonical === undefined) return undefined;
  const bytes = ipv6Groups(canonical).flatMap((group) => {
    const value = Number.parseInt(group, 16);
    return [value >> 8, value & 255];
  });
  const mapped = mappedPrefix.every((byte, index) => bytes[index] === byte);
  return mapped ? { bytes: bytes.slice(12), text: bytes.slice(12).join('.') } : { bytes, text: canonical };
}

export function parseAddress(text: string): ParsedAddress | undefined {
  return parseIpv4(text) ?? parseIpv6(text);
}

function parseForwardedEntry(entry: string): ParsedAddress | undefined {
  const bracketed = bracketedPattern.exec(entry);
  if (bracketed !== null) return parseIpv6(bracketed[1] ?? '');
  return parseAddress(entry) ?? parseIpv4(entry.replace(portPattern, ''));
}

function parseCidr(entry: string): ParsedCidr | undefined {
  const [addressText = '', prefixText, extra] = entry.trim().split('/');
  if (extra !== undefined) return undefined;
  const address = parseAddress(addressText);
  if (address === undefined) return undefined;
  const width = address.bytes.length * 8;
  if (prefixText === undefined) return { bytes: address.bytes, prefix: width };
  if (!/^\d{1,3}$/.test(prefixText)) return undefined;
  const written = Number(prefixText);
  const prefix = address.bytes.length === 4 && addressText.includes(':') ? written - 96 : written;
  return prefix >= 0 && prefix <= width ? { bytes: address.bytes, prefix } : undefined;
}

export function parseTrustedProxies(text: string): readonly ParsedCidr[] | undefined {
  const entries = text.split(',').map(parseCidr);
  return entries.every((entry) => entry !== undefined) ? entries : undefined;
}

function contains(cidr: ParsedCidr, bytes: readonly number[]): boolean {
  if (cidr.bytes.length !== bytes.length) return false;
  for (let bit = 0; bit < cidr.prefix; bit += 1) {
    const index = bit >> 3;
    const mask = 128 >> (bit & 7);
    if (((cidr.bytes[index] ?? 0) & mask) !== ((bytes[index] ?? 0) & mask)) return false;
  }
  return true;
}

function isTrusted(address: ParsedAddress, trusted: readonly ParsedCidr[]): boolean {
  return trusted.some((cidr) => contains(cidr, address.bytes));
}

export function clientAddress(peer: string, forwardedFor: string | null, trusted: readonly ParsedCidr[]): string {
  const parsedPeer = parseAddress(peer);
  if (parsedPeer === undefined || forwardedFor === null || !isTrusted(parsedPeer, trusted)) return peer;
  const entries = forwardedFor.split(',').map((entry) => entry.trim());
  for (const entry of entries.reverse()) {
    const address = parseForwardedEntry(entry);
    if (address === undefined) return peer;
    if (!isTrusted(address, trusted)) return address.text;
  }
  return peer;
}
