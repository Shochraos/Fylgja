import { FileUpIcon } from 'lucide-react';
import { useId, useState } from 'react';
import { FailureAlert } from '@/components/auth/FailureAlert';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Field, FieldError, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Spinner } from '@/components/ui/spinner';
import { type TrackedKind, trackedKinds } from '@/lib/account-kinds';
import { reasonOf } from '@/lib/api-errors';
import { messageFor } from '@/lib/auth-messages';
import { isBankLabel } from '@/lib/bank-label';
import type { ListedEntry } from '@/lib/bank-listing';
import {
  defaultNameOf,
  groupedIban,
  listedAccountKind,
  listedDetailOf,
  listedTitleOf,
  type TrackedItem,
  trackedItemOf,
} from '@/lib/listing-entry';
import type { BankLogin } from '@/lib/sync-state';
import { useTrackEntry } from '@/lib/tracked-items';
import { type ImportAccount, ImportHistoryDialog } from './ImportHistoryDialog';
import { KindSelect } from './KindSelect';
import { UntrackDialog } from './UntrackDialog';

interface ListingEntryRowProps {
  readonly login: BankLogin;
  readonly entry: ListedEntry;
}

/**
 * One entry of the listing: checked while tracked. Checking an untracked entry
 * tracks it with the name typed (or the suggested one) and, where ING gave no
 * kind, the kind chosen; unchecking a tracked one asks first. A tracked account
 * that has not been read yet offers Import history.
 */
export function ListingEntryRow({ login, entry }: ListingEntryRowProps) {
  const id = useId();
  const ids = { title: `${id}-title`, detail: `${id}-detail`, box: `${id}-box`, name: `${id}-name`, kind: `${id}-kind` };
  const track = useTrackEntry();
  const [name, setName] = useState('');
  const [kind, setKind] = useState<TrackedKind | undefined>(undefined);
  const [refusal, setRefusal] = useState<'kind' | 'name' | null>(null);
  // The item as it was when the confirmation opened: the list may drop it before the dialog has closed.
  const [untracking, setUntracking] = useState<TrackedItem | null>(null);
  // The account as it was when Import history opened: the import's reread drops the button.
  const [importAccount, setImportAccount] = useState<ImportAccount | null>(null);
  const [importing, setImporting] = useState(false);

  const item = trackedItemOf(login, entry);
  const elsewhere = entry.tracked && item === undefined;
  const notReadYet = item?.kind === 'account' && login.accounts.some((account) => account.id === item.id && account.through === null);
  const choosable = entry.supported && !entry.tracked;
  const needsKind = entry.entryKind === 'account' && entry.bankKind === null;
  const suggested = defaultNameOf(entry, kind ?? listedAccountKind(entry));
  const detail = [item === undefined || entry.iban === null ? null : groupedIban(entry.iban), listedDetailOf(entry)]
    .filter((part) => part !== null && part !== '')
    .join(' · ');
  const failure = track.isError ? reasonOf(track.error) : undefined;
  const kindError = refusal === 'kind' || failure === 'kindRequired' ? messageFor('kindRequired') : undefined;
  const nameError = refusal === 'name' || failure === 'displayNameInvalid' ? messageFor('displayNameInvalid') : undefined;
  const otherFailure = failure === undefined || failure === 'kindRequired' || failure === 'displayNameInvalid' ? undefined : failure;

  const startTracking = () => {
    track.reset();
    const displayName = name.trim() === '' ? suggested : name.trim();
    const refused = needsKind && kind === undefined ? 'kind' : isBankLabel(displayName) ? null : 'name';
    setRefusal(refused);
    if (refused !== null) return;
    if (entry.entryKind === 'depot') {
      track.mutate({ loginId: login.id, entryKind: 'depot', depotNumber: entry.depotNumber ?? '', displayName });
      return;
    }
    track.mutate({
      loginId: login.id,
      entryKind: 'account',
      iban: entry.iban ?? '',
      displayName,
      ...(kind === undefined || !needsKind ? {} : { kind }),
    });
  };

  return (
    <li aria-labelledby={ids.title} className="flex gap-3 py-3">
      <Checkbox
        id={ids.box}
        className="mt-0.5"
        checked={entry.tracked || track.isPending}
        disabled={!entry.supported || elsewhere || track.isPending}
        aria-describedby={ids.detail}
        onCheckedChange={(checked) => {
          if (checked === true) startTracking();
          else if (item !== undefined) setUntracking(item);
        }}
      />
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <label
          id={ids.title}
          htmlFor={ids.box}
          data-disabled={entry.supported ? undefined : true}
          className="flex items-center gap-2 text-sm leading-snug font-medium data-disabled:text-muted-foreground"
        >
          <span className="min-w-0 break-words">{item?.displayName ?? listedTitleOf(entry)}</span>
          {track.isPending ? <Spinner aria-hidden="true" /> : null}
        </label>
        <p id={ids.detail} className="text-xs text-muted-foreground tabular-nums">
          {detail}
        </p>
        {entry.supported ? null : <p className="text-sm text-muted-foreground">Finance Tracker can't read this account yet.</p>}
        {elsewhere ? <p className="text-sm text-muted-foreground">Tracked through another bank login.</p> : null}
        {notReadYet && item !== undefined ? (
          <div className="mt-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => {
                setImportAccount({ id: item.id, displayName: item.displayName });
                setImporting(true);
              }}
            >
              <FileUpIcon aria-hidden="true" strokeWidth={1.75} />
              Import history
            </Button>
          </div>
        ) : null}
        {choosable ? (
          <div className="mt-2 grid gap-3 sm:grid-cols-2">
            <Field>
              <FieldLabel htmlFor={ids.name}>Name (optional)</FieldLabel>
              <Input
                id={ids.name}
                type="text"
                autoComplete="off"
                value={name}
                placeholder={suggested}
                disabled={track.isPending}
                onChange={(event) => setName(event.target.value)}
                aria-invalid={nameError === undefined ? undefined : true}
                aria-describedby={nameError === undefined ? undefined : `${ids.name}-error`}
              />
              {nameError === undefined ? null : <FieldError id={`${ids.name}-error`}>{nameError}</FieldError>}
            </Field>
            {needsKind ? (
              <Field>
                <FieldLabel htmlFor={ids.kind}>Kind</FieldLabel>
                <KindSelect
                  id={ids.kind}
                  options={trackedKinds}
                  value={kind}
                  onChange={(chosen) => {
                    setKind(chosen);
                    if (refusal === 'kind') setRefusal(null);
                  }}
                  errorId={kindError === undefined ? undefined : `${ids.kind}-error`}
                />
                {kindError === undefined ? null : <FieldError id={`${ids.kind}-error`}>{kindError}</FieldError>}
              </Field>
            ) : null}
          </div>
        ) : null}
        {otherFailure === undefined ? null : (
          <div className="mt-2">
            <FailureAlert message={messageFor(otherFailure)} />
          </div>
        )}
      </div>
      <ImportHistoryDialog accounts={importAccount === null ? [] : [importAccount]} open={importing} onOpenChange={setImporting} />
      <UntrackDialog
        loginId={login.id}
        item={untracking}
        onOpenChange={(open) => {
          if (!open) setUntracking(null);
        }}
      />
    </li>
  );
}
