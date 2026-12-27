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
  too_many_scans: 'the document has more pages that are pictures than are read at once. Split it',
  too_many_passages: 'the document gives more passages than one source may have. Split it',
  reading_too_long: 'reading the document took too long and was stopped. Save it again in a simpler form, or split it',
  picture_form: 'this kind of picture is not read. Save it as one plain PNG or JPEG: not animated, not interlaced, not in the colours of a printing press',
  picture_too_large: 'the picture is larger than what is read: 10,000 dots a side and 20 million in all. Scan the page at 300 dots an inch',
  picture_too_full: 'there is more writing on the page than is read at once. Give it as two pictures or more',
  picture_turned: 'the page lies on its side. Turn the picture and give it again',
  picture_unclear: 'too little of the picture could be read with certainty. Give a sharper picture, taken straight from above, the right way up and in even light, or give the text',
  picture_language: 'the picture holds Arabic writing, and this server reads only English in pictures. Give the text, or ask the operator to switch Arabic on',
  models_missing: 'this server is not set up to read pictures. Nothing is wrong with yours. Tell the operator',
  models_changed: 'the files this server reads pictures with are not the ones it was given. Pictures are not read until the operator has looked at it',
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
