/** Waits until the work has ended, whether or not it failed, but at most this long. */
export async function waitAtMost(work: Promise<unknown>, timeoutMs: number): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, timeoutMs);
  });
  try {
    await Promise.race([Promise.allSettled([work]), timeout]);
  } finally {
    clearTimeout(timer);
  }
}
