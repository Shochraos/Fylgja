/** The largest export file the API takes, after base64 decoding. */
export const importMaximumBytes = 2_097_152;

const standardBase64 = /^[A-Za-z0-9+/]*={0,2}$/;

export type DecodedUpload =
  | { readonly kind: 'decoded'; readonly bytes: Uint8Array }
  | { readonly kind: 'refused'; readonly reason: 'importUnreadable' | 'importTooLarge' };

/** Decodes an uploaded file sent as standard base64 with padding. */
export function decodeUpload(data: string): DecodedUpload {
  if (data.length % 4 !== 0 || !standardBase64.test(data)) return { kind: 'refused', reason: 'importUnreadable' };
  const padding = data.endsWith('==') ? 2 : data.endsWith('=') ? 1 : 0;
  if ((data.length / 4) * 3 - padding > importMaximumBytes) return { kind: 'refused', reason: 'importTooLarge' };
  const decoded = Buffer.from(data, 'base64');
  if (decoded.toString('base64') !== data) return { kind: 'refused', reason: 'importUnreadable' };
  return { kind: 'decoded', bytes: new Uint8Array(decoded) };
}
