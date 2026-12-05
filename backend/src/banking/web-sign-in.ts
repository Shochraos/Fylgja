export interface WebSignInRule {
  readonly intervalDays: number;
  readonly warnDays: number;
}

export const webSignInStatuses = ['unknown', 'ok', 'dueSoon', 'overdue'] as const;

export type WebSignInStatus = (typeof webSignInStatuses)[number];

export interface WebSignIn {
  readonly confirmedAt: Date | null;
  readonly dueAt: Date | null;
  readonly status: WebSignInStatus;
}

const dayMs = 86_400_000;

export function webSignIn(confirmedAt: Date | null, rule: WebSignInRule, now: Date): WebSignIn {
  if (confirmedAt === null) return { confirmedAt: null, dueAt: null, status: 'unknown' };
  const due = confirmedAt.getTime() + rule.intervalDays * dayMs;
  const at = now.getTime();
  const status: WebSignInStatus = at >= due ? 'overdue' : at >= due - rule.warnDays * dayMs ? 'dueSoon' : 'ok';
  return { confirmedAt: new Date(confirmedAt.getTime()), dueAt: new Date(due), status };
}
