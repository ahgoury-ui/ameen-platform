/** What the public API sends, as far as the widget uses it. `packages/server/openapi.json` describes the whole of it. */
export type Json = string | number | boolean | null | readonly Json[] | { readonly [key: string]: Json };
export type JsonObject = { readonly [key: string]: Json };

export interface Action {
  readonly id: string;
  readonly label: string;
  readonly kind: 'confirm' | 'cancel' | 'reply' | 'link';
  readonly value?: Json;
  readonly href?: string;
}

export interface Payload {
  readonly component: string;
  readonly version: number;
  readonly props: JsonObject;
  readonly fallbackText: string;
  readonly actions?: readonly Action[];
}

export interface Failure {
  readonly code: string;
  readonly message: string;
  readonly retryable: boolean;
}

/** Where in a document a passage stands. */
export interface Place {
  readonly kind: string;
  readonly number: number;
  readonly to?: number;
  readonly name?: string;
}

/** What a person wrote to the customer, or what became of the request for one, in fixed words. */
export interface HandoffMessage {
  readonly id: string;
  readonly at: string;
  readonly from: 'person' | 'platform';
  readonly name: string;
  readonly text: string;
}

/** Where the customer's request for a person stands. */
export interface Handoff {
  readonly state: 'waiting' | 'taken' | 'none' | 'unknown';
  readonly queue?: string;
  readonly messages: readonly HandoffMessage[];
  readonly signIn?: string;
  readonly leave?: { readonly id: string; readonly label: string };
  readonly askAgainMs?: number;
}

export interface Reply {
  readonly turnId?: string;
  readonly status: string;
  readonly text: string;
  readonly ui: readonly Payload[];
  readonly citations?: readonly { readonly title?: string; readonly uri?: string; readonly place?: Place; readonly pictureCertainty?: number }[];
  readonly confirmation?: { readonly token: string; readonly summary: Payload };
  readonly handoff?: Handoff;
  readonly error?: Failure;
}

export interface Opened {
  readonly sessionId: string;
  readonly locale: string;
  readonly disclosure: { readonly text: string };
  /** How the business calls its assistant, and its color. */
  readonly brand?: { readonly name: string; readonly color?: string };
  readonly signedIn: boolean;
  /** People answer here: a request of an earlier conversation may be open. */
  readonly people?: boolean;
  /** Customers can speak here, after they agreed to the notice. */
  readonly voice?: { readonly version: string; readonly notice: string; readonly seconds: number };
  /** The business can be called, and this customer has signed in. */
  readonly telephone?: { readonly number: string };
  readonly requiredConsent: readonly string[];
}

export interface ConsentItem {
  readonly purpose: string;
  readonly version: string;
  readonly text: string;
  readonly granted: boolean;
}

/** What was understood of a sound. Empty when nothing was said. */
export interface HeardWords {
  readonly text: string;
  readonly certainty?: number;
  /** There with every text that is not empty. */
  readonly proof?: string;
  readonly means?: 'go_on';
}

/** One part of an answer as sound, in base64. `whole`: every part is to be played. */
export interface Sound {
  readonly sound: string;
  readonly part: number;
  readonly parts: number;
  readonly whole: boolean;
}
