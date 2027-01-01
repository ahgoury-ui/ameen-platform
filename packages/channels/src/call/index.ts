/** The telephone (decision 0126): pure functions between the provider's form and the platform's. What is kept of a call is the server's. */
export { CALL, callTurn, type CallInbound } from './channel.js';
export { CALL_LIMITS, createCallLine, hearsAs } from './line.js';
export { TELNYX_KEY, createTelnyxLine, isTelnyxKey } from './telnyx.js';
export type { CallHeaders, CallLine, Caught, Script, ScriptItem, Signed } from './script.js';
export { CALL_NOTICE_VERSION, allCallWords, callWords, type CallWordsId } from './words.js';
