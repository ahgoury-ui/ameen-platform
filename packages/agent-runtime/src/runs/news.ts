/** The runs of the customer a turn is of: what they have to say since the customer was last there, and which of it was said. */
import { AUTH_LEVELS, type AuthLevel, type TenantScope } from '@ameen/kernel';
import type { Held, RunStore } from './store.js';

export class RunsOfTurn {
  readonly store: RunStore;
  /** Those that go on, or have something to say, as the turn found them. */
  readonly open: readonly Held[];
  /** What this turn said of each run it stepped itself. */
  readonly told = new Map<string, string[]>();
  /** Runs this turn began. */
  begun = 0;
  /** Whether this turn says that something waits which it does not show: the first answer of a conversation does. */
  mention = false;
  /** A step of this turn gave a write or a yes to the gateway. */
  wrote = false;
  readonly #level: number;

  constructor(store: RunStore, open: readonly Held[], level: AuthLevel) {
    this.store = store;
    this.open = open;
    this.#level = AUTH_LEVELS.indexOf(level);
  }

  /** Whether a run is one its customer was signed in for at a higher level than now: nothing of it is said or asked here. */
  hides(runId: string): boolean {
    const found = this.open.find(({ record }) => record.id === runId);
    const needed = AUTH_LEVELS.indexOf(found?.record.level ?? 'anonymous');
    return found !== undefined && (needed < 0 || this.#level < needed);
  }

  get shown(): readonly Held[] {
    return this.open.filter(({ record }) => !this.hides(record.id));
  }

  get hidden(): readonly Held[] {
    return this.open.filter(({ record }) => this.hides(record.id));
  }

  tell(runId: string, lines: readonly string[]): void {
    this.told.set(runId, [...(this.told.get(runId) ?? []), ...lines.filter((line) => line !== '')]);
  }

  /** What stands before the answer of the turn: one text for each run. */
  news(): string[] {
    return this.shown.flatMap(({ record: { said } }) => (said.length === 0 ? [] : [said.join('\n')]));
  }

  /**
   * After the answer was given: what it said is not said again. `news`: it held what stood in the
   * runs before the turn too. Should this fail, it is said once more; it is never lost.
   */
  async settle(scope: TenantScope, news: boolean): Promise<void> {
    const lines = new Map([...this.told].map(([id, texts]) => [id, [...texts]]));
    if (news) for (const { record: { id, said } } of this.shown) lines.set(id, [...said, ...(lines.get(id) ?? [])]);
    for (const [id, texts] of lines) await this.store.told(scope, id, texts).catch(() => undefined);
  }
}
