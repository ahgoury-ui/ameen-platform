/** Who may have a document read now. A few are read at once, whoever comes with many has them read one after the other, and the tenants take turns. */
interface Waiting {
  readonly start: () => void;
  readonly refuse: (error: Error) => void;
}

export interface TurnLimits {
  readonly atOnce: number;
  readonly waitingPerTenant: number;
  readonly waiting: number;
  /** How long somebody waits for a turn. */
  readonly waitMs: number;
}

export class Turns {
  readonly #running = new Map<string, number>();
  /** When each tenant that has something here last had a turn. Whoever waited longest since then is next. */
  readonly #last = new Map<string, number>();
  #count = 0;
  readonly #queues = new Map<string, Waiting[]>();
  #all = 0;
  #closed = false;

  constructor(private readonly limits: TurnLimits, private readonly refusal: () => Error) {}

  /** One place stays for somebody else, whoever has documents that take long. */
  #mayStart(tenant: string): boolean {
    const { atOnce } = this.limits;
    return this.#all < atOnce && (this.#running.get(tenant) ?? 0) < Math.max(1, atOnce - 1);
  }

  /** Waits for a turn. What it gives is called when the turn is over; calling it again changes nothing. */
  async take(tenant: string): Promise<() => void> {
    if (this.#closed) throw this.refusal();
    if (!this.#mayStart(tenant) || (this.#queues.get(tenant)?.length ?? 0) > 0) await this.#wait(tenant);
    else this.#begin(tenant);
    let over = false;
    return () => {
      if (over) return;
      over = true;
      this.#all -= 1;
      const left = (this.#running.get(tenant) as number) - 1;
      if (left === 0) this.#running.delete(tenant);
      else this.#running.set(tenant, left);
      this.#next();
      this.#forget(tenant);
    };
  }

  #begin(tenant: string): void {
    this.#all += 1;
    this.#last.set(tenant, (this.#count += 1));
    this.#running.set(tenant, (this.#running.get(tenant) ?? 0) + 1);
  }

  #forget(tenant: string): void {
    if (!this.#running.has(tenant) && !this.#queues.has(tenant)) this.#last.delete(tenant);
  }

  /** Whether whoever comes now begins, or may wait. */
  hasRoom(tenant: string): boolean {
    const own = this.#queues.get(tenant)?.length ?? 0;
    if (own === 0 && this.#mayStart(tenant)) return true;
    const waiting = [...this.#queues.values()].reduce((sum, { length }) => sum + length, 0);
    return own < this.limits.waitingPerTenant && waiting < this.limits.waiting;
  }

  #wait(tenant: string): Promise<void> {
    if (!this.hasRoom(tenant)) throw this.refusal();
    const queue = this.#queues.get(tenant) ?? [];
    this.#queues.set(tenant, queue);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        const at = queue.indexOf(one);
        if (at >= 0) queue.splice(at, 1);
        if (queue.length === 0 && this.#queues.get(tenant) === queue) this.#queues.delete(tenant);
        this.#forget(tenant);
        reject(this.refusal());
      }, this.limits.waitMs);
      const one: Waiting = { start: () => (clearTimeout(timer), resolve()), refuse: (error) => (clearTimeout(timer), reject(error)) };
      queue.push(one);
    });
  }

  #next(): void {
    const waited = ([tenant]: readonly [string, unknown]): number => this.#last.get(tenant) ?? 0;
    for (const [tenant, queue] of [...this.#queues].sort((a, b) => waited(a) - waited(b))) {
      if (!this.#mayStart(tenant)) continue;
      const one = queue.shift();
      if (queue.length === 0) this.#queues.delete(tenant);
      if (!one) continue;
      this.#begin(tenant);
      one.start();
    }
  }

  /** Nobody gets a turn any more. */
  close(): void {
    this.#closed = true;
    const all = [...this.#queues.values()].flat();
    this.#queues.clear();
    for (const { refuse } of all) refuse(this.refusal());
  }
}
