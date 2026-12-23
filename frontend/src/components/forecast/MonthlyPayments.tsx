import { CheckIcon, EllipsisIcon, RotateCcwIcon, Undo2Icon, XIcon } from 'lucide-react';
import { type RefObject, useId, useLayoutEffect, useRef } from 'react';
import { FailureAlert } from '@/components/auth/FailureAlert';
import { RowMenuAction } from '@/components/settings/banks/RowMenuAction';
import { PagePanelSection } from '@/components/shell/PagePanel';
import { Button } from '@/components/ui/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { Item, ItemActions, ItemContent, ItemDescription, ItemTitle } from '@/components/ui/item';
import { reasonOf } from '@/lib/api-errors';
import { messageFor } from '@/lib/auth-messages';
import type { ReadyForecast } from '@/lib/forecast-reads';
import { type MonthlyPayment, type RecurringChoice, useChoosePayment, useShownPayments } from '@/lib/recurring-choices';
import { useShownChange } from '@/lib/shown-amount';
import { cn } from '@/lib/utils';

// The panel's monthly payments on the cash accounts, the dismissed ones last.
// A row's menu confirms or dismisses its payment or takes the choice back. A
// choice shows at once. Taking it back can end a row, whose focus then goes on
// to the next one.

export function MonthlyPayments({ forecast }: { readonly forecast: ReadyForecast }) {
  const heading = useRef<HTMLHeadingElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const { choose, error } = useChoosePayment();
  const payments = useShownPayments(forecast.recurring.filter(({ cash }) => cash));
  const listed = [...payments.filter(({ choice }) => choice !== 'dismissed'), ...payments.filter(({ choice }) => choice === 'dismissed')];
  const follow = useMenuFocus(
    heading,
    list,
    listed.map(({ id }) => id),
  );

  return (
    <PagePanelSection title="Monthly payments" headingRef={heading}>
      {error === null ? null : <FailureAlert message={messageFor(reasonOf(error))} />}
      {listed.length === 0 ? (
        <p className="text-sm text-muted-foreground">No monthly payments found</p>
      ) : (
        <ul ref={list} className="-mx-2 flex flex-col gap-0.5">
          {listed.map((payment) => (
            <PaymentRow
              key={payment.id}
              payment={payment}
              currency={forecast.currency}
              onChoose={(choice) => follow(payment.id, choose({ id: payment.id, choice }))}
            />
          ))}
        </ul>
      )}
    </PagePanelSection>
  );
}

interface Followed {
  readonly index: number;
  /** The row's menu button. */
  readonly control: HTMLElement;
}

/**
 * Keeps the focus in the list when a choice takes its row away: the menu button of the row in its place or of the nearest
 * one gets it, else the heading. The returned function follows a row until its menu button has gone or `write` ends.
 */
function useMenuFocus(heading: RefObject<HTMLElement | null>, list: RefObject<HTMLElement | null>, listed: readonly string[]) {
  const followed = useRef<Followed | null>(null);

  const menuButtonOf = (id: string) => list.current?.querySelector<HTMLElement>(`[data-payment="${CSS.escape(id)}"]`) ?? null;

  useLayoutEffect(() => {
    const from = followed.current;
    if (from === null || from.control.isConnected) return;
    followed.current = null;
    const dropped = document.activeElement === null || document.activeElement === document.body;
    if (!dropped) return;
    const nearest = listed[from.index] ?? listed.at(-1);
    const button = nearest === undefined ? null : menuButtonOf(nearest);
    (button ?? heading.current)?.focus();
  });

  return (id: string, write: Promise<unknown>) => {
    const control = menuButtonOf(id);
    const from = control === null ? null : { index: listed.indexOf(id), control };
    followed.current = from;
    // React Query shows the end of a write in a task of its own, which comes before this one.
    const release = () =>
      setTimeout(() => {
        if (followed.current === from) followed.current = null;
      });
    write.then(release, release);
  };
}

/** What a row says under the payment's name. */
function paymentLine({ dayOfMonth, choice }: MonthlyPayment): string {
  if (choice === 'dismissed') return 'Dismissed';
  return choice === 'confirmed' ? `Day ${dayOfMonth} · Confirmed` : `Day ${dayOfMonth}`;
}

interface PaymentRowProps {
  readonly payment: MonthlyPayment;
  readonly currency: string;
  readonly onChoose: (choice: RecurringChoice) => void;
}

function PaymentRow({ payment, currency, onChoose }: PaymentRowProps) {
  const titleId = useId();
  const shownChange = useShownChange();
  const { amountMinor, choice } = payment;
  const name = payment.name === '' ? 'No description' : payment.name;
  const dismissed = choice === 'dismissed';
  return (
    <li aria-labelledby={titleId}>
      <Item size="dense">
        <ItemContent>
          <ItemTitle id={titleId} title={name}>
            {dismissed ? <span className="block truncate text-muted-foreground">{name}</span> : name}
          </ItemTitle>
          <ItemDescription>{paymentLine(payment)}</ItemDescription>
        </ItemContent>
        <ItemActions>
          <span
            className={cn(
              'font-medium tabular-nums',
              dismissed ? 'text-muted-foreground' : !amountMinor.startsWith('-') && 'text-positive',
            )}
          >
            {shownChange(amountMinor, currency)}
          </span>
          <PaymentMenu id={payment.id} name={name} choice={choice} onChoose={onChoose} />
        </ItemActions>
      </Item>
    </li>
  );
}

interface PaymentMenuProps {
  readonly id: string;
  readonly name: string;
  readonly choice: RecurringChoice;
  readonly onChoose: (choice: RecurringChoice) => void;
}

function PaymentMenu({ id, name, choice, onChoose }: PaymentMenuProps) {
  // The choice takes effect once the menu has closed and its button has the focus again, so the list can follow the row.
  const chosen = useRef<RecurringChoice | undefined>(undefined);
  const choose = (next: RecurringChoice) => () => {
    chosen.current = next;
  };
  return (
    // Not modal: a modal menu locks the scrolling with a style element, which the page's policy refuses.
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild>
        <Button type="button" variant="ghost" size="icon-sm" aria-label={`Actions for ${name}`} data-payment={id}>
          <EllipsisIcon aria-hidden="true" strokeWidth={1.75} />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        className="w-48"
        onCloseAutoFocus={() => {
          const next = chosen.current;
          chosen.current = undefined;
          if (next !== undefined) onChoose(next);
        }}
      >
        {choice === null ? <RowMenuAction icon={CheckIcon} label="Confirm" onSelect={choose('confirmed')} /> : null}
        {choice === 'dismissed' ? null : <RowMenuAction icon={XIcon} label="Dismiss" onSelect={choose('dismissed')} />}
        {choice === 'confirmed' ? <RowMenuAction icon={Undo2Icon} label="Undo confirmation" onSelect={choose(null)} /> : null}
        {choice === 'dismissed' ? <RowMenuAction icon={RotateCcwIcon} label="Restore" onSelect={choose(null)} /> : null}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
