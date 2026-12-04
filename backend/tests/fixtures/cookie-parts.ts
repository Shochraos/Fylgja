export function cookieParts(header: string | null | undefined): readonly string[] {
  if (header === null || header === undefined) return [];
  const [pair = '', ...attributes] = header.split(';').map((part) => part.trim());
  return [pair, ...attributes.sort()];
}
