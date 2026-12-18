import { z } from 'zod';

/** 2 MiB of file as base64 plus the JSON around it. */
export const importBodyBytes = 3_145_728;

export const importBody = z.object({ file: z.string() });

export const importResponse = z.object({
  added: z.number().int(),
  skipped: z.number().int(),
  from: z.iso.date().nullable(),
  to: z.iso.date().nullable(),
});
