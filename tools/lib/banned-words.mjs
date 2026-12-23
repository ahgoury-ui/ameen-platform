/**
 * Vocabulary the engine must not contain (Part 2 rule 7). A plural "s" or "es" is matched as well.
 * What is deliberately absent, and why: docs/decisions/0002-banned-words.md.
 */
export const INDUSTRY_WORDS = [
  // Bank
  'bank', 'banker', 'banking', 'iban', 'loan', 'mortgage', 'overdraft', 'cheque',
  'credit card', 'debit card', 'beneficiary', 'beneficiaries', 'remittance',
  'sharia', 'shariah', 'murabaha', 'ijara', 'sukuk', 'tawarruq', 'takaful', 'zakat', 'riba',
  // Hotel
  'hotel', 'hotelier', 'hospitality', 'hostel', 'concierge', 'minibar', 'front desk',
  'room booking', 'room service', 'room rate', 'room type', 'guest room', 'hotel guest',
  // Clinic
  'clinic', 'clinical', 'clinician', 'patient', 'physician', 'nurse', 'hospital',
  'medical', 'medication', 'prescription', 'dentist', 'dental', 'radiology', 'surgery', 'surgeries', 'vaccine',
  'doctor visit', 'book appointment', 'appointment booking', 'appointment slot',
];

/** Long, distinctive words: caught anywhere inside a longer word, as in "hotelid" or "demohotel". */
export const STEMS_ANYWHERE = ['hotel', 'clinic', 'mortgage', 'murabaha'];

/** Short words that ordinary English contains: caught only when joined to one of JOINED_NOUNS, as in "bankaccount". */
export const STEMS_BEFORE_NOUN = ['bank', 'loan', 'iban', 'patient'];
export const JOINED_NOUNS = [
  'account', 'amount', 'api', 'balance', 'branch', 'card', 'client', 'code', 'customer', 'data', 'details',
  'id', 'info', 'name', 'number', 'rate', 'record', 'service', 'statement', 'status', 'transfer', 'type',
];

/** What may separate the words of one term: spaces, line breaks, comment markers and dashes. */
const SPACE = '\\s_*/#>';
const DASH = '\\u2010-\\u2015-';
export const SEPARATOR = `[${SPACE}${DASH}]`;

/**
 * Claims that must not appear anywhere in the repository (Part 2 rule 14), with the pattern for each.
 * As two words, "quantum proof" is also ordinary cryptography: "post-quantum proof", "quantum proof of ...".
 */
export const FORBIDDEN_CLAIMS = [
  { term: 'quantum-proof', pattern: `quantum(?:[${DASH}]${SEPARATOR}*)?proof` },
  {
    term: 'quantum-proof',
    pattern: `(?<!post${SEPARATOR}*)quantum[${SPACE}]+proof(?!${SEPARATOR}+of(?![a-z]))`,
  },
  { term: 'unhackable', pattern: 'unhackable' },
  { term: 'fully compliant', pattern: `fully${SEPARATOR}*compliant` },
  { term: 'certified', pattern: 'certified' },
];
