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

export interface AdminUserView {
  readonly id: string;
  readonly username: string;
  readonly displayName: string;
  readonly isAdmin: boolean;
  readonly disabled: boolean;
  readonly hasPassword: boolean;
  readonly hasIdentity: boolean;
  readonly createdAt: Date;
}

export type AdminChange = 'done' | 'lastAdmin' | 'notFound';

export type UserDeletion = 'done' | 'lastAdmin' | 'syncRunning' | 'notFound';

export interface UserAdminStore {
  list(): Promise<readonly AdminUserView[]>;
  setAdmin(id: string, admin: boolean, now: Date): Promise<AdminChange>;
  setDisabled(id: string, disabled: boolean, now: Date): Promise<AdminChange>;
  resetPassword(id: string, hash: string, now: Date): Promise<'done' | 'notFound'>;
  deleteUser(id: string): Promise<UserDeletion>;
}

export type AuthFailure =
  | 'usernameInvalid'
  | 'passwordInvalid'
  | 'displayNameInvalid'
  | 'usernameTaken'
  | 'setupClosed'
  | 'registrationClosed'
  | 'credentialsRejected'
  | 'accountDisabled'
  | 'tooManyAttempts'
  | 'currentPasswordRejected';

export interface FirstAdmin {
  readonly username: string;
  readonly displayName: string;
  readonly passwordHash: string;
}

export interface SetupStore {
  isNeeded(): Promise<boolean>;
  createFirstAdmin(input: FirstAdmin, now: Date): Promise<UserRecord | 'setupClosed'>;
}

export interface OidcSettings {
  readonly issuer: string;
  readonly clientId: string;
  readonly clientSecretCiphertext: Uint8Array;
  readonly label: string;
}

export interface AppSettings {
  readonly registrationOpen: boolean;
  readonly oidc: OidcSettings | null;
}

export interface SettingsStore {
  read(): Promise<AppSettings>;
  setRegistrationOpen(open: boolean, now: Date): Promise<void>;
  setOidc(oidc: OidcSettings | null, now: Date): Promise<void>;
}

export type OidcFlowPurpose = 'signIn' | 'link';

export interface OidcFlowRecord {
  readonly stateHash: Uint8Array;
  readonly bindingHash: Uint8Array;
  readonly nonce: string;
  readonly codeVerifier: string;
  readonly purpose: OidcFlowPurpose;
  readonly userId: string | null;
  readonly expiresAt: Date;
}

export interface OidcFlowStore {
  create(flow: OidcFlowRecord, now: Date): Promise<void>;
  consume(stateHash: Uint8Array, bindingHash: Uint8Array, now: Date): Promise<OidcFlowRecord | undefined>;
}

export interface OidcSubject {
  readonly issuer: string;
  readonly subject: string;
}

export interface IdentityStore {
  findUser(issuer: string, subject: string): Promise<UserRecord | undefined>;
  createUser(input: NewUser, identity: OidcSubject, now: Date): Promise<UserRecord | 'usernameTaken' | 'identityInUse'>;
  link(userId: string, issuer: string, subject: string, now: Date): Promise<'linked' | 'identityInUse'>;
  unlink(userId: string): Promise<'unlinked' | 'lastSignInMethod'>;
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
