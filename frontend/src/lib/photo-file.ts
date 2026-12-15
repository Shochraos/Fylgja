// The browser's check of a chosen profile photo, before anything is sent: a
// PNG or JPEG of at most 2 MiB, as the server accepts, sent as standard base64.
// The server still checks the file's signature.

const photoMaximumBytes = 2_097_152;

const photoContentTypes = ['image/png', 'image/jpeg'] as const;

export type PhotoContentType = (typeof photoContentTypes)[number];

export interface PhotoUpload {
  readonly contentType: PhotoContentType;
  /** The file as standard base64. */
  readonly data: string;
}

export type PhotoFileCheck = { readonly photo: PhotoUpload } | { readonly refused: 'photoInvalid' };

function isPhotoContentType(value: string): value is PhotoContentType {
  return photoContentTypes.some((contentType) => contentType === value);
}

/** The file's bytes as standard base64 (a data URL's payload). */
function base64Of(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const url = typeof reader.result === 'string' ? reader.result : '';
      resolve(url.slice(url.indexOf(',') + 1));
    };
    reader.onerror = () => reject(reader.error ?? new Error('The file could not be read.'));
    reader.readAsDataURL(file);
  });
}

/** The upload for `file`, or a refusal when it is not a PNG or JPEG of at most 2 MiB. */
export async function checkPhotoFile(file: File): Promise<PhotoFileCheck> {
  const contentType = file.type;
  if (!isPhotoContentType(contentType) || file.size === 0 || file.size > photoMaximumBytes) return { refused: 'photoInvalid' };
  try {
    return { photo: { contentType, data: await base64Of(file) } };
  } catch {
    return { refused: 'photoInvalid' };
  }
}
