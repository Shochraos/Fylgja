import { RepeatIcon } from 'lucide-react';
import { useId, useRef, useState } from 'react';
import { FailureAlert } from '@/components/auth/FailureAlert';
import { PagePanelSection } from '@/components/shell/PagePanel';
import { ErrorAlert } from '@/components/states/ErrorAlert';
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { Spinner } from '@/components/ui/spinner';
import { FocusReturnContext } from '@/hooks/focus-return';
import { reasonOf } from '@/lib/api-errors';
import { messageFor } from '@/lib/auth-messages';
import { todayInBerlin } from '@/lib/berlin-day';
import { type Category, type SpendingTotal, useCategories, useSpending } from '@/lib/category-reads';
import { useDeleteCategory } from '@/lib/category-writes';
import { useOverview } from '@/lib/dashboard-reads';
import { useLocale } from '@/lib/locale';
import { ownedBankAccounts } from '@/lib/owned-bank-accounts';
import { useShownAmount } from '@/lib/shown-amount';
import { askedAccounts, spendingAccounts } from '@/lib/spending-accounts';
import { monthDays } from '@/lib/spending-periods';
import { chooseCurrency } from '@/lib/spending-shape';
import { CategoryCreateForm } from './CategoryCreateForm';
import { BuiltInRow, CategoryRow, type EditStart } from './CategoryRow';

// The panel's category manager (spec, Right panel): the create row, the own
// categories by name with this month's booked count and amount over the
// accounts the charts count (ruling 11; Uncategorized counts outgoing bookings only,
// ruling 12), one row edited at a time, Delete behind a confirmation, and the
// built-ins apart. Transfer is never spending, so it shows no figures.

type Figures = (categoryId: string | null) => string | undefined;

/** This month's figures per category as “<count> this month · <amount>” in the month's main currency. */
function useMonthFigures(): Figures {
  // The page reads the overview with these buckets already. It decides which accounts count, so the figures wait for it.
  const overview = useOverview({ investments: true, liabilities: true });
  const accounts = overview.data === undefined ? undefined : spendingAccounts(ownedBankAccounts(overview.data));
  const month = useSpending(monthDays(todayInBerlin().slice(0, 7)), {
    accounts: accounts === undefined ? null : askedAccounts(accounts),
    enabled: accounts !== undefined,
  });
  const shown = useShownAmount();
  const totals = month.data?.totals;
  if (accounts === undefined || totals === undefined) return () => undefined;
  // Nothing is spent yet when there are no totals.
  const currency = chooseCurrency(totals) ?? accounts.counted[0]?.currency;
  if (currency === undefined) return () => undefined;
  return (categoryId) => {
    const total: SpendingTotal | undefined = totals.find((item) => item.categoryId === categoryId && item.currency === currency);
    return `${total?.count ?? 0} this month · ${shown(total?.spentMinor ?? '0', currency)}`;
  };
}

interface Edit {
  readonly id: string;
  readonly start: EditStart;
}

export function CategoryManager() {
  const categories = useCategories();
  const heading = useRef<HTMLHeadingElement>(null);
  // A deleted row's menu button is gone: its dialog returns the focus to the heading.
  const focusHeading = () => heading.current?.focus();
  return (
    <FocusReturnContext value={focusHeading}>
      <PagePanelSection title="Categories" headingRef={heading}>
        {categories.data === undefined ? (
          categories.isError ? (
            <ErrorAlert
              title="Categories could not be loaded"
              message={messageFor(reasonOf(categories.error))}
              onRetry={() => void categories.refetch()}
            />
          ) : (
            <ManagerSkeleton />
          )
        ) : (
          <ManagerBody categories={categories.data.categories} />
        )}
      </PagePanelSection>
    </FocusReturnContext>
  );
}

