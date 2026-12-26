/**
 * The tools of a server as operations, for a person who decides which to use. What a server says
 * about its own tools is shown and decides nothing: a tool is never taken for a read because the
 * server hints at it.
 */
import type { JsonObject } from '@ameen/kernel';
import { isRecord } from '../common.js';
import { isForbiddenKey } from '../pointer.js';
import { TOOL_NAME, type ToolDefinition } from '../mcp/tools.js';
import { Budget, flatten, shownText } from './fields.js';
import { takesKey, verbOf, wordsIn, type ImportedOperation, type SkippedOperation } from './operations.js';

const MAX_INPUTS = 40;

function readTool({ name, digest, definition }: ToolDefinition, budget: Budget): ImportedOperation | string {
  if (!TOOL_NAME.test(name) || isForbiddenKey(name)) return 'name_unusable';
  const schema = definition['inputSchema'];
  if (!isRecord(schema)) return 'parameter_unusable';
  const empty = !isRecord(schema['properties']) || Object.keys(schema['properties']).length === 0;
  const flat = empty ? { fields: [], leftOut: [] } : flatten({ root: schema as JsonObject, budget, lists: false }, schema, '');
  if (flat.leftOut.some(({ required }) => required)) return 'parameter_unusable';
  const key = flat.fields.find((field) => field.type === 'string' && field.pointer === `/${field.name}` && takesKey(field.name));
  const inputs = flat.fields.filter((field) => field !== key);
  if (inputs.length > MAX_INPUTS) return 'too_many_inputs';
  const output = definition['outputSchema'];
  const outputs = isRecord(output) ? flatten({ root: output as JsonObject, budget, lists: true }, output, '', false) : { fields: [], leftOut: [] };
  const annotations = isRecord(definition['annotations']) ? definition['annotations'] : {};
  const looks = verbOf(name) === 'looks';
  return {
    name, access: looks ? 'unclear' : 'write',
    notes: [...(looks ? ['tool_may_read'] : []), ...(annotations['readOnlyHint'] === true ? ['server_says_reads'] : []), ...(annotations['destructiveHint'] === true ? ['server_says_destroys'] : []), ...(isRecord(output) ? [] : ['no_result_described'])],
    title: shownText(definition['title'] ?? annotations['title'], 120) || shownText(wordsIn(name).join(' '), 120) || name, description: shownText(definition['description'], 500),
    inputs, outputs: outputs.fields, leftOut: [...flat.leftOut, ...outputs.leftOut], ...(key ? { idempotency: key.name } : {}), tool: { digest },
  };
}

export function readTools(tools: readonly ToolDefinition[]): { readonly operations: readonly ImportedOperation[]; readonly skipped: readonly SkippedOperation[] } {
  const budget = new Budget();
  const operations: ImportedOperation[] = [];
  const skipped: SkippedOperation[] = [];
  const seen = new Map<string, number>();
  for (const { name } of tools) seen.set(name.toLowerCase(), (seen.get(name.toLowerCase()) ?? 0) + 1);
  for (const tool of tools) {
    // Two names a person would take for one another are both left out.
    const read = (seen.get(tool.name.toLowerCase()) ?? 0) > 1 ? 'names_look_alike' : readTool(tool, budget);
    if (typeof read === 'string') skipped.push({ name: shownText(tool.name, 120), reason: read });
    else operations.push(read);
  }
  return { operations, skipped };
}
