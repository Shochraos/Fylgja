import { type AccountTransfers, type Category, type UncategorizedIncome, useCategories, useSpending } from '@/lib/category-reads';
import { useLocale } from '@/lib/locale';
import { useShownAmount } from '@/lib/shown-amount';
import { askedAccounts, type SpendingAccounts } from '@/lib/spending-accounts';
import { coverage } from '@/lib/spending-coverage';
import { rangeText } from '@/lib/spending-labels';
import type { PeriodRange } from '@/lib/spending-periods';
import { chooseCurrency, chooseIncomeCurrency, type SpendingShape, shapeSpending, spendingCurrencies } from '@/lib/spending-shape';
import type { CategoriesViewOptions } from '@/lib/view-options';

interface PeriodSpendingOptions {
  /** The user's own bank accounts; without any counted one, nothing is read. */
  readonly accounts: SpendingAccounts;
  readonly range: PeriodRange;
  readonly today: string;
  /** The Categories page's stored options, for the grouping. */
  readonly options: CategoriesViewOptions;
  /**
   * The currency the user chose. While it is `null` or has no figures: the one with the largest spending, or with the
   * largest uncategorised income in a period without totals.
   */
  readonly currency: string | null;
}

export interface PeriodSpending {
  /** `undefined` until the totals and the categories are read. */
  readonly figures:
    | {
        /** The period's figures in one currency; `null` when there is no currency to show. */
        readonly shape: SpendingShape | null;
        /** The period's uncategorised inflow in that currency. */
        readonly income: readonly UncategorizedIncome[];
        /** The period's transfers on every owned account. */
        readonly transfers: readonly AccountTransfers[];
        readonly categories: readonly Category[];
      }
    | undefined;
  /** The currency shown, and every currency the period has totals in, or uncategorised income while it has no totals. */
  readonly currency: string | null;
  readonly currencies: readonly string[];
  /** “from 1–18 November”. */
  readonly period: string;
  /**
   * “€2,822.92 spent from 1–18 November”. A period with only income has figures but nothing spent, which is said only
   * when the period is covered; `null` when there is nothing to say.
   */
  readonly description: string | null;
  /** Why the first read that failed did; `null` while none has. */
  readonly error: Error | null;
  /** Reads again what failed. */
  readonly retry: () => void;
}

/** What the counted accounts spent in a period, by category and in one currency. */
export function usePeriodSpending({ accounts, range, today, options, currency: chosen }: PeriodSpendingOptions): PeriodSpending {
  const locale = useLocale();
  const shown = useShownAmount();
  const spending = useSpending(range, { accounts: askedAccounts(accounts), enabled: accounts.counted.length > 0 });
  const categories = useCategories();

  const totals = spending.data?.totals ?? [];
  const uncategorized = spending.data?.uncategorizedIncome ?? [];
  const currencies = spendingCurrencies(totals.length > 0 ? totals : uncategorized);
  const currency =
    chosen !== null && currencies.includes(chosen) ? chosen : (chooseCurrency(totals) ?? chooseIncomeCurrency(uncategorized));
  const income = uncategorized.filter((item) => item.currency === currency);
  const shape =
    currency === null || categories.data === undefined
      ? null
      : shapeSpending(totals, {
          currency,
          groupSmallShares: options.groupSmallShares,
          categories: categories.data.categories,
        });
  const period = `from ${rangeText(range.from, range.labelTo, locale, today)}`;
  const description =
    shape === null
      ? null
      : shape.slices.length > 0
        ? `${shown(shape.totalMinor.toString(), shape.currency)} spent ${period}`
        : (shape.income.length > 0 || income.length > 0) && coverage(accounts.counted, range, today).state !== 'partial'
          ? `Nothing spent ${period}`
          : null;

  return {
    figures:
      spending.data === undefined || categories.data === undefined
        ? undefined
        : { shape, income, transfers: spending.data.transfers, categories: categories.data.categories },
    currency,
    currencies,
    period,
    description,
    error: spending.error ?? categories.error,
    retry: () => {
      if (spending.isError) void spending.refetch();
      if (categories.isError) void categories.refetch();
    },
  };
}
