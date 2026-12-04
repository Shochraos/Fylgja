import type { SessionRecord, UserRecord } from '../auth/auth-store';
import type { AppContext } from './app-context';

export type Access = 'public' | 'session' | 'admin';

export interface RouteContext {
  readonly request: Request;
  readonly params: Readonly<Record<string, string>>;
  readonly app: AppContext;
  readonly clientIp: string;
  readonly user: UserRecord | undefined;
  readonly session: SessionRecord | undefined;
}

export interface RouteSpec {
  readonly method: 'GET' | 'POST' | 'PUT' | 'DELETE';
  readonly path: string;
  readonly access: Access;
  readonly duringPasswordChange?: true;
  readonly clearsCookieWhenSignedOut?: true;
  readonly handler: (ctx: RouteContext) => Promise<Response>;
}
