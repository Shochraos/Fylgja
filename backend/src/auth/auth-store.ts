export interface UserRecord {
  readonly id: string;
  readonly username: string;
  readonly displayName: string;
  readonly passwordHash: string | null;
  readonly isAdmin: boolean;
  readonly disabled: boolean;
  readonly mustChangePassword: boolean;
  readonly createdAt: Date;
}

export interface NewUser {
  readonly username: string;
  readonly displayName: string;
  readonly passwordHash: string | null;
  readonly isAdmin: boolean;
}

export interface UserStore {
  findByUsername(username: string): Promise<UserRecord | undefined>;
  findById(id: string): Promise<UserRecord | undefined>;
  create(input: NewUser, now: Date): Promise<UserRecord | 'usernameTaken'>;
  setPassword(id: string, hash: string, mustChange: boolean, now: Date): Promise<void>;
  countActiveAdmins(): Promise<number>;
}

export interface SessionRecord {
  readonly id: string;
  readonly userId: string;
  readonly createdAt: Date;
  readonly lastSeenAt: Date;
}

export interface SessionStore {
  create(userId: string, tokenHash: Uint8Array, now: Date): Promise<SessionRecord>;
  findByHash(tokenHash: Uint8Array): Promise<SessionRecord | undefined>;
  touch(id: string, now: Date): Promise<void>;
  remove(id: string): Promise<void>;
  removeAllForUser(userId: string, exceptSessionId?: string): Promise<void>;
  removeExpired(now: Date): Promise<void>;
}
