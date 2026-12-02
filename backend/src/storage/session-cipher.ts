const keyBytes = 32;
const ivBytes = 12;
const tagBytes = 16;
const version = 1;
const additionalData = new TextEncoder().encode('finance-tracker:session:v1');
const base64Key = /^[A-Za-z0-9+/]{43}=$/;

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

export async function sealSession(key: CryptoKey, session: string): Promise<Uint8Array> {
  const iv = crypto.getRandomValues(new Uint8Array(ivBytes));
  const ciphertext = new Uint8Array(
    await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData }, key, new TextEncoder().encode(session)),
  );
  const sealed = new Uint8Array(1 + ivBytes + ciphertext.length);
  sealed[0] = version;
  sealed.set(iv, 1);
  sealed.set(ciphertext, 1 + ivBytes);
  return sealed;
}

export async function openSession(key: CryptoKey, sealed: Uint8Array): Promise<string | undefined> {
  if (sealed.length < 1 + ivBytes + tagBytes || sealed[0] !== version) return undefined;
  try {
    const iv = sealed.slice(1, 1 + ivBytes);
    const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv, additionalData }, key, sealed.slice(1 + ivBytes));
    return new TextDecoder('utf-8', { fatal: true }).decode(plain);
  } catch {
    return undefined;
  }
}
