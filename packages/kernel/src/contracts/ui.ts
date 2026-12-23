import type { JsonObject, JsonValue } from '../json.js';

/** Something the customer can press. The channel sends `value` back as the next turn's input. */
export interface UiAction {
  readonly id: string;
  readonly label: string;
  readonly kind: 'confirm' | 'cancel' | 'reply' | 'link';
  readonly value?: JsonValue;
  /** For `link` only. */
  readonly href?: string;
}

/**
 * A rich element of an answer. `component` names an entry in the UI component registry; a channel
 * that cannot render it shows `fallbackText` and offers the actions in its own way.
 */
export interface UiPayload {
  readonly component: string;
  /** Version of the component's `props` contract. */
  readonly version: number;
  readonly props: JsonObject;
  readonly fallbackText: string;
  readonly actions?: readonly UiAction[];
}
