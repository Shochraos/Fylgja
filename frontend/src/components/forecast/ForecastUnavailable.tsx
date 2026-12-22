import { Card, CardContent } from '@/components/ui/card';
import { NoForecast, type NoForecastReason } from './NoForecast';

/** What the forecast page shows in the summary's place when there is no forecast to draw. */
export function ForecastUnavailable(why: NoForecastReason) {
  return (
    <Card>
      <CardContent>
        <NoForecast why={why} level={2} />
      </CardContent>
    </Card>
  );
}
