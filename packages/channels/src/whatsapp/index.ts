/** The WhatsApp channel (decision 0124): pure functions between the provider's form and the platform's. What is kept, sent and tried again is the server's. */
export { WHATSAPP, createWhatsAppChannel, type WhatsAppChannel, type WhatsAppInbound } from './channel.js';
export { LIMITS } from './limits.js';
export { SIGNATURE_HEADER, answerChallenge, checkSignature, readNotice, type Content, type Delivery, type DeliveryState, type Incoming, type NoticePart, type Sender } from './notice.js';
export { choicesOf, handoffText, noticeText, readButtonId, textMessages, withChoices, withLink, type Card, type Choice, type OutMessage, type Shown } from './render.js';
export { splitText } from './split.js';
export { WINDOW_CLOSED, outcomeOf, wireBody, type Address, type Outcome } from './wire.js';
export { allWords, isArabic, consentIn, words, type WordsId } from './words.js';
