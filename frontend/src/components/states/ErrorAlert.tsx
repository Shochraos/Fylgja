import { CircleAlertIcon, RefreshCwIcon } from 'lucide-react';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';

interface ErrorAlertProps {
  /** What failed: "Sync status could not be loaded". */
  readonly title: string;
  /** A fixed message from `messageFor`; never server or bank text. */
  readonly message: string;
  readonly onRetry: () => void;
}

/** A region that failed to load: what failed, that the data is safe, and a retry. */
export function ErrorAlert({ title, message, onRetry }: ErrorAlertProps) {
  return (
    <Alert variant="destructive">
      <CircleAlertIcon aria-hidden="true" strokeWidth={1.75} />
      <AlertTitle>{title}</AlertTitle>
      <AlertDescription>
        <p>{message} Your data is safe.</p>
        <Button type="button" variant="outline" size="sm" className="mt-2" onClick={onRetry}>
          <RefreshCwIcon aria-hidden="true" strokeWidth={1.75} />
          Try again
        </Button>
      </AlertDescription>
    </Alert>
  );
}
