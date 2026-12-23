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
 * Instance settings → Forecast: whether the model forecasts the cash of every
 * user. Saved on change; a failed save turns the switch back.
 */
export function ForecastSettings({ forecastModel }: { readonly forecastModel: boolean }) {
  const save = useSaveAdminSettings();
  const id = useId();
  const pending = save.isPending ? save.variables.forecastModel : undefined;
  return (
    <AdminCard title="Forecast">
      <CardContent>
        <FieldGroup>
          <Field orientation="horizontal">
            <FieldContent>
              <FieldLabel htmlFor={id}>Forecast with the Chronos model</FieldLabel>
              <FieldDescription id={`${id}-description`}>
                Needs about 700 MB of free memory while it runs. Without it, Fylgja uses averages.
              </FieldDescription>
            </FieldContent>
            <Switch
              id={id}
              aria-describedby={`${id}-description`}
              checked={pending ?? forecastModel}
              onCheckedChange={(checked) => {
                // One save at a time: a click while one runs changes nothing.
                if (!save.isPending) save.mutate({ forecastModel: checked });
              }}
            />
          </Field>
          {save.isError ? <FailureAlert message={messageFor(reasonOf(save.error))} /> : null}
        </FieldGroup>
      </CardContent>
    </AdminCard>
  );
}
