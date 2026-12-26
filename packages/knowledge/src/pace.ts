/** Lets everything else that waits in this process run first. */
export type GiveWay = () => Promise<void>;
export const giveWayNow: GiveWay = () => new Promise((resolve) => setImmediate(resolve));

const BETWEEN_PAUSES = 32_768;

/** Gives way after every so many characters of work, so that one document does not hold up other tenants. */
export class Pace {
  #done = 0;
  constructor(private readonly giveWay: GiveWay = giveWayNow) {}

  /** Whether it is time to give way. Counted without waiting, so that a loop pays for a promise only then. */
  due(characters: number): boolean {
    this.#done += characters;
    return this.#done >= BETWEEN_PAUSES;
  }

  async rest(): Promise<void> {
    this.#done = 0;
    await this.giveWay();
  }
}
