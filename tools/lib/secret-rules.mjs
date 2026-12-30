/**
 * What the secret scan looks for: the forms that keys and passwords have. Each rule is a kind of
 * secret with a pattern that finds it in one line of text. The patterns are written so that this
 * file holds none of the things it finds. A form that is not listed here is not found: the scan
 * is a net for known shapes and no proof that nothing secret was committed.
 */

const B64 = 'A-Za-z0-9+/_\\-';

/**
 * How evenly the characters of a text are spread, in bits a character. Words score low, random text high.
 * @param {string} text
 */
export function spreadOf(text) {
  const counts = new Map();
  for (const char of text) counts.set(char, (counts.get(char) ?? 0) + 1);
  let bits = 0;
  for (const count of counts.values()) bits -= (count / text.length) * Math.log2(count / text.length);
  return bits;
}

/** A value somebody made up to be read (words, a placeholder, one character repeated) is not what a generator gives. */
const looksRandom = (/** @type {string} */ value) => spreadOf(value) >= 3.6 && /\d/.test(value) && /[A-Za-z]/.test(value) && !/^(.)\1+$/.test(value);

/**
 * @typedef {object} Rule
 * @property {string} id
 * @property {string} finds what it is, for the report
 * @property {RegExp} pattern global; the first group, where there is one, is the secret itself
 * @property {(secret: string) => boolean} [only] a further test of what the pattern found
 */

