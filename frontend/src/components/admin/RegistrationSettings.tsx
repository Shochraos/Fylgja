import { useId } from 'react';
import { FailureAlert } from '@/components/auth/FailureAlert';
import { CardContent } from '@/components/ui/card';
import { Field, FieldContent, FieldDescription, FieldGroup, FieldLabel } from '@/components/ui/field';
import { Switch } from '@/components/ui/switch';
import { useSaveAdminSettings } from '@/lib/admin-settings';
import { reasonOf } from '@/lib/api-errors';
import { messageFor } from '@/lib/auth-messages';
import { AdminCard } from './AdminCard';

/**
 * Instance settings → Registration: one switch, saved on change. It shows the
 * new position while the save runs and the saved one after it, so a failed
 * save turns it back.
 */
export function RegistrationSettings({ registrationOpen }: { readonly registrationOpen: boolean }) {
  const save = useSaveAdminSettings();
  const id = useId();
  const pending = save.isPending ? save.variables.registrationOpen : undefined;
  return (
    <AdminCard title="Registration">
      <CardContent>
        <FieldGroup>
          <Field orientation="horizontal">
            <FieldContent>
              <FieldLabel htmlFor={id}>Open registration</FieldLabel>
              <FieldDescription>Anyone who can reach Finance Tracker can create an account, also through single sign-on.</FieldDescription>
            </FieldContent>
            <Switch
              id={id}
              checked={pending ?? registrationOpen}
              onCheckedChange={(checked) => {
                // One save at a time: a click while one runs changes nothing.
                if (!save.isPending) save.mutate({ registrationOpen: checked });
              }}
            />
          </Field>
          {save.isError ? <FailureAlert message={messageFor(reasonOf(save.error))} /> : null}
        </FieldGroup>
      </CardContent>
    </AdminCard>
  );
}