function ManagerBody({ categories }: { readonly categories: readonly Category[] }) {
  const locale = useLocale();
  const figures = useMonthFigures();
  const [edit, setEdit] = useState<Edit | null>(null);
  const [refocus, setRefocus] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<Category | null>(null);
  const own = categories
    .filter((category) => category.builtIn === null)
    .sort((a, b) => a.name.localeCompare(b.name, locale, { sensitivity: 'base' }));
  const transfer = categories.find((category) => category.builtIn === 'transfer');
  // Transfer is drawn with its icon, never its colour: only the own categories' colours are in use.
  const coloursOf = (others: readonly Category[]) => new Set(others.map(({ colour }) => colour));

  return (
    <>
      <CategoryCreateForm categories={categories} />
      {own.length === 0 ? null : (
        <ul aria-label="Your categories" className="-mx-2 flex flex-col gap-0.5">
          {own.map((category) => (
            <CategoryRow
              key={category.id}
              category={category}
              figures={figures(category.id)}
              editing={edit?.id === category.id ? edit.start : null}
              used={coloursOf(own.filter(({ id }) => id !== category.id))}
              refocus={refocus === category.id}
              onEdit={(start) => setEdit({ id: category.id, start })}
              onEditDone={() => {
                setEdit(null);
                setRefocus(category.id);
              }}
              onRefocused={() => setRefocus(null)}
              onDelete={() => setDeleting(category)}
            />
          ))}
        </ul>
      )}
      <BuiltIns transfer={transfer} figures={figures} />
      <DeleteCategoryDialog target={deleting} onClose={() => setDeleting(null)} />
    </>
  );
}

function BuiltIns({ transfer, figures }: { readonly transfer: Category | undefined; readonly figures: Figures }) {
  const headingId = useId();
  return (
    <div>
      <h3 id={headingId} className="mb-1 text-xs font-medium text-muted-foreground">
        Built in
      </h3>
      <ul aria-labelledby={headingId} className="-mx-2 flex flex-col gap-0.5">
        <BuiltInRow
          name="Uncategorized"
          figures={figures(null)}
          mark={<span aria-hidden="true" className="size-2.5 rounded-full bg-muted-foreground/40" />}
        />
        {transfer === undefined ? null : (
          <BuiltInRow
            name={transfer.name}
            figures={undefined}
            mark={<RepeatIcon aria-hidden="true" strokeWidth={1.75} className="size-3 text-muted-foreground" />}
          />
        )}
      </ul>
    </div>
  );
}

interface DeleteCategoryDialogProps {
  /** The category to delete; `null` closes the dialog. */
  readonly target: Category | null;
  readonly onClose: () => void;
}

function DeleteCategoryDialog({ target, onClose }: DeleteCategoryDialogProps) {
  const remove = useDeleteCategory();
  // The name stays while the dialog fades out.
  const [shown, setShown] = useState(target);
  if (target !== null && target !== shown) setShown(target);
  const confirm = () => {
    if (target === null || remove.isPending) return;
    remove.mutate(target.id, {
      onSuccess: () => {
        remove.reset();
        onClose();
      },
    });
  };

  return (
    <AlertDialog
      open={target !== null}
      onOpenChange={(open) => {
        if (open || remove.isPending) return;
        remove.reset();
        onClose();
      }}
    >
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Delete {shown?.name}?</AlertDialogTitle>
          <AlertDialogDescription>Its bookings go back to Uncategorized.</AlertDialogDescription>
        </AlertDialogHeader>
        {remove.isError ? <FailureAlert message={messageFor(reasonOf(remove.error))} /> : null}
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          {/* A plain button: the dialog stays open while the deletion runs and when it fails. */}
          <Button type="button" variant="destructive" aria-disabled={remove.isPending} onClick={confirm}>
            {remove.isPending ? <Spinner aria-hidden="true" /> : null}
            Delete category
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

function ManagerSkeleton() {
  return (
    <div role="status" aria-busy="true" aria-label="Categories, loading" className="flex flex-col gap-3">
      <Skeleton className="h-9 w-full" />
      <Skeleton className="h-4 w-3/4" />
      <Skeleton className="h-4 w-2/3" />
      <Skeleton className="h-4 w-3/4" />
    </div>
  );
}
