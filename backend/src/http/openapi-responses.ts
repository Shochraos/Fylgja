import { resolver } from 'hono-openapi';
import { z } from 'zod';
import { type ApiReason, apiReasonStatus } from './api-reasons';

interface DescribedResponse {
  readonly description: string;
  readonly content: { readonly 'application/json': { readonly schema: ReturnType<typeof resolver> } };
}

export function describedJson(description: string, schema: z.ZodType): DescribedResponse {
  return { description, content: { 'application/json': { schema: resolver(schema) } } };
}

export function redirectResponses(description: string) {
  return { 302: { description, headers: { Location: { description: 'Redirect target', schema: { type: 'string' as const } } } } };
}

export function failureResponses(...reasons: readonly ApiReason[]): Record<string, DescribedResponse> {
  const byStatus = new Map<string, ApiReason[]>();
  for (const reason of reasons) {
    const status = String(apiReasonStatus[reason]);
    byStatus.set(status, [...(byStatus.get(status) ?? []), reason]);
  }
  return Object.fromEntries(
    [...byStatus].map(([status, grouped]) => [status, describedJson(grouped.join(', '), z.object({ error: z.enum(grouped) }))]),
  );
}
