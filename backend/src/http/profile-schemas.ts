import { z } from 'zod';

export const photoBodyBytes = 3_145_728;

export const profileBody = z.object({ displayName: z.unknown().optional() });

export const photoBody = z.object({ contentType: z.unknown().optional(), data: z.unknown().optional() });
