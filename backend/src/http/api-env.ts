import type { Server } from 'bun';
import type { SessionRecord, UserRecord } from '../auth/auth-store';

export interface ApiBindings {
  readonly server?: Server<undefined>;
}

export interface ApiVariables {
  requestId: string;
  clientIp: string;
  frontendPage?: true;
}

export interface SignedInVariables extends ApiVariables {
  user: UserRecord;
  session: SessionRecord;
}

export interface ApiEnv {
  Bindings: ApiBindings;
  Variables: ApiVariables;
}

export interface SignedInEnv {
  Bindings: ApiBindings;
  Variables: SignedInVariables;
}
