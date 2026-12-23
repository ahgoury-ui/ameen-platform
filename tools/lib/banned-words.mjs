/**
 * Vocabulary the engine must not contain (Part 2 rule 7). A plural "s" or "es" is matched as well.
 * What is deliberately absent, and why: docs/decisions/0002-banned-words.md.
 */
export const INDUSTRY_WORDS = [
  // Bank
  'bank', 'banker', 'banking', 'iban', 'sort code', 'loan', 'mortgage', 'overdraft', 'cheque',
  'credit card', 'debit card', 'beneficiary', 'beneficiaries', 'remittance',
  'sharia', 'shariah', 'murabaha', 'ijara', 'sukuk', 'tawarruq', 'takaful', 'zakat', 'riba',
  // Hotel
  'hotel', 'hotelier', 'hospitality', 'hostel', 'concierge', 'minibar', 'front desk',
  'room booking', 'room service', 'room rate', 'room type', 'guest room', 'hotel guest',
  // Clinic
  'clinic', 'clinical', 'clinician', 'patient', 'doctor', 'physician', 'nurse', 'hospital',
  'medical', 'medication', 'prescription', 'dentist', 'dental', 'radiology', 'surgery', 'surgeries', 'vaccine',
  'appointment',
];

/** Claims that must not appear anywhere in the repository (Part 2 rule 14). */
export const FORBIDDEN_CLAIMS = ['quantum-proof', 'unhackable', 'fully compliant', 'certified'];
