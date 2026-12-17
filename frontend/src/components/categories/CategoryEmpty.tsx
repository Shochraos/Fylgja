import { Link } from '@tanstack/react-router';
import { CalendarClockIcon, LandmarkIcon } from 'lucide-react';
import type { ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty';
import { useLocale } from '@/lib/locale';
import type { Coverage } from '@/lib/spending-coverage';
import { type CoverageSubject, coverageText, dayText } from '@/lib/spending-labels';
import type { DayRange } from '@/lib/spending-periods';

// The empty states the Categories page's cards share: a titled block with an
// icon, and the branch of a user without a bank account of their own (ruling 19).

interface EmptyBlockProps {
  readonly icon: ReactNode;
  readonly title: string;
  readonly description?: string;
  readonly children?: ReactNode;
}

export function EmptyBlock({ icon, title, description, children }: EmptyBlockProps) {
  return (
    <Empty>
      <EmptyMedia>{icon}</EmptyMedia>
      <EmptyHeader>
        <EmptyTitle role="heading" aria-level={3}>
          {title}
        </EmptyTitle>
        {description === undefined ? null : <EmptyDescription>{description}</EmptyDescription>}
      </EmptyHeader>
      {children}
    </Empty>
  );
}

interface NotSyncedYetProps {
  /** The coverage of a period that is not fully synced. */
  readonly coverage: Extract<Coverage, { state: 'partial' }>;
  readonly range: DayRange;
  readonly today: string;
  readonly subject: CoverageSubject;
  /** Whether to say which days are synced; `false` where a coverage note above says it. */
  readonly described?: boolean;
}

/** Nothing found in a period that is not fully synced: not confirmed empty, only not synced yet. */
export function NotSyncedYet({ coverage, range, today, subject, described = true }: NotSyncedYetProps) {
  const locale = useLocale();
  const needed = range.to < today ? range.to : today;
  const description =
    !described || coverage.to === null
      ? undefined
      : coverage.to < needed
        ? `Bookings after ${dayText(coverage.to, locale, today)} are not synced yet`
        : (coverageText(coverage, locale, today, subject) ?? undefined);
  return (
    <EmptyBlock
      icon={<CalendarClockIcon aria-hidden="true" strokeWidth={1.75} />}
      title="Not synced yet"
      {...(description === undefined ? {} : { description })}
    />
  );
}

/** Items, but no bank account of the user's own: nothing to sum or list. */
export function NoOwnAccounts() {
  return (
    <EmptyBlock icon={<LandmarkIcon aria-hidden="true" strokeWidth={1.75} />} title="No bank accounts of your own">
      <EmptyContent>
        <Button asChild variant="outline" size="sm">
          <Link to="/settings/banks">Banks and sync</Link>
        </Button>
      </EmptyContent>
    </EmptyBlock>
  );
}
