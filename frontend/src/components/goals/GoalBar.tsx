import type { CSSProperties } from 'react';

interface GoalBarProps {
  /** What is saved in whole percent of the target; `null` while amounts are hidden, which leaves the bar empty. */
  readonly percent: number | null;
  /** The same in words: the amounts and the percentage. */
  readonly text: string;
}

/** How much of a goal is saved; full from 100 percent on. */
export function GoalBar({ percent, text }: GoalBarProps) {
  const share = percent === null ? undefined : Math.min(percent, 100);
  return (
    <div
      role="progressbar"
      aria-label="Saved"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={share}
      aria-valuetext={text}
      className="h-2 overflow-hidden rounded-full bg-muted"
    >
      <div className="h-full w-(--share) rounded-full bg-chart-1" style={{ '--share': `${share ?? 0}%` } as CSSProperties} />
    </div>
  );
}