/** @type {readonly Rule[]} */
export const RULES = Object.freeze([
  // The line a private key begins with in a file of its own. What follows it stands on other lines, and the next rule knows most of it.
  { id: 'private_key_pem', finds: 'the first line of a private key', pattern: /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY(?: BLOCK)?-----/g },
  // PKCS#8, PKCS#1 and SEC 1 as base64 or base64url: a sequence, its length in one, two or three bytes, the version, and what follows it in each form.
  { id: 'private_key_der', finds: 'a private key in its binary form, as text', pattern: new RegExp(`(?<![${B64}])(?:M[A-H][${B64}]CAQ(?:Aw|EE)[${B64}]{40,}|MI[E-H][${B64}]AgEAM[${B64}]{40,}|MII[${B64}]{2}[AQgw]IBA(?:DA|AKC)[${B64}]{40,}|b3BlbnNzaC1rZXktdjE[${B64}]{40,})`, 'g') },
  { id: 'private_key_jwk', finds: 'the private member of a key in JSON', pattern: new RegExp(`["'](?:d|pkcs8|privateKey|private_key)["']\\s*:\\s*["']([${B64}=]{40,})["']`, 'g') },
  { id: 'cloud_access_key', finds: 'an access key id of a cloud account', pattern: /(?<![A-Z0-9])(?:AKIA|ASIA)[0-9A-Z]{16}(?![A-Z0-9])/g },
  { id: 'code_host_token', finds: 'a token of a code host', pattern: /(?<![A-Za-z0-9_])(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{60,}|glpat-[A-Za-z0-9_-]{20,})/g },
  { id: 'registry_token', finds: 'a token of a package registry or a model hub', pattern: /(?<![A-Za-z0-9_])(?:npm_[A-Za-z0-9]{36}|hf_[A-Za-z0-9]{30,})(?![A-Za-z0-9])/g, only: (found) => looksRandom(found.slice(found.indexOf('_') + 1)) },
  { id: 'model_provider_key', finds: 'a key of a model provider', pattern: /(?<![A-Za-z0-9_-])sk-(?:ant-|proj-)?[A-Za-z0-9_-]{32,}/g, only: (found) => looksRandom(found.slice(3)) },
  { id: 'google_api_key', finds: 'an API key of Google', pattern: /(?<![A-Za-z0-9_-])AIza[0-9A-Za-z_-]{35}(?![A-Za-z0-9_-])/g },
  { id: 'google_oauth', finds: 'an access token or a client secret of Google sign-in', pattern: /(?<![A-Za-z0-9_-])(?:ya29\.[A-Za-z0-9_-]{30,}|GOCSPX-[A-Za-z0-9_-]{28})/g },
  { id: 'chat_token', finds: 'a token of a chat service', pattern: /(?<![A-Za-z0-9])xox[baprs]-[0-9A-Za-z-]{20,}/g },
  // The address is the secret: whoever has it posts to the channel.
  { id: 'chat_webhook', finds: 'the address of a webhook of a chat service', pattern: /https:\/\/(?:hooks\.slack\.com\/services\/T[A-Za-z0-9_]+\/B[A-Za-z0-9_]+\/[A-Za-z0-9_]{20,}|(?:[a-z]+\.)?discord(?:app)?\.com\/api\/webhooks\/\d+\/[A-Za-z0-9_-]{30,}|[a-z0-9-]+\.webhook\.office\.com\/webhookb2\/[A-Za-z0-9@/_-]{40,})/g },
  { id: 'payment_key', finds: 'a live key of a payment service', pattern: /(?<![A-Za-z0-9])[sr]k_live_[0-9A-Za-z]{20,}/g },
  { id: 'storage_account_key', finds: 'the key of a storage account', pattern: /AccountKey=([A-Za-z0-9+/]{60,}={0,2})/g },
  { id: 'signed_token', finds: 'a signed token (JWT)', pattern: /(?<![A-Za-z0-9_-])eyJ[A-Za-z0-9_-]{15,}\.eyJ[A-Za-z0-9_-]{15,}\.[A-Za-z0-9_-]{20,}/g },
  // A password in an address. Not one that is a variable, a placeholder or a pattern.
  { id: 'address_with_password', finds: 'an address with a password in it', pattern: /\b[a-z][a-z0-9+.-]{1,15}:\/\/[^\s:@/'"`<>{}$\\]{0,64}:([^\s@/'"`<>{}$\\*\[\]]{6,})@[A-Za-z0-9.[\]-]+/g, only: (found) => !/^(?:x+|\.+|password|passwd|secret|pass|redacted|changeme|example)$/i.test(found) },
  { id: 'assigned_secret', finds: 'a random value given to something named like a secret', pattern: new RegExp(`(?:password|passwd|secret|api[_-]?key|access[_-]?key|token|credential)["']?\\s*[:=]\\s*["'\`]([${B64}=]{24,})["'\`]`, 'gi'), only: looksRandom },
  // A header that carries a token, as it is pasted into a script or a note. A token that is a JWT is known by its own rule first.
  { id: 'bearer_header', finds: 'a token in a header of authorization', pattern: /authorization["']?\s*[:=]\s*["']?\s*(?:bearer|token|basic)\s+([A-Za-z0-9._~+/-]{20,}=*)/gi, only: looksRandom },
  // As in a file of settings (.env, YAML, ini): a name that says it is a secret, and a random value without quotes that is all that follows it on the line.
  { id: 'assigned_plain', finds: 'a random value without quotes given to something named like a secret', pattern: new RegExp(`(?:password|passwd|pwd|secret|api[_-]?key|access[_-]?key|token|credential)[A-Za-z0-9_-]*["']?[ \\t]*[:=][ \\t]*([${B64}=]{24,})[ \\t]*(?:[#;].*)?$`, 'gi'), only: looksRandom },
  // A password somebody thought of: in quotes, with letters, digits and a sign that no name has. Not a variable and not a placeholder.
  { id: 'assigned_password', finds: 'a password in quotes', pattern: /(?:password|passwd|pwd|passphrase)["']?\s*[:=]\s*["'`]([^"'`\s]{10,64})["'`]/gi, only: (found) => /[A-Za-z]/.test(found) && /\d/.test(found) && /[^A-Za-z0-9_.\/-]/.test(found) && !/[${}<>%]|\\|^\W+$/.test(found) && spreadOf(found) >= 3 },
]);

/**
 * The secrets one line holds: the rule and the very text that is the secret.
 * @param {string} line
 * @returns {{ rule: string, secret: string }[]}
 */
export function secretsIn(line) {
  /** @type {{ rule: string, secret: string }[]} */
  const found = [];
  // No rule finds anything in a line without one of these: most lines are passed over at once.
  if (!/-----BEGIN|M[A-H]|MI[E-I]|b3Blbn|["'](?:d|pkcs8|private)|AKIA|ASIA|gh[pousr]_|github_pat_|glpat-|npm_|hf_|ya29\.|GOCSPX-|sk-|AIza|xox[baprs]-|k_live_|AccountKey=|eyJ|:\/\/|authorization|password|passwd|pwd|passphrase|secret|key|token|credential/i.test(line)) return found;
  for (const { id, pattern, only } of RULES) {
    for (const match of line.matchAll(pattern)) {
      const secret = match[1] ?? match[0];
      // One text is one finding, under the first rule that knows it.
      if ((!only || only(secret)) && !found.some((one) => one.secret === secret)) found.push({ rule: id, secret });
    }
  }
  return found;
}
