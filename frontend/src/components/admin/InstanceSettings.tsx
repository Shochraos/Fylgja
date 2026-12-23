import { ErrorAlert } from '@/components/states/ErrorAlert';
import { SectionSkeleton } from '@/components/states/SectionSkeleton';
import { useAdminSettings } from '@/lib/admin-settings';
import { reasonOf } from '@/lib/api-errors';
import { messageFor } from '@/lib/auth-messages';
import { BankAccessSettings } from './BankAccessSettings';
import { ForecastSettings } from './ForecastSettings';
import { RegistrationSettings } from './RegistrationSettings';
import { SingleSignOnSettings } from './SingleSignOnSettings';

/** Administration → Instance settings: bank access, registration, the forecast and single sign-on, each saved on its own. */
export function InstanceSettings() {
  const settings = useAdminSettings();
  if (settings.data === undefined)
    return settings.isError ? (
      <ErrorAlert
        title="Instance settings could not be loaded"
        message={messageFor(reasonOf(settings.error))}
        onRetry={() => void settings.refetch()}
      />
    ) : (
      <SectionSkeleton label="Instance settings" />
    );
  const { productId, registrationOpen, forecastModel } = settings.data;
  return (
    <div className="flex flex-col gap-6">
      <BankAccessSettings productId={productId} />
      <RegistrationSettings registrationOpen={registrationOpen} />
      <ForecastSettings forecastModel={forecastModel} />
      <SingleSignOnSettings settings={settings.data} />
    </div>
  );
}
