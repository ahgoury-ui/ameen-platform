/**
 * Joins the two halves of pdf.js, which talk to each other as if they ran apart. When a page cannot
 * be drawn to its end, the half that reads it says so, and the other one hands out what it has so
 * far as if it were all. Whoever approves the text would never know that something is missing, so
 * what passes here is listened to.
 */
type Listener = (event: { readonly data: unknown }) => void;
/** How the library marks that a flow of results ended with a fault. A test holds that it still does. */
const FAULT = 5;

export class Wire {
  readonly #listeners = new Set<Listener>();
  faults = 0;

  postMessage(message: unknown, transfer?: ArrayBuffer[]): void {
    if ((message as { readonly stream?: unknown } | null)?.stream === FAULT) this.faults += 1;
    const data = structuredClone(message, transfer ? { transfer } : undefined);
    queueMicrotask(() => {
      for (const listener of [...this.#listeners]) listener.call(this as never, { data });
    });
  }

  addEventListener(_name: string, listener: Listener): void {
    this.#listeners.add(listener);
  }

  removeEventListener(_name: string, listener: Listener): void {
    this.#listeners.delete(listener);
  }
}
