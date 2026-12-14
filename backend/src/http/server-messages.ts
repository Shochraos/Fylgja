import { setupMessages } from '../live-check/settings';
import type { ServerSettingsProblem } from './server-settings';

export type ServerProblem = ServerSettingsProblem | 'frontendUnavailable' | 'databaseUnavailable' | 'startFailed';

export const serverMessages: Readonly<Record<ServerProblem, string>> = {
  databasePasswordMissing: setupMessages.databasePasswordMissing,
  databasePasswordPlaceholder: setupMessages.databasePasswordPlaceholder,
  tlsVerificationDisabled: setupMessages.tlsVerificationDisabled,
  databasePortInvalid: setupMessages.databasePortInvalid,
  databaseSettingInvalid: setupMessages.databaseSettingInvalid,
  sessionKeyMissing: setupMessages.sessionKeyMissing,
  sessionKeyInvalid: setupMessages.sessionKeyInvalid,
  databaseUnavailable: setupMessages.databaseUnavailable,
  publicUrlInvalid:
    'FINANCE_TRACKER_PUBLIC_URL must be the https:// origin users open, without path, query or credentials. http:// is allowed only for localhost or 127.0.0.1.',
  trustedProxyInvalid: 'FINANCE_TRACKER_TRUSTED_PROXY must list IPv4 or IPv6 addresses or CIDRs, separated by commas.',
  frontendUnavailable:
    'FINANCE_TRACKER_FRONTEND_DIR must name the built frontend directory, with server/server.js from the frontend build. Leave it unset to serve the API only.',
  startFailed: 'The server could not start. Check that the port is free.',
};
