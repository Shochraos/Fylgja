const issuerMaximum = 2048;
const clientIdMaximum = 255;
const clientSecretMaximum = 1024;
const labelMaximum = 100;
const loopbackHosts = ['localhost', '127.0.0.1'];
const loneSurrogate = /\p{Surrogate}/u;

function boundedText(value: unknown, maximum: number): string | undefined {
  if (typeof value !== 'string' || loneSurrogate.test(value)) return undefined;
  const trimmed = value.trim();
  const length = [...trimmed].length;
  return length >= 1 && length <= maximum ? trimmed : undefined;
}

function allowedScheme(url: URL): boolean {
  return url.protocol === 'https:' || (url.protocol === 'http:' && loopbackHosts.includes(url.hostname));
}

export function parseOidcIssuer(value: unknown): URL | undefined {
  const text = boundedText(value, issuerMaximum);
  if (text === undefined || !URL.canParse(text)) return undefined;
  const url = new URL(text);
  const plain = url.username === '' && url.password === '' && url.search === '' && url.hash === '';
  return plain && allowedScheme(url) ? url : undefined;
}

export function parseOidcClientId(value: unknown): string | undefined {
  return boundedText(value, clientIdMaximum);
}

export function parseOidcLabel(value: unknown): string | undefined {
  return boundedText(value, labelMaximum);
}

export function isValidOidcClientSecret(value: unknown): value is string {
  return typeof value === 'string' && !loneSurrogate.test(value) && value.length >= 1 && value.length <= clientSecretMaximum;
}
