function throttleKey(username: string, ip: string): string {
  return `${username}\n${ip}`;
}

export class SignInThrottle {
  readonly #clock: () => number;
  readonly #limit: number;
  readonly #windowMs: number;
  readonly #failures = new Map<string, number[]>();
  #lastSweep: number;

  constructor(clock: () => number, limit = 5, windowMs = 900_000) {
    this.#clock = clock;
    this.#limit = limit;
    this.#windowMs = windowMs;
    this.#lastSweep = clock();
  }

  get size(): number {
    return this.#failures.size;
  }

  isBlocked(username: string, ip: string): boolean {
    return this.#recent(throttleKey(username, ip), this.#clock()).length >= this.#limit;
  }

  recordFailure(username: string, ip: string): void {
    const now = this.#clock();
    this.#sweep(now);
    const key = throttleKey(username, ip);
    this.#failures.set(key, [...this.#recent(key, now), now].slice(-this.#limit));
  }

  recordSuccess(username: string, ip: string): void {
    this.#failures.delete(throttleKey(username, ip));
  }

  #recent(key: string, now: number): number[] {
    const kept = (this.#failures.get(key) ?? []).filter((at) => now - at < this.#windowMs);
    if (kept.length === 0) this.#failures.delete(key);
    else this.#failures.set(key, kept);
    return kept;
  }

  #sweep(now: number): void {
    if (now - this.#lastSweep < this.#windowMs) return;
    this.#lastSweep = now;
    for (const key of [...this.#failures.keys()]) this.#recent(key, now);
  }
}
