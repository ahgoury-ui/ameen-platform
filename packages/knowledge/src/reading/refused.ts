/**
 * Why a document is not read. This file and what the readers use have nothing of the platform in
 * them: they also run in a process of their own, which is given their code and no other.
 */
/** Every reason a reader may give, with what the staff are told. The words are said here and never by the process that read the document: from there only the name of a reason is taken. */
export const READ_REFUSALS = Object.freeze({
  format_unsupported: 'this kind of file is not read. Save it as PDF, Word (.docx), Excel (.xlsx), PowerPoint (.pptx), text, Markdown, HTML, JSON or CSV',
  format_mismatch: 'what is in the file is not what its name says. Open it in the program it was made with and save it again',
  locked: 'the file is locked with a password. Save it without one',
  encoding_unknown: 'the encoding this document names is not one that can be read. Save it as UTF-8',
  encoding_broken: 'the document is not readable text in the encoding it names. Save it as UTF-8',
  too_large: 'the document, or what it unpacks to, is larger than what is read. Split it',
  too_deep: 'the parts of the document are nested too deeply',
  malformed: 'the document is damaged, its JSON or XML is not well formed, or a table in it has more than 200 columns. Open it in the program it was made with and save it again',
  not_calculated: 'the sheet has formulas whose results are not in the file. Open it in Excel and save it again',
  no_text: 'the document holds no text that can be searched. Text in pictures and scanned pages is not read: give it as text',
  too_many_passages: 'the document gives more passages than one source may have. Split it',
  reading_too_long: 'reading the document took too long and was stopped. Save it again in a simpler form, or split it',
  reading_failed: 'the document could not be read: it is damaged, or it needs more memory than reading may take. Save it again in a simpler form, or split it',
} as const);
export type ReadReason = keyof typeof READ_REFUSALS;
export const isReadReason = (value: unknown): value is ReadReason => typeof value === 'string' && Object.hasOwn(READ_REFUSALS, value);

export class Refused extends Error {
  readonly code = 'validation_failed';
  readonly details: { readonly reason: ReadReason; readonly detail: string };

  constructor(reason: ReadReason, detail: string = READ_REFUSALS[reason]) {
    super(`knowledge: ${detail}`);
    this.name = 'Refused';
    this.details = { reason, detail };
  }
}

export const refused = (reason: ReadReason, detail?: string): Refused => new Refused(reason, detail);
