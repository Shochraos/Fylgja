import { expect, type Page } from '@playwright/test';

/**
 * Waits until no card of the card grid moves or changes its size: in edit mode the grid glides to each new layout, a few
 * frames after the edit.
 */
export async function gridAtRest(page: Page) {
  const gliding = () =>
    page.evaluate(async () => {
      for (let frame = 0; frame < 4; frame += 1) await new Promise(requestAnimationFrame);
      return [...document.querySelectorAll('[data-card-id]')].flatMap((item) => item.getAnimations()).length;
    });
  await expect.poll(gliding).toBe(0);
}
