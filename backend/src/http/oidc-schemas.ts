import { z } from 'zod';

export const linkStartResponse = z.object({ url: z.string() });

export const callbackParameters = [
  { name: 'code', in: 'query', required: false, schema: { type: 'string' as const } },
  { name: 'state', in: 'query', required: false, schema: { type: 'string' as const } },
];
