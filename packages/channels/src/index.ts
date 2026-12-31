/** @ameen/channels: channel adapters behind the kernel's `ChannelAdapter`: the web, WhatsApp, the telephone, and what the voice says. See docs/guides/server.md, whatsapp.md, voice.md and telephone.md. */
export { SESSION_ID, readChatBody, readConfirmBody, readConsentBody, readMessagesBody, readSessionBody } from './body.js';
export type { ChatBody, ConsentBody, MessagesBody, SessionBody } from './body.js';
export { createWebChannel } from './web.js';
export type { WebChannel, WebEvent, WebInbound, WebReply } from './web.js';
export * from './call/index.js';
export * from './voice/index.js';
export * from './whatsapp/index.js';
