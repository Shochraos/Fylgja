import { createFileRoute, Link, useNavigate } from '@tanstack/react-router';
import type { FormEvent } from 'react';
import { AuthLayout } from '@/components/auth/AuthLayout';
import { FailureAlert } from '@/components/auth/FailureAlert';
import { submittedText } from '@/components/auth/form-failure';
import { PasswordField } from '@/components/auth/PasswordField';
import { Redirect } from '@/components/auth/Redirect';
import { SubmitButton } from '@/components/auth/SubmitButton';
import { TextField } from '@/components/auth/TextField';
import { Button } from '@/components/ui/button';
import { FieldGroup, FieldSeparator } from '@/components/ui/field';
import { reasonOf } from '@/lib/api-errors';
import { messageFor } from '@/lib/auth-messages';
import { safeRedirect } from '@/lib/safe-redirect';
import { useAuthOptions, useSetupState, useSignIn } from '@/lib/session';

interface SignInSearch {
  /** Where to go after signing in; checked by `safeRedirect`. */
  readonly redirect?: string;
  /** A reason code from a failed OIDC callback. */
  readonly error?: string;
}

export const Route = createFileRoute('/sign-in')({
  ssr: false,
  validateSearch: (search: Record<string, unknown>): SignInSearch => ({
    ...(typeof search.redirect === 'string' ? { redirect: search.redirect } : {}),
    ...(typeof search.error === 'string' ? { error: search.error } : {}),
  }),
  head: () => ({ meta: [{ title: 'Sign in · Finance Tracker' }] }),
  component: SignInPage,
});

function SignInPage() {
  const search = Route.useSearch();
  const navigate = useNavigate();
  const setup = useSetupState();
  const options = useAuthOptions();
  const signIn = useSignIn();

  if (setup.data?.needed === true) return <Redirect to="/setup" />;

  // Wrong credentials belong to no single field, so every failure shows above
  // the form, in place of an OIDC callback error from the URL.
  const failed = signIn.isError ? reasonOf(signIn.error) : search.error;
  const alert = failed === undefined ? undefined : messageFor(failed);
  const oidc = options.data?.oidc ?? null;

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    signIn.mutate(
      { username: submittedText(form, 'username'), password: submittedText(form, 'password') },
      { onSuccess: () => void navigate({ href: safeRedirect(search.redirect), replace: true }) },
    );
  };

  return (
    <AuthLayout title="Sign in">
      <div className="flex flex-col gap-6">
        <form className="flex flex-col gap-6" onSubmit={submit}>
          {alert === undefined ? null : <FailureAlert message={alert} />}
          <FieldGroup>
            <TextField name="username" label="Username" autoComplete="username" />
            <PasswordField name="password" label="Password" autoComplete="current-password" />
          </FieldGroup>
          <SubmitButton label="Sign in" busyLabel="Signing in" pending={signIn.isPending} />
        </form>
        {oidc === null ? null : (
          <>
            <FieldSeparator>or</FieldSeparator>
            {/* A full-page navigation: the API answers with a redirect to the provider. */}
            <Button asChild variant="outline" className="w-full">
              <a href="/api/auth/oidc/start">Sign in with {oidc.label}</a>
            </Button>
          </>
        )}
        {options.data?.registration === true ? (
          <p className="text-center text-sm text-muted-foreground">
            No account yet?{' '}
            <Button asChild variant="link">
              <Link to="/register">Create account</Link>
            </Button>
          </p>
        ) : null}
      </div>
    </AuthLayout>
  );
}
