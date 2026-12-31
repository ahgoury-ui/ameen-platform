/**
 * What the provider takes and sends, as its public documentation says. Looked up on 2026-12-31 at
 * developers.facebook.com/documentation/business-messaging/whatsapp/ ; the pages are named beside
 * each number. When one of them changes, it is changed here and nowhere else.
 */
export const LIMITS = Object.freeze({
  /** webhooks/overview: the largest notice. */
  noticeBytes: 3 * 1024 * 1024,
  /** messages/text-messages. */
  text: 4096,
  /** messages/interactive-reply-buttons-messages. */
  buttonsText: 1024,
  buttons: 3,
  buttonTitle: 20,
  /** messages/interactive-list-messages: ten rows in all sections together. */
  listText: 4096,
  listButton: 20,
  rows: 10,
  /** The page calls it required, also where there is one section. */
  sectionTitle: 24,
  rowTitle: 24,
  rowDescription: 72,
  /** messages/interactive-cta-url-messages. */
  linkText: 1024,
  linkLabel: 20,
  /** messages/send-messages: how long after the last message of a customer an answer may be sent. */
  windowMs: 24 * 3_600_000,
  /** webhooks/create-webhook-endpoint: for how long a notice is sent again. */
  repeatedMs: 7 * 24 * 3_600_000,
});
