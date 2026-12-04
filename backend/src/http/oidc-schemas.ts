import { z } from 'zod';

export const linkStartResponse = z.object({ url: z.string() });

export function redirectResponses(description: string) {
  return { 302: { description, headers: { Location: { description: 'Redirect target', schema: { type: 'string' as const } } } } };
}

export const callbackParameters = [
  { name: 'code', in: 'query', required: false, schema: { type: 'string' as const } },
  { name: 'state', in: 'query', required: false, schema: { type: 'string' as const } },
];
