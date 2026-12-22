import { createFileRoute } from '@tanstack/react-router';
import { GoalBoard } from '@/components/goals/GoalBoard';
import { ErrorAlert } from '@/components/states/ErrorAlert';
import { SectionSkeleton } from '@/components/states/SectionSkeleton';
import { useRefreshAfterRuns } from '@/hooks/use-refresh-after-runs';
import { reasonOf } from '@/lib/api-errors';
import { messageFor } from '@/lib/auth-messages';
import { useOverview } from '@/lib/dashboard-reads';
import { goalAccounts } from '@/lib/goal-accounts';
import { useGoals } from '@/lib/goal-reads';

// The user's savings goals. The overview names the accounts a goal can count on.
export const Route = createFileRoute('/_app/goals')({
  ssr: false,
  head: () => ({ meta: [{ title: 'Goals · Fylgja' }] }),
  staticData: { title: 'Goals' },
  component: Goals,
});

function Goals() {
  useRefreshAfterRuns();
  const goals = useGoals();
  // The accounts do not depend on the counted buckets; these are the dashboard's defaults.
  const overview = useOverview({ investments: true, liabilities: true });
  if (goals.data !== undefined && overview.data !== undefined) {
    return <GoalBoard goals={goals.data} accounts={goalAccounts(overview.data)} />;
  }
  const failed = [goals, overview].filter((read) => read.data === undefined && read.isError);
  const [first] = failed;
  if (first === undefined) return <SectionSkeleton label="Goals" />;
  return (
    <ErrorAlert
      title="Goals could not be loaded"
      message={messageFor(reasonOf(first.error))}
      onRetry={() => {
        for (const read of failed) void read.refetch();
      }}
    />
  );
}
