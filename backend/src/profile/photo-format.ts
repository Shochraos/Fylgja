export const photoContentTypes = ['image/png', 'image/jpeg'] as const;

export type PhotoContentType = (typeof photoContentTypes)[number];

const signatures: readonly (readonly [PhotoContentType, readonly number[]])[] = [
  ['image/png', [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]],
  ['image/jpeg', [0xff, 0xd8, 0xff]],
];

function startsWith(bytes: Uint8Array, signature: readonly number[]): boolean {
  return bytes.length >= signature.length && signature.every((byte, index) => bytes[index] === byte);
}

export function photoFormatOf(bytes: Uint8Array): PhotoContentType | undefined {
  return signatures.find(([, signature]) => startsWith(bytes, signature))?.[0];
}
