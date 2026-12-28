/** The debugging protocol of the browser: calls that are answered, and events, each for the session of one page or frame. */

const ANSWERS_WITHIN_MS = 60_000;

/** @typedef {(params: any, sessionId: string | undefined) => void} Listener */

export class Wire {
  /** @type {Map<number, { resolve: (result: any) => void, reject: (error: Error) => void, timer: NodeJS.Timeout, method: string }>} */
  #open = new Map();
  /** @type {Map<string, Set<Listener>>} */
  #listeners = new Map();
  #count = 0;
  #socket;

  /** @param {WebSocket} socket */
  constructor(socket) {
    this.#socket = socket;
    socket.addEventListener('message', ({ data }) => this.#hear(JSON.parse(String(data))));
    socket.addEventListener('close', () => {
      for (const { reject, method, timer } of this.#open.values()) {
        clearTimeout(timer);
        reject(new Error(`the browser is gone (${method})`));
      }
      this.#open.clear();
    });
  }

  /** @param {string} url @returns {Promise<Wire>} */
  static open(url) {
    const socket = new WebSocket(url);
    return new Promise((resolve, reject) => {
      socket.addEventListener('open', () => resolve(new Wire(socket)), { once: true });
      socket.addEventListener('error', () => reject(new Error('the browser does not answer')), { once: true });
    });
  }

  /** @param {string} method @param {object} params @param {string} [sessionId] @returns {Promise<any>} */
  send(method, params, sessionId) {
    const id = (this.#count += 1);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#open.delete(id);
        reject(new Error(`the browser did not answer ${method}`));
      }, ANSWERS_WITHIN_MS);
      this.#open.set(id, { resolve, reject, timer, method });
      if (this.#socket.readyState !== WebSocket.OPEN) {
        clearTimeout(timer);
        this.#open.delete(id);
        reject(new Error(`the browser is gone (${method})`));
      } else this.#socket.send(JSON.stringify({ id, method, params, ...(sessionId === undefined ? {} : { sessionId }) }));
    });
  }

  /** @param {string} event @param {Listener} listener */
  on(event, listener) {
    const listeners = this.#listeners.get(event) ?? new Set();
    listeners.add(listener);
    this.#listeners.set(event, listeners);
  }

  /** @param {any} message */
  #hear({ id, result, error, method, params, sessionId }) {
    if (id === undefined) {
      for (const listener of this.#listeners.get(method) ?? []) listener(params, sessionId);
      return;
    }
    const call = this.#open.get(id);
    if (!call) return;
    clearTimeout(call.timer);
    this.#open.delete(id);
    if (error) call.reject(new Error(`${call.method}: ${error.message}`));
    else call.resolve(result);
  }
}
