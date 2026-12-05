import type { AppSettings, SettingsStore } from '../auth/auth-store';
import type { ConfigStore } from './config-store';

export class ConfigSettingsStore implements SettingsStore {
  readonly #config: ConfigStore;

  constructor(config: ConfigStore) {
    this.#config = config;
  }

  async read(): Promise<AppSettings> {
    const { registrationOpen, oidc } = this.#config.current();
    return { registrationOpen, oidc };
  }
}
