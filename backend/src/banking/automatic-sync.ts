import { parseClockTime, type SyncTime } from '../sync-jobs/sync-time';
import { isRecord, requireValid } from './fints/checks';

export interface AutomaticSync {
  readonly enabled: boolean;
  readonly time: SyncTime;
}

export type AutomaticSyncChange = { readonly enabled?: boolean; readonly time?: SyncTime };

export const defaultAutomaticSync: AutomaticSync = { enabled: false, time: { hour: 6, minute: 0 } };

const syncKeys: ReadonlySet<string> = new Set(['enabled', 'time']);

function enabledPart(value: unknown): { readonly enabled?: boolean } | undefined {
  if (value === undefined) return {};
  return typeof value === 'boolean' ? { enabled: value } : undefined;
}

function timePart(value: unknown): { readonly time?: SyncTime } | undefined {
  if (value === undefined) return {};
  const time = typeof value === 'string' ? parseClockTime(value) : undefined;
  return time === undefined ? undefined : { time };
}

export function parseAutomaticSyncChange(value: unknown): AutomaticSyncChange | undefined {
  if (!isRecord(value) || Object.keys(value).some((key) => !syncKeys.has(key))) return undefined;
  const enabled = enabledPart(value.enabled);
  const time = timePart(value.time);
  if (enabled === undefined || time === undefined) return undefined;
  const change = { ...enabled, ...time };
  return change.enabled === undefined && change.time === undefined ? undefined : change;
}

export function parseAutomaticSync(value: unknown): AutomaticSync | undefined {
  const change = parseAutomaticSyncChange(value);
  if (change?.enabled === undefined || change.time === undefined) return undefined;
  return { enabled: change.enabled, time: change.time };
}

export function storedSyncTime(text: string): SyncTime {
  const time = parseClockTime(text);
  requireValid(time !== undefined, 'stateUnreadable');
  return time;
}
