import { z } from 'zod';
import { goalKinds, goalRuleStates, goalStatuses } from '../goals/goal-kinds';

const amountMinor = z.string().regex(/^(0|-?[1-9][0-9]*)$/);

const figure = amountMinor.nullable();

const goalResponse = z.object({
  id: z.string(),
  name: z.string(),
  kind: z.enum(goalKinds),
  currency: z.string(),
  targetMinor: amountMinor,
  targetDay: z.iso.date().nullable(),
  startingMinor: amountMinor,
  createdDay: z.iso.date(),
  archived: z.boolean(),
  account: z.object({ id: z.string(), displayName: z.string(), source: z.enum(['bank', 'manual']) }).nullable(),
  status: z.enum(goalStatuses),
  savedMinor: figure,
  remainingMinor: figure,
  thisMonthMinor: figure,
  neededPerMonthMinor: figure,
  paceMinor: figure,
  shortfallMinor: figure,
  reachMonth: z.string().nullable(),
  planMinor: figure,
  tags: z.object({ user: z.number().int(), rule: z.number().int() }).nullable(),
  rule: z.enum(goalRuleStates).nullable(),
});

export const goalsResponse = z.object({ goals: z.array(goalResponse) });

export const createdGoalResponse = z.object({ id: z.string() });
