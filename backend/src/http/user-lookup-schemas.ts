import { z } from 'zod';
import { firstValue } from './read-query';
import { usernameInput } from './username-input';

export const lookupQuery = z.object({ username: firstValue.pipe(usernameInput) });

export const lookupResponse = z.object({ username: z.string(), displayName: z.string() });
