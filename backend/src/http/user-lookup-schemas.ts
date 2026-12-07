import { z } from 'zod';
import { firstValue } from './read-query';

export const lookupUsername = z.string().trim().min(1).max(64);

export const lookupQuery = z.object({ username: firstValue.pipe(lookupUsername) });

export const lookupResponse = z.object({ username: z.string(), displayName: z.string() });
