import { CircleCheckIcon } from 'lucide-react';
import { type FormEvent, useId, useState } from 'react';
import { FailureAlert } from '@/components/auth/FailureAlert';
import { FullText } from '@/components/FullText';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Field, FieldDescription, FieldGroup, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Spinner } from '@/components/ui/spinner';
import { reasonOf } from '@/lib/api-errors';
import { messageFor } from '@/lib/auth-messages';
import { formatFullDay } from '@/lib/format';
import { type HistoryImport, useImportHistory } from '@/lib/history-import';
import { useLocale } from '@/lib/locale';

/** An account the file can go to. */
export interface ImportAccount {
  readonly id: string;
  readonly displayName: string;
}

interface ImportHistoryDialogProps {
  /** The accounts to choose from; with one there is nothing to choose. */
  readonly accounts: readonly ImportAccount[];
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
}

/**
 * "Import history": a CSV export of one of `accounts`, sent with Import. The
 * chosen file and the answer live in the form, which unmounts when the dialog
 * closes, so reopening starts empty.
 */
export function ImportHistoryDialog({ accounts, open, onOpenChange }: ImportHistoryDialogProps) {
  return (
    <Dialog open={open && accounts.length > 0} onOpenChange={onOpenChange}>
      {/* With one account the description names it; with several the picker does. */}
      <DialogContent {...(accounts.length === 1 ? {} : { 'aria-describedby': undefined })}>
        {accounts.length > 0 ? <ImportForm accounts={accounts} /> : null}
      </DialogContent>
    </Dialog>
  );
}

/**
 * "Added 42 bookings from 2 Dec 2025 to 30 Nov 2026."; each date stays on one line. The count is plain digits like
 * the app's other counts: Chromium formats en-DE numbers with a `.` separator but amounts with `,`.
 */
function ResultLine({ result, locale }: { readonly result: HistoryImport; readonly locale: string }) {
  if (result.from === null || result.to === null) return 'Nothing new. These bookings are already stored.';
  return (
    <>
      Added {result.added} {result.added === 1 ? 'booking' : 'bookings'} from{' '}
      <span className="whitespace-nowrap">{formatFullDay(result.from, locale)}</span> to{' '}
      <span className="whitespace-nowrap">{formatFullDay(result.to, locale)}</span>.
    </>
  );
}

/** The message of a failed import; a busy bank login (`syncRunning`) reads as the running sync that holds it. */
function failureMessage(error: unknown): string {
  const reason = reasonOf(error);
  return messageFor(reason === 'syncRunning' ? 'runInProgress' : reason);
}

function ImportForm({ accounts }: { readonly accounts: readonly ImportAccount[] }) {
  const locale = useLocale();
  const importing = useImportHistory();
  const [accountId, setAccountId] = useState(accounts[0]?.id ?? '');
  const [file, setFile] = useState<File | null>(null);
  const id = useId();
  const ids = { account: `${id}-account`, file: `${id}-file`, fileDescription: `${id}-file-description` };
  const only = accounts.length === 1 ? accounts[0] : undefined;

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (file === null || importing.isPending) return;
    importing.mutate({ accountId, file });
  };

  return (
    <form className="flex min-w-0 flex-col gap-4" onSubmit={submit}>
      <DialogHeader>
        <DialogTitle>Import history</DialogTitle>
        {only === undefined ? null : <DialogDescription>{only.displayName}</DialogDescription>}
      </DialogHeader>
      <FieldGroup>
        {only === undefined ? (
          <Field>
            <FieldLabel htmlFor={ids.account}>Account</FieldLabel>
            <Select
              value={accountId}
              onValueChange={(chosen) => {
                setAccountId(chosen);
                importing.reset();
              }}
            >
              <SelectTrigger id={ids.account} className="w-full">
                <FullText>
                  <SelectValue />
                </FullText>
              </SelectTrigger>
              <SelectContent>
                {accounts.map((account) => (
                  <SelectItem key={account.id} value={account.id}>
                    {account.displayName}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
        ) : null}
        <Field>
          <FieldLabel htmlFor={ids.file}>CSV export</FieldLabel>
          <Input
            id={ids.file}
            type="file"
            accept=".csv,text/csv"
            aria-describedby={ids.fileDescription}
            onChange={(event) => {
              setFile(event.currentTarget.files?.[0] ?? null);
              importing.reset();
            }}
          />
          <FieldDescription id={ids.fileDescription}>The account's CSV export from ING online banking.</FieldDescription>
        </Field>
      </FieldGroup>
      {importing.isError ? <FailureAlert message={failureMessage(importing.error)} /> : null}
      {importing.isSuccess ? (
        <Alert role="status">
          <CircleCheckIcon aria-hidden="true" strokeWidth={1.75} />
          <AlertDescription>
            <ResultLine result={importing.data} locale={locale} />
          </AlertDescription>
        </Alert>
      ) : null}
      <DialogFooter>
        <DialogClose asChild>
          <Button type="button" variant="outline">
            Close
          </Button>
        </DialogClose>
        <Button type="submit" aria-disabled={file === null || importing.isPending}>
          {importing.isPending ? <Spinner aria-hidden="true" /> : null}
          {importing.isPending ? 'Importing' : 'Import'}
        </Button>
      </DialogFooter>
    </form>
  );
}
