// Response headers of the page server: the per-request CSP nonce, the page CSP
// and the security headers every frontend response carries.

const nonceBytes = 16;

/** A fresh 128-bit nonce, base64, for one page response. */
export function newNonce(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(nonceBytes));
  return btoa(String.fromCharCode(...bytes));
}

/**
 * The page CSP. `style-src-attr 'unsafe-inline'` admits the `style` attributes
 * that server-rendered shadcn/Radix markup carries (CSS variables); style
 * attributes cannot run script.
 */
export function pageCsp(nonce: string): string {
  return [
    "default-src 'self'",
    `script-src 'nonce-${nonce}' 'strict-dynamic'`,
    `style-src 'self' 'nonce-${nonce}'`,
    "style-src-attr 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self'",
    "connect-src 'self'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join('; ');
}

/** The set Hono's `secureHeaders` gives the API, apart from its CSP. */
export const securityHeaders: Readonly<Record<string, string>> = Object.freeze({
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Cross-Origin-Opener-Policy': 'same-origin',
});
