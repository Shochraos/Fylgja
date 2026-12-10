import { z } from 'zod';

export const linkStartResponse = z.object({ url: z.string() });

export const linkBody = z.object({ current: z.unknown().optional() });

export const callbackParameters = [
  { name: 'code', in: 'query', required: false, schema: { type: 'string' as const } },
  { name: 'state', in: 'query', required: false, schema: { type: 'string' as const } },
];
