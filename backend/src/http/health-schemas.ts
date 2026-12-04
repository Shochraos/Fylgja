import { z } from 'zod';

export const healthResponse = z.object({ ok: z.literal(true) });
