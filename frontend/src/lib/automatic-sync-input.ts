import type { AutomaticSync } from './bank-login-actions';
import { isClockTime } from './clock-time';

// What a form with the automatic-sync fields sends. The time counts only while
// automatic sync is on: switched off, the time field is disabled, so a time the
// user cleared or left unfinished there neither stops the save nor reaches the API.

/** The sync to send, or `undefined` when automatic sync is on and its time is not `HH:MM`; off, an unusable time becomes `keptTime`. */
export function submittedSync(typed: AutomaticSync, keptTime: string): AutomaticSync | undefined {
  if (isClockTime(typed.time)) return { enabled: typed.enabled, time: typed.time };
  return typed.enabled ? undefined : { enabled: false, time: keptTime };
}
