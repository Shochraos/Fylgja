import type { NetWorthHistory, Overview } from './dashboard-reads';

// The figures the net worth card derives from the API's answers. Amounts stay
// minor-unit strings summed with `bigint`; shares are rounded once.

export type NetWorthTotal = Overview['netWorth']['totals'][number];
type Split = NetWorthTotal['split'];
type OverviewItem =
  | Overview['banks'][number]['items'][number]
  | Overview['manual'][number]['items'][number]
  | Overview['shared'][number]['items'][number];

export interface HistoryBar {
  readonly day: string;
  readonly amountMinor: string;
  /** The point leaves out items without a balance on its day. */
  readonly partial: boolean;
}

/**
 * The history's bars in `currency`. Points before the first one with a total
 * in `currency` (before the first sync) are dropped; a later point without
 * such a total counts as zero.
 */
export function historyBars(points: NetWorthHistory['points'], currency: string): HistoryBar[] {
  const bars: HistoryBar[] = [];
  for (const { day, totals, missing } of points) {
    const total = totals.find((entry) => entry.currency === currency);
    if (total === undefined && bars.length === 0) continue;
    bars.push({ day, amountMinor: total?.amountMinor ?? '0', partial: missing.length > 0 });
  }
  return bars;
}

export interface AllocationShares {
  readonly cash: number;
  readonly savings: number;
  readonly investments: number;
}

const positive = (amount: Split['cash']): bigint => {
  const minor = amount === null ? 0n : BigInt(amount.amountMinor);
  return minor > 0n ? minor : 0n;
};

/** Each asset bucket's whole-percent share of the assets; negative and absent buckets count as 0. */
export function allocationShares(split: Split): AllocationShares {
  const cash = positive(split.cash);
  const savings = positive(split.savings);
  const investments = positive(split.investments);
  const assets = cash + savings + investments;
  // Half up: (2 · 100 · part + whole) / (2 · whole).
  const share = (part: bigint) => (assets === 0n ? 0 : Number((part * 200n + assets) / (2n * assets)));
  return { cash: share(cash), savings: share(savings), investments: share(investments) };
}

function overviewItems(overview: Overview): OverviewItem[] {
  return [
    ...overview.banks.flatMap(({ items }) => items),
    ...overview.manual.flatMap(({ items }) => items),
    ...overview.shared.flatMap(({ items }) => items),
  ];
}

/** A holding in the investments bucket: a bank depot or a manual securities account. */
function isHolding(item: OverviewItem): boolean {
  return item.kind === 'depot' || (item.kind === 'manual' && item.accountKind === 'securities');
}

/** The holding's currency; `null` for a depot that reports no figure, which may hold any. */
function holdingCurrency(item: OverviewItem): string | null {
  if (item.kind === 'manual' || item.kind === 'account') return item.currency;
  return item.value?.currency ?? item.paidIn?.currency ?? item.gain?.currency ?? null;
}

/**
 * The paid-in amount and gain of the counted holdings in `currency`, summed
 * exactly; `null` without such a holding or when one of them lacks either figure.
 */
export function depotPaidIn(overview: Overview, currency: string): { paidIn: string; gain: string } | null {
  const holdings = overviewItems(overview).filter((item) => {
    if (!item.counted || !isHolding(item)) return false;
    const held = holdingCurrency(item);
    return held === null || held === currency;
  });
  if (holdings.length === 0) return null;
  let paidIn = 0n;
  let gain = 0n;
  for (const item of holdings) {
    if (item.kind === 'account' || item.paidIn === null || item.gain === null) return null;
    paidIn += BigInt(item.paidIn.amountMinor);
    gain += BigInt(item.gain.amountMinor);
  }
  return { paidIn: paidIn.toString(), gain: gain.toString() };
}

/** The names of the items `ids` names, in that order; an ID the overview does not list is skipped. */
export function itemNames(overview: Overview, ids: readonly string[]): string[] {
  const names = new Map(overviewItems(overview).map((item) => [item.id, item.displayName]));
  return ids.flatMap((id) => {
    const name = names.get(id);
    return name === undefined ? [] : [name];
  });
}

/** The last day of the month before `today`'s (`YYYY-MM-DD`). */
export function previousMonthEnd(today: string): string {
  const [year = 0, month = 0] = today.split('-').map(Number);
  return new Date(Date.UTC(year, month - 1, 0)).toISOString().slice(0, 10);
}
