import { addDays } from '../dates/calendar-month';
import { roundHalfAwayFromZero } from '../net-worth/decimal-product';
import type { StoredBalanceForecast } from './balance-path';
import { type BalanceSeries, replayDays } from './balance-series';
import type { PlannedEvent } from './forecast-types';
import { expandEvents } from './planned-events';

/** An older version of the series with what the model forecast for it. */
export interface Replay {
  readonly version: BalanceSeries;
  readonly middle: readonly bigint[];
}

interface Planned {
  readonly events: readonly PlannedEvent[];
  readonly currency: string;
}

/** How far the forecast 30 days after the version's last day, with the planned events up to then, lay from the real balance. */
function missOf({ balances }: BalanceSeries, { version, middle }: Replay, { events, currency }: Planned): bigint {
  const lastIndex = version.balances.length - 1;
  const [known, real, change] = [balances[lastIndex], balances[lastIndex + replayDays], middle[replayDays - 1]];
  if (known === undefined || real === undefined || change === undefined) throw new RangeError('a replay outside the series');
  const planned = expandEvents(events, version.through, addDays(version.through, replayDays), currency);
  const difference = known + change + planned.reduce((sum, { amountMinor }) => sum + amountMinor, 0n) - real;
  return difference < 0n ? -difference : difference;
}

/** The mean miss of the replayed forecasts, rounded once; null without any. */
export function averageMiss(series: BalanceSeries, replays: readonly Replay[], planned: Planned): StoredBalanceForecast['accuracy'] {
  if (replays.length === 0) return null;
  const missed = replays.reduce((sum, replay) => sum + missOf(series, replay, planned), 0n);
  return { forecasts: replays.length, averageMissMinor: roundHalfAwayFromZero(missed, BigInt(replays.length)) };
}
