import { z } from 'zod';
import { builtInCategories, colourPattern, maxAssignedBookings } from '../categories/category-rules';
import { assignmentSources } from '../categories/sorting-kinds';

export const categoryBody = z.strictObject({ name: z.unknown().optional(), colour: z.unknown().optional() });

export const categoryChangeBody = categoryBody.refine((body) => body.name !== undefined || body.colour !== undefined);

export const assignmentBody = z
  .strictObject({
    bookings: z.array(z.string()).min(1).max(maxAssignedBookings),
    categoryId: z.guid().nullable(),
    source: z.enum(assignmentSources).exclude(['user']).optional(),
  })
  .refine((body) => body.source === undefined || body.categoryId !== null);

export const categoriesResponse = z.object({
  categories: z.array(
    z.object({ id: z.string(), name: z.string(), colour: z.string().regex(colourPattern), builtIn: z.enum(builtInCategories).nullable() }),
  ),
});

export const createdCategoryResponse = z.object({ id: z.string() });
