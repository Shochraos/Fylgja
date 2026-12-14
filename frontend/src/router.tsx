import { QueryClient } from '@tanstack/react-query';
import { createRouter } from '@tanstack/react-router';
import { createIsomorphicFn, getGlobalStartContext } from '@tanstack/react-start';
import { reasonOf } from './lib/api-errors';
import { routeTree } from './routeTree.gen';

export interface RouterContext {
  queryClient: QueryClient;
}

declare module '@tanstack/react-start' {
  interface Register {
    // `src/server.ts` passes a fresh nonce with every page request in production;
    // in dev it passes none and pages carry no CSP.
    server: { requestContext: { nonce?: string } };
  }
}

// On the server the nonce comes from the request context; in the browser the
// router reads it back from the `csp-nonce` meta tag that `HeadContent` renders,
// so scripts and styles the router adds after hydration carry it too.
const requestNonce = createIsomorphicFn()
  .server((): string | undefined => getGlobalStartContext()?.nonce)
  .client((): string | undefined => document.querySelector<HTMLMetaElement>('meta[property="csp-nonce"]')?.content || undefined);

const defaultRetries = 3;

/**
 * A failed query is tried again only when a second try may pass: a network
 * error or a server error. A refusal with an API reason (`signInRequired`,
 * `passwordChangeRequired`, …) fails at once, so the session handling reacts
 * without waiting for retries.
 */
function retryQuery(failureCount: number, error: unknown): boolean {
  const reason = reasonOf(error);
  return failureCount < defaultRetries && (reason === 'unknown' || reason === 'internalError');
}

// `routeTree.gen.ts` registers this router's type with Start.
export function getRouter(nonce: string | undefined = requestNonce()) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: retryQuery } } });
  return createRouter({
    routeTree,
    context: { queryClient } satisfies RouterContext,
    scrollRestoration: true,
    ...(nonce === undefined ? {} : { ssr: { nonce } }),
  });
}
