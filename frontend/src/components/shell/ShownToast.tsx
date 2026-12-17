import { CircleAlertIcon, CircleCheckIcon } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Toast, ToastAction, ToastTitle } from '@/components/ui/toast';
import { closeToast, useShownToast } from '@/lib/toast';

// The toast `showToast` asked for, inside the layout's toast provider. Keyed
// by its ID, so a replacement is a new toast with its own timer.

/** Whether the focus sits on the toast list, where Radix puts it when a toast with the focus closes, or nowhere. */
function focusStranded(): boolean {
  const active = document.activeElement;
  return active === null || active === document.body || active.closest('[data-slot="toast-viewport"]') !== null;
}

export function ShownToast() {
  const toast = useShownToast();
  if (toast === null) return null;
  const { id, title, tone, action } = toast;
  const Icon = tone === 'success' ? CircleCheckIcon : CircleAlertIcon;
  return (
    <Toast
      key={id}
      onOpenChange={(open) => {
        if (!open) closeToast(id);
      }}
    >
      <Icon
        aria-hidden="true"
        strokeWidth={1.75}
        className={tone === 'success' ? 'mt-0.5 size-4 shrink-0 text-positive' : 'mt-0.5 size-4 shrink-0 text-destructive'}
      />
      <ToastTitle className="min-w-0 flex-1 self-center">{title}</ToastTitle>
      {action === undefined ? null : (
        <ToastAction altText={action.label} asChild>
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              action.onAction();
              const { returnFocus } = action;
              if (returnFocus === undefined) return;
              // After Radix's own close handler, which runs after this one and moves the focus to the toast list.
              window.setTimeout(() => {
                if (focusStranded()) returnFocus();
              }, 0);
            }}
          >
            {action.label}
          </Button>
        </ToastAction>
      )}
    </Toast>
  );
}
