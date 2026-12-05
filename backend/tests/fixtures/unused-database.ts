import { defaultDatabasePort, unusedDatabasePassword } from '../../scripts/support/test-database-defaults';
import type { DatabaseSettings } from '../../src/storage/database-settings';

export const unusedDatabase: DatabaseSettings = {
  host: 'localhost',
  port: defaultDatabasePort,
  name: 'unused',
  user: 'postgres',
  password: unusedDatabasePassword,
};
