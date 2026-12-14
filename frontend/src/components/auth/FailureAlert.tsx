import { CircleAlertIcon } from 'lucide-react';
import { Alert, AlertDescription } from '@/components/ui/alert';

/** A destructive alert with one fixed failure message from `messageFor`. */
export function FailureAlert({ message }: { readonly message: string }) {
  return (
    <Alert variant="destructive">
      <CircleAlertIcon aria-hidden="true" strokeWidth={1.75} />
      <AlertDescription>{message}</AlertDescription>
    </Alert>
  );
}
