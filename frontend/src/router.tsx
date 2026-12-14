import { QueryClient } from '@tanstack/react-query';
import { createRouter } from '@tanstack/react-router';
import { getGlobalStartContext } from '@tanstack/react-start';
import { routeTree } from './routeTree.gen';

export interface RouterContext {
  queryClient: QueryClient;
}

declare module '@tanstack/react-start' {
  interface Register {
    // The page server entry (Task 2) passes a fresh nonce with every request.
    server: { requestContext: { nonce?: string } };
  }
}

// On the server the nonce comes from the request context; in the browser the
// router reads it back from the `csp-nonce` meta tag that `HeadContent` renders.
function requestNonce(): string | undefined {
  return getGlobalStartContext()?.nonce;
}

// `routeTree.gen.ts` registers this router's type with Start.
export function getRouter(nonce: string | undefined = requestNonce()) {
  const queryClient = new QueryClient();
  return createRouter({
    routeTree,
    context: { queryClient } satisfies RouterContext,
    scrollRestoration: true,
    ...(nonce === undefined ? {} : { ssr: { nonce } }),
  });
}
