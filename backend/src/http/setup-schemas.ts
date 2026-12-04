import { z } from 'zod';

export const setupStateResponse = z.object({ needed: z.boolean() });
