import { parseAddress } from './trusted-proxy';

const ipv6Bytes = 16;
const networkGroups = 4;

function group(bytes: readonly number[], index: number): string {
  return (((bytes[index * 2] ?? 0) << 8) | (bytes[index * 2 + 1] ?? 0)).toString(16);
}

export function rateLimitAddress(address: string): string {
  const parsed = parseAddress(address);
  if (parsed === undefined) return address;
  if (parsed.bytes.length !== ipv6Bytes) return parsed.text;
  const network = Array.from({ length: networkGroups }, (_, index) => group(parsed.bytes, index));
  return `${network.join(':')}::/64`;
}
