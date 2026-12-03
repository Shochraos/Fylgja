import { afterAll } from 'bun:test';
import { stopTestDatabase } from './test-database';

afterAll(stopTestDatabase);
