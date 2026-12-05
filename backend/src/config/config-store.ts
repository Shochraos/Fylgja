import type { AppConfig } from './app-config';
import { serializeConfigDocument } from './config-document';
import { writeConfigText } from './config-file';

type ConfigWriter = (path: string, text: string) => Promise<'written' | 'configUnwritable'>;
type ConfigListener = (config: AppConfig) => void;

export class ConfigStore {
  readonly #path: string;
  readonly #write: ConfigWriter;
  readonly #listeners = new Set<{ readonly listener: ConfigListener }>();
  #current: AppConfig;
  #queue: Promise<unknown> = Promise.resolve();

  constructor(path: string, initial: AppConfig, write: ConfigWriter = writeConfigText) {
    this.#path = path;
    this.#current = initial;
    this.#write = write;
  }

  current(): AppConfig {
    return this.#current;
  }

  update<F extends string>(
    change: (current: AppConfig) => AppConfig | F | Promise<AppConfig | F>,
  ): Promise<'saved' | F | 'settingsWriteFailed'> {
    const run = this.#queue.then(() => this.#apply(change));
    this.#queue = run.catch(() => undefined);
    return run;
  }

  subscribe(listener: ConfigListener): () => void {
    const entry = { listener };
    this.#listeners.add(entry);
    return () => {
      this.#listeners.delete(entry);
    };
  }

  async #apply<F extends string>(
    change: (current: AppConfig) => AppConfig | F | Promise<AppConfig | F>,
  ): Promise<'saved' | F | 'settingsWriteFailed'> {
    const next = await change(this.#current);
    if (typeof next === 'string') return next;
    const written = await this.#write(this.#path, serializeConfigDocument(next));
    if (written !== 'written') return 'settingsWriteFailed';
    this.#current = next;
    this.#notify(next);
    return 'saved';
  }

  #notify(config: AppConfig): void {
    for (const { listener } of [...this.#listeners]) {
      try {
        listener(config);
      } catch {}
    }
  }
}
