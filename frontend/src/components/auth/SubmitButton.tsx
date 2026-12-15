import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';

interface SubmitButtonProps {
  readonly label: string;
  /** Replaces the label while the request runs ("Sign in" becomes "Signing in"). */
  readonly busyLabel: string;
  readonly pending: boolean;
}

/** The full-width submit button of an auth form, with the mockup's busy state. */
export function SubmitButton({ label, busyLabel, pending }: SubmitButtonProps) {
  return (
    <Button type="submit" className="w-full" aria-disabled={pending}>
      {pending ? <Spinner aria-hidden="true" /> : null}
      {pending ? busyLabel : label}
    </Button>
  );
}
