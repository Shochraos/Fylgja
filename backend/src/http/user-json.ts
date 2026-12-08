import type { UserRecord } from '../auth/auth-store';

export interface UserJson {
  readonly id: string;
  readonly username: string;
  readonly displayName: string;
  readonly isAdmin: boolean;
  readonly mustChangePassword: boolean;
  readonly hasPassword: boolean;
  readonly passwordChangedAt: string | null;
}

export function userJson(user: UserRecord): UserJson {
  return {
    id: user.id,
    username: user.username,
    displayName: user.displayName,
    isAdmin: user.isAdmin,
    mustChangePassword: user.mustChangePassword,
    hasPassword: user.passwordHash !== null,
    passwordChangedAt: user.passwordChangedAt?.toISOString() ?? null,
  };
}
