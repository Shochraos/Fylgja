import { ErrorAlert } from '@/components/states/ErrorAlert';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { Spinner } from '@/components/ui/spinner';
import { reasonOf } from '@/lib/api-errors';
import { messageFor } from '@/lib/auth-messages';
import { useForecastModel, useUpdateForecast } from '@/lib/forecast-model';

/**
 * Under the choices of the spending basis: that the model did not answer in the last run, and the button that asks for a
 * new one. Nothing while the model is not enabled. The page follows the run.
 */
export function UpdateForecast() {
  const model = useForecastModel();
  const { ask, asking } = useUpdateForecast();
  if (model.data === undefined) {
    return model.isError ? (
      <ErrorAlert
        title="Forecast model could not be loaded"
        message={messageFor(reasonOf(model.error))}
        onRetry={() => void model.refetch()}
      />
    ) : (
      <Skeleton role="status" aria-busy="true" aria-label="Forecast model, loading" className="h-8 w-36" />
    );
  }
  const { enabled, running, failed } = model.data;
  if (!enabled) return null;
  const busy = running || asking;
  return (
    <>
      {failed ? <p className="text-sm text-muted-foreground">The model did not answer</p> : null}
      <Button type="button" variant="outline" size="sm" className="self-start" aria-disabled={busy} onClick={ask}>
        {busy ? <Spinner aria-hidden="true" /> : null}
        {busy ? 'Updating forecast' : 'Update forecast'}
      </Button>
    </>
  );
}
