import { hc } from 'hono/client';
import type { AppType } from '../../../backend/src/http/api';

export const api = hc<AppType>('/', { init: { credentials: 'same-origin' } });

export type Api = typeof api;
