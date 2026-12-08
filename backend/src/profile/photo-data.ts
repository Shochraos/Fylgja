import { type PhotoContentType, photoContentTypes, photoFormatOf } from './photo-format';

export const photoMaximumBytes = 2_097_152;

const standardBase64 = /^[A-Za-z0-9+/]*={0,2}$/;

export type Photo = { readonly contentType: PhotoContentType; readonly bytes: Uint8Array<ArrayBuffer> };

export type ParsedPhoto = { readonly photo: Photo } | { readonly reason: 'photoInvalid' | 'photoTooLarge' };

function isPhotoContentType(value: unknown): value is PhotoContentType {
  return photoContentTypes.some((contentType) => contentType === value);
}

function decodedLengthOf(data: string): number {
  const padding = data.endsWith('==') ? 2 : data.endsWith('=') ? 1 : 0;
  return (data.length / 4) * 3 - padding;
}

export function parsePhoto(input: { readonly contentType: unknown; readonly data: unknown }): ParsedPhoto {
  const { contentType, data } = input;
  if (!isPhotoContentType(contentType)) return { reason: 'photoInvalid' };
  if (typeof data !== 'string' || data.length % 4 !== 0 || !standardBase64.test(data)) return { reason: 'photoInvalid' };
  const length = decodedLengthOf(data);
  if (length > photoMaximumBytes) return { reason: 'photoTooLarge' };
  if (length === 0) return { reason: 'photoInvalid' };
  const decoded = Buffer.from(data, 'base64');
  if (decoded.toString('base64') !== data) return { reason: 'photoInvalid' };
  const bytes = new Uint8Array(decoded);
  if (photoFormatOf(bytes) !== contentType) return { reason: 'photoInvalid' };
  return { photo: { contentType, bytes } };
}
