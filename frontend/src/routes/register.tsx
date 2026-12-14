import { createFileRoute, Link, useNavigate } from '@tanstack/react-router';
import { AuthLayout } from '@/components/auth/AuthLayout';
import { LoadFailure } from '@/components/auth/LoadFailure';
import { NewUserForm } from '@/components/auth/NewUserForm';
import { Redirect } from '@/components/auth/Redirect';
import { Button } from '@/components/ui/button';
import { reasonOf } from '@/lib/api-errors';
import { useAuthOptions, useRegister } from '@/lib/session';

// Registration of a local member: open only while the sign-in options say so.
export const Route = createFileRoute('/register')({
  ssr: false,
  head: () => ({ meta: [{ title: 'Create account · Finance Tracker' }] }),
  component: RegisterPage,
});

function RegisterPage() {
  const options = useAuthOptions();
  const register = useRegister();
  const navigate = useNavigate();

  if (options.data === undefined)
    return options.isError ? <LoadFailure error={options.error} retry={() => void options.refetch()} /> : null;
  if (!options.data.registration && !register.isSuccess) return <Redirect to="/sign-in" />;

  return (
    <AuthLayout title="Create an account">
      <div className="flex flex-col gap-6">
        <NewUserForm
          submitLabel="Create account"
          busyLabel="Creating account"
          pending={register.isPending || register.isSuccess}
          failed={register.isError ? reasonOf(register.error) : undefined}
          onSubmit={(input) => register.mutate(input, { onSuccess: () => void navigate({ to: '/', replace: true }) })}
        />
        <p className="text-center text-sm text-muted-foreground">
          Already have an account?{' '}
          <Button asChild variant="link">
            <Link to="/sign-in">Sign in</Link>
          </Button>
        </p>
      </div>
    </AuthLayout>
  );
}
