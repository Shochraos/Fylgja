const day = 86_400_000;

export const sessionLifetime = { idleMs: 7 * day, absoluteMs: 30 * day, touchEveryMs: 60_000 } as const;

interface SessionTimes {
  readonly createdAt: Date;
  readonly lastSeenAt: Date;
}

export function sessionExpiry({ createdAt, lastSeenAt }: SessionTimes): Date {
  return new Date(Math.min(createdAt.getTime() + sessionLifetime.absoluteMs, lastSeenAt.getTime() + sessionLifetime.idleMs));
}

export function isSessionLive(session: SessionTimes, now: Date): boolean {
  return now.getTime() <= sessionExpiry(session).getTime();
}
