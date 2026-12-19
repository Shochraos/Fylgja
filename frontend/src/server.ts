import { fileURLToPath } from 'node:url';
import handler from '@tanstack/react-start/server-entry';
import type { ColourScheme } from './lib/colour-schemes';
import { schemeFromCookieHeader } from './lib/scheme-cookie';
import { newNonce, pageCsp, securityHeaders } from './server/page-headers';
import { listStaticFiles, staticCacheControl } from './server/static-files';

// Start's server entry. In production its default export `{ fetch }` answers
// every non-API request: an exact hit in the built client files, or a page
// rendered with a fresh CSP nonce. In dev Vite serves files and pages carry no
// CSP, because Vite injects inline scripts. Pages in both carry the colour
// scheme of the `fylgja_scheme` cookie, so the first paint has the right colours.

let staticFiles: Promise<ReadonlyMap<string, string>> | undefined;

function builtClientFiles(): Promise<ReadonlyMap<string, string>> {
  // `dist/server/server.js` -> `dist/client/`.
  staticFiles ??= listStaticFiles(fileURLToPath(new URL('../client/', import.meta.url)));
  return staticFiles;
}

function withHeaders(response: Response, headers: Readonly<Record<string, string>>): Response {
  const copy = new Response(response.body, response);
  for (const [name, value] of Object.entries(headers)) copy.headers.set(name, value);
  return copy;
}

async function staticFile(request: Request): Promise<Response | undefined> {
  if (request.method !== 'GET' && request.method !== 'HEAD') return undefined;
  // The raw path, decoded nothing: only an exact entry of the listing matches.
  const { pathname } = new URL(request.url);
  const file = (await builtClientFiles()).get(pathname);
  if (file === undefined) return undefined;
  const body = Bun.file(file);
  return new Response(request.method === 'HEAD' ? null : body, {
    headers: {
      ...securityHeaders,
      'Content-Type': body.type,
      'Content-Length': String(body.size),
      'Cache-Control': staticCacheControl(pathname),
    },
  });
}

async function page(request: Request): Promise<Response> {
  const nonce = newNonce();
  const response = await handler.fetch(request, { context: { nonce, ...schemeContext(request) } });
  return withHeaders(response, { ...securityHeaders, 'Content-Security-Policy': pageCsp(nonce), 'Cache-Control': 'no-store' });
}

/** The request context part that names the cookie's colour scheme, if any. */
function schemeContext(request: Request): { scheme?: ColourScheme } {
  const scheme = schemeFromCookieHeader(request.headers.get('cookie'));
  return scheme === undefined ? {} : { scheme };
}

async function fetch(request: Request): Promise<Response> {
  if (import.meta.env.DEV) return handler.fetch(request, { context: schemeContext(request) });
  return (await staticFile(request)) ?? page(request);
}

export default { fetch };
