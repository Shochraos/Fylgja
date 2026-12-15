import type { ColourScheme } from './colour-schemes';
import { schemeCookie } from './scheme-cookie';

/** Shows `scheme` on the page and remembers it for the next first paint. */
export function applyScheme(scheme: ColourScheme): void {
  document.documentElement.dataset.scheme = scheme;
  // biome-ignore lint/suspicious/noDocumentCookie: the Cookie Store API exists only in secure contexts, and the app may be served over plain http on a LAN; the value is one of seven fixed names.
  document.cookie = schemeCookie(scheme, window.location.protocol === 'https:');
}
