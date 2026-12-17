import { createFileRoute, Outlet, useRouterState } from '@tanstack/react-router';
import { LoadFailure } from '@/components/auth/LoadFailure';
import { Redirect } from '@/components/auth/Redirect';
import { AppShell } from '@/components/shell/AppShell';
import { ShellSkeleton } from '@/components/shell/ShellSkeleton';
import { ShownToast } from '@/components/shell/ShownToast';
import { ToastProvider, ToastViewport } from '@/components/ui/toast';
import { useStartPageRedirect } from '@/hooks/use-start-page-redirect';
import { signInSearch, useMe, useSetupState } from '@/lib/session';
import type { EntryLocation, StartPage } from '@/lib/start-page';

// The session gate of every app route. It renders its routes inside the app
// shell only for a signed-in user without a pending forced password change;
// otherwise it sends the browser to setup, sign-in or the password change.
// When the signed-in app first shows `/`, it opens the account's start page.
// Client-only, so the server never calls the API: it renders the shell skeleton.
export const Route = createFileRoute('/_app')({
  ssr: false,
  pendingComponent: ShellSkeleton,
  component: AppGate,
});

function AppGate() {
  const me = useMe();
  const signedOut = me.data === null && !me.isFetching;
  const setup = useSetupState({ enabled: signedOut });
  // The location this gate rendered for. `useLocation` already shows a pending
  // navigation's target, which would make the sign-in redirect point at itself.
  const location = useRouterState({ select: (state) => state.resolvedLocation ?? state.location });

  if (me.data === undefined) return me.isError ? <LoadFailure error={me.error} retry={() => void me.refetch()} /> : <ShellSkeleton />;
  if (me.data === null) {
    if (!signedOut || setup.data === undefined)
      return setup.isError ? <LoadFailure error={setup.error} retry={() => void setup.refetch()} /> : null;
    if (setup.data.needed) return <Redirect to="/setup" />;
    // An OIDC callback failure lands on `/?error=<reason>`; signed out, the sign-in page shows it.
    const callbackError = location.pathname === '/' ? location.search.error : undefined;
    return <Redirect to="/sign-in" search={callbackError === undefined ? signInSearch(location.href) : { error: callbackError }} />;
  }
  if (me.data.user.mustChangePassword) return <Redirect to="/change-password" />;
  const entry: EntryLocation = { pathname: location.pathname, error: location.pathname === '/' ? location.search.error : undefined };
  return <SignedInApp location={entry} startPage={me.data.preferences.startPage} />;
}

/** How long a toast stays, in milliseconds; hovering or focusing it pauses the time. */
const toastDuration = 6000;

/** The app shell and its one toast, once the start page (if any) has replaced the first `/`. */
function SignedInApp({ location, startPage }: { readonly location: EntryLocation; readonly startPage: StartPage }) {
  const startPath = useStartPageRedirect(location, startPage);
  if (startPath !== undefined)
    return (
      <>
        <ShellSkeleton />
        <Redirect to={startPath} />
      </>
    );
  return (
    <ToastProvider duration={toastDuration} swipeDirection="right">
      <AppShell>
        <Outlet />
      </AppShell>
      <ShownToast />
      <ToastViewport />
    </ToastProvider>
  );
}
