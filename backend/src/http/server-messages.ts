import type { ServerSettingsProblem } from './server-settings';

export type ServerProblem = ServerSettingsProblem | 'frontendUnavailable' | 'databaseUnavailable' | 'startFailed';

export const serverMessages: Readonly<Record<ServerProblem, string>> = {
  databasePasswordMissing: 'Set DATABASE_PASSWORD to the database password first.',
  databasePasswordPlaceholder: 'Replace the placeholder CHANGE_ME in DATABASE_PASSWORD with the database password first.',
  tlsVerificationDisabled:
    'Remove NODE_TLS_REJECT_UNAUTHORIZED from the environment first. The bank and the OIDC provider are only contacted with certificate checks on.',
  databasePortInvalid: 'DATABASE_PORT must be a whole number from 1 to 65535.',
  databaseSettingInvalid: 'DATABASE_HOST, DATABASE_NAME and DATABASE_USER must not be empty or contain control characters.',
  sessionKeyMissing: 'Set FINANCE_TRACKER_SESSION_KEY to a passphrase of at least 20 characters first.',
  sessionKeyInvalid: 'FINANCE_TRACKER_SESSION_KEY must be a passphrase of 20 to 1024 characters.',
  databaseUnavailable: 'Could not open or migrate the database at DATABASE_HOST. Check that it is running and reachable.',
  publicUrlInvalid:
    'FINANCE_TRACKER_PUBLIC_URL must be the https:// origin users open, without path, query or credentials. http:// is allowed only for localhost or 127.0.0.1.',
  trustedProxyInvalid: 'FINANCE_TRACKER_TRUSTED_PROXY must list IPv4 or IPv6 addresses or CIDRs, separated by commas.',
  frontendUnavailable:
    'FINANCE_TRACKER_FRONTEND_DIR must name the built frontend directory, with server/server.js from the frontend build. Leave it unset to serve the API only.',
  startFailed: 'The server could not start. Check that the port is free.',
};
