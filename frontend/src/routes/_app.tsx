import { createFileRoute, Outlet, useRouterState } from '@tanstack/react-router';
import { AuthLayout } from '@/components/auth/AuthLayout';
import { FailureAlert } from '@/components/auth/FailureAlert';
import { Redirect } from '@/components/auth/Redirect';
import { AppShell } from '@/components/shell/AppShell';
import { ShellSkeleton } from '@/components/shell/ShellSkeleton';
import { Button } from '@/components/ui/button';
import { reasonOf } from '@/lib/api-errors';
import { messageFor } from '@/lib/auth-messages';
import { signInSearch, useMe, useSetupState } from '@/lib/session';

// The session gate of every app route. It renders its routes inside the app
// shell only for a signed-in user without a pending forced password change;
// otherwise it sends the browser to setup, sign-in or the password change.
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
  return (
    <AppShell>
      <Outlet />
    </AppShell>
  );
}

function LoadFailure({ error, retry }: { readonly error: unknown; readonly retry: () => void }) {
  return (
    <AuthLayout title="Finance Tracker could not load">
      <div className="flex flex-col gap-6">
        <FailureAlert message={messageFor(reasonOf(error))} />
        <Button type="button" className="w-full" onClick={retry}>
          Try again
        </Button>
      </div>
    </AuthLayout>
  );
}
