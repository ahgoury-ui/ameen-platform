# 0054 — The widget: a script tag, a frame, and text only

Date: 2026-12-25. Work package: WP09.

- **One script tag.** `widget.js` is a plain script. It adds a button and, once pressed, a frame of the chat host (`/widget`). The conversation, the token and the session are in the frame, where scripts of the site cannot read them. The page's policy allows scripts and requests of its own host only, and `frame-ancestors` lists the tenant's sites.
- **Tokens** come from the site by `ameenChat.signIn(() => token)`, are asked for when needed, and are kept in the memory of the frame. Messages between page and frame are taken from the known window and origin only. The frame belongs to the first page that starts it.
- **Text stays text.** Everything is made with `createElement` and `textContent`. No text becomes markup, and only `http` and `https` addresses become links. The tests run on a page whose `innerHTML` throws.
- **Component registry.** The component names were ported from the earlier project, not its code, which put markup together from strings. A component here is a small description: which value is the list, which field starts and ends a line. Everything else that came is shown as name and value, because a tenant's system may send other fields than a pack's fixture. An unknown component or version is shown as its `fallbackText`. What a card shows whole is not repeated in words; where a card had to shorten a list, the words stay.
- **No styles in strings of the page.** The style sheet is made in code (`adoptedStyleSheets`), so the compiler is the whole build and the policy needs no `unsafe-inline`.
- **Retries.** A message has one key from its first try to its last (0053). A limit (429) is told to the customer and not waited for.

**Limits.** The conversation ends when the page is left; nothing is kept in the browser. Names of values that come from a pack or a system are shown as they are named there, in English. Images are not shown.

## Changed after the review of WP09

- **After the last try there is a button.** "Try again" (`busy` three times, or any other answer with `retryable`; a failed turn that is on record has none, see 0049) sends the same request with the same key: a message, or the yes or no to a question. It is there in English and Arabic.
