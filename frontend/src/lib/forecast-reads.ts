import { keepPreviousData, useQuery } from '@tanstack/react-query';
import type { InferResponseType } from 'hono/client';
import { type Api, api } from './api';
import { apiError } from './api-errors';
import { type CountedBuckets, forecastQueryKey } from './dashboard-reads';

// The forecast page's reads, every key under the forecast root, so a finished
// bank run, a category write, a manual balance and every forecast write read
// them again. The month's days come from `useForecastDays` (`dashboard-reads.ts`).

export type Forecast = InferResponseType<Api['api']['forecast']['$get'], 200>;
export type ReadyForecast = Extract<Forecast, { status: 'ready' }>;
export type Assumptions = InferResponseType<Api['api']['forecast']['assumptions']['$get'], 200>['assumptions'];
export type PlannedEvent = InferResponseType<Api['api']['forecast']['events']['$get'], 200>['events'][number];

export const forecastAssumptionsQueryKey = [...forecastQueryKey, 'assumptions'] as const;
export const forecastEventsQueryKey = [...forecastQueryKey, 'events'] as const;

/**
 * The forecast of the current month and the next `months` for the cash accounts `accounts`; `null` sends no read,
 * because the forecast refuses accounts it cannot read. A new horizon keeps the previous answer on screen until it
 * arrives.
 */
export function useForecast(months: number, accounts: readonly string[] | null, buckets: CountedBuckets) {
  return useQuery({
    queryKey: [...forecastQueryKey, 'summary', months, accounts, buckets.investments, buckets.liabilities],
    queryFn: async () => {
      if (accounts === null) throw new Error('A forecast needs its cash accounts.');
      const response = await api.api.forecast.$get({
        query: {
          months: String(months),
          accounts: accounts.join(','),
          investments: String(buckets.investments),
          liabilities: String(buckets.liabilities),
        },
      });
      if (response.status !== 200) throw await apiError(response);
      return await response.json();
    },
    enabled: accounts !== null,
    placeholderData: keepPreviousData,
  });
}

/** The user's forecast assumptions, stored or default. */
export function useForecastAssumptions() {
  return useQuery({
    queryKey: forecastAssumptionsQueryKey,
    queryFn: async () => {
      const response = await api.api.forecast.assumptions.$get();
      if (response.status !== 200) throw await apiError(response);
      return (await response.json()).assumptions;
    },
  });
}

/** The user's planned events by day, then name. */
export function useForecastEvents() {
  return useQuery({
    queryKey: forecastEventsQueryKey,
    queryFn: async () => {
      const response = await api.api.forecast.events.$get();
      if (response.status !== 200) throw await apiError(response);
      return (await response.json()).events;
    },
  });
}
