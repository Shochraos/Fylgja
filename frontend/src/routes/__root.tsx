import { QueryClientProvider } from '@tanstack/react-query';
import { createRootRouteWithContext, HeadContent, Outlet, Scripts, useRouter } from '@tanstack/react-router';
import { ThemeProvider } from 'next-themes';
import { type ReactNode, useEffect } from 'react';
import { PageNotFound } from '@/components/states/PageNotFound';
import { pageScheme } from '@/lib/page-scheme';
import { watchSessionReasons } from '@/lib/session';
import type { RouterContext } from '@/router';
import appCss from '@/styles/app.css?url';

export const Route = createRootRouteWithContext<RouterContext>()({
  head: () => ({
    meta: [{ charSet: 'utf-8' }, { name: 'viewport', content: 'width=device-width, initial-scale=1' }, { title: 'Fylgja' }],
    links: [
      { rel: 'stylesheet', href: appCss },
      { rel: 'icon', href: '/favicon.ico', sizes: '32x32' },
      { rel: 'icon', href: '/favicon.svg', type: 'image/svg+xml' },
      { rel: 'apple-touch-icon', href: '/apple-touch-icon.png' },
    ],
  }),
  shellComponent: RootDocument,
  component: RootComponent,
  notFoundComponent: PageNotFound,
});

function RootDocument({ children }: { children: ReactNode }) {
  const nonce = useRouter().options.ssr?.nonce;
  return (
    // next-themes sets the `dark` class on <html> before hydration; the colour
    // scheme comes from the page server, and the app changes both later.
    <html lang="en" data-scheme={pageScheme()} suppressHydrationWarning>
      <head>
        <HeadContent />
      </head>
      <body>
        <ThemeProvider attribute="class" defaultTheme="system" enableSystem {...(nonce === undefined ? {} : { nonce })}>
          {children}
        </ThemeProvider>
        <Scripts />
      </body>
    </html>
  );
}

function RootComponent() {
  const { queryClient } = Route.useRouteContext();
  const router = useRouter();
  // Any query or mutation that answers `signInRequired` or
  // `passwordChangeRequired` moves the user to the screen that resolves it.
  useEffect(() => watchSessionReasons({ queryClient, router }), [queryClient, router]);
  return (
    <QueryClientProvider client={queryClient}>
      <Outlet />
    </QueryClientProvider>
  );
}
