import { QueryClient } from '@tanstack/react-query';
import { createRouter } from '@tanstack/react-router';
import { createIsomorphicFn, getGlobalStartContext } from '@tanstack/react-start';
import { shouldRetry } from './lib/api-errors';
import type { ColourScheme } from './lib/colour-schemes';
import { routeTree } from './routeTree.gen';

export interface RouterContext {
  queryClient: QueryClient;
}

declare module '@tanstack/react-start' {
  interface Register {
    // `src/server.ts` passes a fresh nonce with every page request in production;
    // in dev it passes none and pages carry no CSP. `scheme` is the colour
    // scheme of the request's `fylgja_scheme` cookie, if it names a known one.
    server: { requestContext: { nonce?: string; scheme?: ColourScheme } };
  }
}

// On the server the nonce comes from the request context; in the browser the
// router reads it back from the `csp-nonce` meta tag that `HeadContent` renders,
// so scripts and styles the router adds after hydration carry it too.
const requestNonce = createIsomorphicFn()
  .server((): string | undefined => getGlobalStartContext()?.nonce)
  .client((): string | undefined => document.querySelector<HTMLMetaElement>('meta[property="csp-nonce"]')?.content || undefined);

// `routeTree.gen.ts` registers this router's type with Start.
export function getRouter(nonce: string | undefined = requestNonce()) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: shouldRetry } } });
  return createRouter({
    routeTree,
    context: { queryClient } satisfies RouterContext,
    scrollRestoration: true,
    ...(nonce === undefined ? {} : { ssr: { nonce } }),
  });
}
