/** What a tool returned, as one JSON value. A result is data: nothing in it is ever an instruction. */
import { ErrorCodes, type JsonObject, type JsonValue } from '@ameen/kernel';
import { fail, isRecord } from '../common.js';
import { readJson } from '../json-text.js';

const MAX_ITEMS = 100;

/**
 * A text of a result. One that starts as a list or an object is one whole JSON value and nothing
 * beside it, or it is refused: a value cut in half, two values in a row or JSON inside a sentence
 * would reach a mapping, a mask and a reader as a text in which nobody finds the fields
 * (decision 0023). Any other text is a text.
 */
function textValue(text: string): JsonValue {
  if (!/^\s*[[{]/.test(text)) return { text };
  const value = readJson(text);
  if (value === undefined) throw fail(ErrorCodes.UNAVAILABLE, 'tool_text_not_json');
  return value;
}

/** The value of a tool's result: its structured content, or its one text, or the list of its texts. Pictures, sound and links are named and not passed on. */
export function valueOfResult(result: JsonObject): JsonValue {
  const structured = result['structuredContent'];
  if (structured !== undefined) {
    if (!isRecord(structured)) throw fail(ErrorCodes.UNAVAILABLE, 'tool_result_invalid');
    return structured as JsonObject;
  }
  const content = result['content'];
  if (!Array.isArray(content) || content.length > MAX_ITEMS) throw fail(ErrorCodes.UNAVAILABLE, 'tool_result_invalid');
  const items = (content as readonly JsonValue[]).map((item): JsonValue => {
    if (!isRecord(item) || typeof item['type'] !== 'string') throw fail(ErrorCodes.UNAVAILABLE, 'tool_result_invalid');
    if (item['type'] !== 'text') return { omitted: item['type'].slice(0, 32) };
    if (typeof item['text'] !== 'string') throw fail(ErrorCodes.UNAVAILABLE, 'tool_result_invalid');
    return textValue(item['text']);
  });
  return items.length === 1 ? (items[0] as JsonValue) : items.length === 0 ? {} : { content: items };
}
