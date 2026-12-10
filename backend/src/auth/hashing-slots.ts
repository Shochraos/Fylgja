export const maxConcurrentHashing = 8;

export class HashingSlots {
  readonly #limit: number;
  #taken = 0;

  constructor(limit = maxConcurrentHashing) {
    this.#limit = limit;
  }

  tryTake(): boolean {
    if (this.#taken >= this.#limit) return false;
    this.#taken += 1;
    return true;
  }

  release(): void {
    this.#taken -= 1;
  }
}
