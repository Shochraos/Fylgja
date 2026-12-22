import { expect, type Locator } from '@playwright/test';

type Box = NonNullable<Awaited<ReturnType<Locator['boundingBox']>>>;

/**
 * The boxes of `locators` once each has one and two reads in a row agree. A chart draws in several steps, so a single
 * read can find a part missing or still moving.
 */
export async function laidOut<const L extends readonly Locator[]>(...locators: L): Promise<{ readonly [K in keyof L]: Box }> {
  let boxes: (Box | null)[] = [];
  await expect
    .poll(
      async () => {
        const before = JSON.stringify(boxes);
        boxes = await Promise.all(locators.map((locator) => locator.boundingBox()));
        return boxes.every((box) => box !== null) && JSON.stringify(boxes) === before;
      },
      { message: 'the measured parts to be laid out' },
    )
    .toBe(true);
  return boxes as { readonly [K in keyof L]: Box };
}
