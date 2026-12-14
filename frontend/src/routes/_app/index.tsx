import { createFileRoute, useNavigate } from '@tanstack/react-router';
import { useEffect, useState } from 'react';
import { FailureAlert } from '@/components/auth/FailureAlert';
import { messageFor } from '@/lib/auth-messages';

// Temporary placeholder; Task 5 replaces it with the dashboard inside the shell.
// A failed OIDC link lands here signed in as `/?error=<reason>`: the alert stays
// while the param leaves the URL, so a reload does not show it again.
export const Route = createFileRoute('/_app/')({
  ssr: false,
  validateSearch: (search: Record<string, unknown>): { error?: string } =>
    typeof search.error === 'string' ? { error: search.error } : {},
  component: Home,
});

function Home() {
  const { error } = Route.useSearch();
  const [shownError] = useState(error);
  const navigate = useNavigate();

  useEffect(() => {
    if (error !== undefined) void navigate({ to: '/', search: {}, replace: true });
  }, [error, navigate]);

  return (
    <main className="flex flex-col gap-4 p-6">
      <h1 className="text-xl font-semibold tracking-tight">Finance Tracker</h1>
      {shownError === undefined ? null : <FailureAlert message={messageFor(shownError)} />}
    </main>
  );
}
