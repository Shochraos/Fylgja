import { eq } from 'drizzle-orm';
import type { AppSettings, OidcSettings, SettingsStore } from '../auth/auth-store';
import { requireValid } from '../banking/fints/checks';
import type { Database } from './database';
import { appSettings } from './schema';

export const settingsId = 1;

interface OidcColumns {
  readonly oidcIssuer: string | null;
  readonly oidcClientId: string | null;
  readonly oidcClientSecretCiphertext: Uint8Array | null;
  readonly oidcLabel: string | null;
}

function oidcOf({ oidcIssuer, oidcClientId, oidcClientSecretCiphertext, oidcLabel }: OidcColumns): OidcSettings | null {
  if (oidcIssuer === null || oidcClientId === null || oidcClientSecretCiphertext === null || oidcLabel === null) return null;
  return { issuer: oidcIssuer, clientId: oidcClientId, clientSecretCiphertext: oidcClientSecretCiphertext, label: oidcLabel };
}

export class PostgresAppSettingsStore implements SettingsStore {
  readonly #db: Database;

  constructor(db: Database) {
    this.#db = db;
  }

  async read(): Promise<AppSettings> {
    const [row] = await this.#db
      .select({
        registrationOpen: appSettings.registrationOpen,
        oidcIssuer: appSettings.oidcIssuer,
        oidcClientId: appSettings.oidcClientId,
        oidcClientSecretCiphertext: appSettings.oidcClientSecretCiphertext,
        oidcLabel: appSettings.oidcLabel,
      })
      .from(appSettings)
      .where(eq(appSettings.id, settingsId));
    requireValid(row, 'stateUnreadable');
    return { registrationOpen: row.registrationOpen, oidc: oidcOf(row) };
  }

  async setRegistrationOpen(open: boolean, now: Date): Promise<void> {
    const rows = await this.#db
      .update(appSettings)
      .set({ registrationOpen: open, updatedAt: now })
      .where(eq(appSettings.id, settingsId))
      .returning({ id: appSettings.id });
    requireValid(rows.length === 1, 'stateWriteFailed');
  }

  async setOidc(oidc: OidcSettings | null, now: Date): Promise<void> {
    const rows = await this.#db
      .update(appSettings)
      .set({
        oidcIssuer: oidc?.issuer ?? null,
        oidcClientId: oidc?.clientId ?? null,
        oidcClientSecretCiphertext: oidc?.clientSecretCiphertext ?? null,
        oidcLabel: oidc?.label ?? null,
        updatedAt: now,
      })
      .where(eq(appSettings.id, settingsId))
      .returning({ id: appSettings.id });
    requireValid(rows.length === 1, 'stateWriteFailed');
  }
}
