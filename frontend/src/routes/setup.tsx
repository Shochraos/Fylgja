import { createFileRoute, useNavigate } from '@tanstack/react-router';
import { AuthLayout } from '@/components/auth/AuthLayout';
import { LoadFailure } from '@/components/auth/LoadFailure';
import { NewUserForm } from '@/components/auth/NewUserForm';
import { Redirect } from '@/components/auth/Redirect';
import { reasonOf } from '@/lib/api-errors';
import { useSetup, useSetupState } from '@/lib/session';

// First-run setup: open only while the API says the first admin is missing.
export const Route = createFileRoute('/setup')({
  ssr: false,
  head: () => ({ meta: [{ title: 'Set up · Finance Tracker' }] }),
  component: SetupPage,
});

function SetupPage() {
  const state = useSetupState();
  const setup = useSetup();
  const navigate = useNavigate();

  if (state.data === undefined) return state.isError ? <LoadFailure error={state.error} retry={() => void state.refetch()} /> : null;
  if (!state.data.needed && !setup.isSuccess) return <Redirect to="/sign-in" />;

  return (
    <AuthLayout title="Create the first admin account">
      <NewUserForm
        submitLabel="Create admin account"
        busyLabel="Creating account"
        pending={setup.isPending || setup.isSuccess}
        failed={setup.isError ? reasonOf(setup.error) : undefined}
        onSubmit={(input) => setup.mutate(input, { onSuccess: () => void navigate({ to: '/', replace: true }) })}
      />
    </AuthLayout>
  );
}
