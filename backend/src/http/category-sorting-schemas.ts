import { z } from 'zod';
import { neededPayees, sortingModels } from '../categories/sorting-kinds';

export const sortingSwitchBody = z.strictObject({ enabled: z.boolean() });

export const sortingResponse = z.object({
  enabled: z.boolean(),
  running: z.boolean(),
  failed: z.boolean(),
  ranAt: z.iso.datetime().nullable(),
  model: z.enum(sortingModels).nullable(),
  payees: z.number().int().min(0).max(neededPayees),
  neededPayees: z.literal(neededPayees),
  set: z.number().int(),
  suggested: z.number().int(),
});
