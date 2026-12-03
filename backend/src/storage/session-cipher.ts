const keyBytes = 32;
const nonceBytes = 12;
const tagBytes = 16;
const version = 1;
const base64Key = /^[A-Za-z0-9+/]{43}=$/;

function associatedData(accountKey: string): Uint8Array<ArrayBuffer> {
  return new TextEncoder().encode(accountKey);
}

export async function parseSessionKey(text: string | undefined): Promise<CryptoKey | undefined> {
  if (text === undefined || !base64Key.test(text)) return undefined;
  const bytes = Buffer.from(text, 'base64');
  if (bytes.length !== keyBytes || bytes.toString('base64') !== text) return undefined;
  try {
    return await crypto.subtle.importKey('raw', bytes, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
  } catch {
    return undefined;
  } finally {
    bytes.fill(0);
  }
}

export async function sealSession(key: CryptoKey, accountKey: string, session: string): Promise<Uint8Array> {
  const iv = crypto.getRandomValues(new Uint8Array(nonceBytes));
  const ciphertext = new Uint8Array(
    await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv, additionalData: associatedData(accountKey) },
      key,
      new TextEncoder().encode(session),
    ),
  );
  const sealed = new Uint8Array(1 + nonceBytes + ciphertext.length);
  sealed[0] = version;
  sealed.set(iv, 1);
  sealed.set(ciphertext, 1 + nonceBytes);
  return sealed;
}

export async function openSession(key: CryptoKey, accountKey: string, sealed: Uint8Array): Promise<string | undefined> {
  if (sealed.length < 1 + nonceBytes + tagBytes || sealed[0] !== version) return undefined;
  try {
    const iv = sealed.slice(1, 1 + nonceBytes);
    const plain = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv, additionalData: associatedData(accountKey) },
      key,
      sealed.slice(1 + nonceBytes),
    );
    return new TextDecoder('utf-8', { fatal: true }).decode(plain);
  } catch {
    return undefined;
  }
}
