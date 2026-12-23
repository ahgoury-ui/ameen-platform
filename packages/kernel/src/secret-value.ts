const REDACTED = '[secret]';

/**
 * A resolved secret. It prints, serialises and inspects as `[secret]`; the only way to the value is
 * `reveal()`, at the point of use. Never store the revealed value or put it in an error.
 */
export class SecretValue {
  readonly #value: string;

  constructor(value: string) {
    this.#value = value;
    Object.freeze(this);
  }

  reveal(): string {
    return this.#value;
  }

  toString(): string {
    return REDACTED;
  }

  toJSON(): string {
    return REDACTED;
  }

  [Symbol.for('nodejs.util.inspect.custom')](): string {
    return REDACTED;
  }
}
