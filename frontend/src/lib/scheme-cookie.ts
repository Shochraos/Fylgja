import { type ColourScheme, isColourScheme } from './colour-schemes';

// The `fylgja_scheme` cookie: the account's colour scheme as this browser last saw
// it, so the page server can render it on the first paint. It holds a scheme
// name and nothing else; the page server ignores any other value.

export const schemeCookieName = 'fylgja_scheme';

const oneYearSeconds = 31_536_000;

/** The scheme named by the first `fylgja_scheme` entry of a `Cookie` header, if it is a known one. */
export function schemeFromCookieHeader(header: string | null): ColourScheme | undefined {
  if (header === null) return undefined;
  for (const entry of header.split(';')) {
    const separator = entry.indexOf('=');
    if (separator === -1 || entry.slice(0, separator).trim() !== schemeCookieName) continue;
    const value = entry.slice(separator + 1).trim();
    return isColourScheme(value) ? value : undefined;
  }
  return undefined;
}

/** The `document.cookie` assignment that stores `scheme`. */
export function schemeCookie(scheme: ColourScheme, secure: boolean): string {
  return `${schemeCookieName}=${scheme}; Path=/; Max-Age=${oneYearSeconds}; SameSite=Lax${secure ? '; Secure' : ''}`;
}
