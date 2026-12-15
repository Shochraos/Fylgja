import type { CSSProperties } from 'react';
import { allocationShares, type NetWorthTotal } from '@/lib/net-worth-figures';
import { cn } from '@/lib/utils';

// The assets of one net-worth total as one bar: cash, savings and investments,
// each as wide as its whole-percent share. Liabilities are not assets.

export const assetBuckets = [
  { key: 'cash', label: 'Cash', swatch: 'bg-chart-1' },
  { key: 'savings', label: 'Savings', swatch: 'bg-chart-4' },
  { key: 'investments', label: 'Investments', swatch: 'bg-chart-2' },
] as const;

/** Whether the bucket holds a positive amount. */
function holds(amount: NetWorthTotal['split']['cash']): boolean {
  return amount !== null && BigInt(amount.amountMinor) > 0n;
}

export function AllocationBar({ split }: { readonly split: NetWorthTotal['split'] }) {
  const shares = allocationShares(split);
  const parts = assetBuckets.filter(({ key }) => holds(split[key]));
  if (parts.length === 0) return null;
  const label = `Assets: ${parts.map(({ key }) => `${shares[key]} percent ${key}`).join(', ')}`;
  return (
    <div role="img" aria-label={label} className="flex h-2.5 gap-0.5 overflow-hidden rounded-full">
      {parts.map(({ key, swatch }) => (
        // A share rounded to 0 keeps a sliver, so a held bucket never vanishes.
        <span
          key={key}
          className={cn('min-w-0.5 grow-(--share) basis-0', swatch)}
          style={{ '--share': Math.max(shares[key], 1) } as CSSProperties}
        />
      ))}
    </div>
  );
}
