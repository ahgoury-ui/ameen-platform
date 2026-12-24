import type { Token } from './tokens.js';

/*
 * Finds what in a statement could call a function that is not built in. A function can do anything,
 * so a migration may call only these without a reason.
 */
const BUILT_IN = new Set([
  'coalesce', 'nullif', 'greatest', 'least', 'lower', 'upper', 'length', 'char_length', 'octet_length', 'substr', 'replace', 'trim', 'btrim', 'starts_with', 'concat',
  'abs', 'round', 'floor', 'ceil', 'mod', 'sum', 'min', 'max', 'count', 'now', 'clock_timestamp', 'gen_random_uuid', 'jsonb_typeof', 'json_valid', 'json_type', 'unixepoch',
]);
/** Words that PostgreSQL's grammar never takes for the name of a function when they stand unquoted. */
const NEVER_NAMES = new Set([
  'CHECK', 'UNIQUE', 'IN', 'ANY', 'ALL', 'SOME', 'AND', 'OR', 'NOT', 'WHERE', 'CASE', 'WHEN', 'THEN', 'ELSE', 'DEFAULT', 'AS', 'WITH', 'SELECT', 'FROM', 'ARRAY', 'CAST',
  'VALUES', 'EXISTS', 'ROW',
]);
const INDEX_METHODS = new Set(['BTREE', 'HASH', 'GIN', 'GIST', 'BRIN', 'SPGIST']);
const BEFORE_TABLE = new Set(['TABLE', 'INTO', 'REFERENCES', 'ONLY']);
const BEFORE_NAME = new Set([...BEFORE_TABLE, 'COLLATE', 'INDEX', 'CONCURRENTLY']);

const wordAt = (tokens: readonly Token[], index: number): string => (tokens[index]?.kind === 'word' ? tokens[index].value.toUpperCase() : '');
const isSymbol = (token: Token | undefined, value: string): boolean => token?.kind === 'symbol' && token.value === value;

/** Whether a name at this place names a table, an index or a collation, by the grammar of the statement. */
function isNamePlace(tokens: readonly Token[], index: number, words: ReadonlySet<string>): boolean {
  const before = wordAt(tokens, index - 1);
  const createsIndex = wordAt(tokens, 0) === 'CREATE' && (wordAt(tokens, 1) === 'INDEX' || wordAt(tokens, 2) === 'INDEX');
  if (before === 'ON') return createsIndex && tokens.findIndex((_, at) => wordAt(tokens, at) === 'ON') === index - 1;
  if (before === 'FROM') return index === 2 && wordAt(tokens, 0) === 'DELETE';
  if (before === 'UPDATE') return index === 1;
  if (before === 'EXISTS') return ['NOT', 'IF'].includes(wordAt(tokens, index - 2)) && ['IF', 'TABLE', 'INDEX', 'CONCURRENTLY'].includes(wordAt(tokens, index - 3));
  if (before === 'USING') return createsIndex && INDEX_METHODS.has(wordAt(tokens, index));
  return words.has(before);
}

/** Words that only their neighbours tell from the name of a function. */
function isSyntax(tokens: readonly Token[], index: number): boolean {
  const word = wordAt(tokens, index);
  if (word === 'KEY') return ['PRIMARY', 'FOREIGN'].includes(wordAt(tokens, index - 1));
  if (word === 'CONFLICT') return wordAt(tokens, index - 1) === 'ON';
  if (word === 'INCLUDE') return isSymbol(tokens[index - 1], ')') && wordAt(tokens, 0) === 'CREATE' && wordAt(tokens, 1) !== 'TABLE';
  return NEVER_NAMES.has(word);
}

/** How many parentheses are open before this place. */
const depthAt = (tokens: readonly Token[], index: number): number =>
  tokens.slice(0, index).reduce((depth, token) => depth + (isSymbol(token, '(') ? 1 : isSymbol(token, ')') ? -1 : 0), 0);

/** Words that can stand where a column's name does, and are none. */
const NO_COLUMN = new Set([...NEVER_NAMES, 'CONSTRAINT', 'COLUMN']);

/** Whether a column is being defined and this place is where its type belongs: straight after its name. */
function followsColumnName(tokens: readonly Token[], index: number): boolean {
  const [column, before] = [tokens[index - 1], index - 2];
  if (wordAt(tokens, 1) !== 'TABLE' || (column?.kind !== 'word' && column?.kind !== 'name') || NO_COLUMN.has(wordAt(tokens, index - 1))) return false;
  if (wordAt(tokens, 0) === 'CREATE') return depthAt(tokens, index) === 1 && (isSymbol(tokens[before], '(') || isSymbol(tokens[before], ','));
  if (wordAt(tokens, 0) !== 'ALTER' || depthAt(tokens, index) !== 0) return false;
  return ['ADD', 'COLUMN'].includes(wordAt(tokens, before)) || (wordAt(tokens, before) === 'EXISTS' && wordAt(tokens, before - 1) === 'NOT') || wordAt(tokens, index - 1) === 'TYPE';
}

/** Whether this place is the type in `CAST(... AS type)`. */
function followsCast(tokens: readonly Token[], index: number): boolean {
  if (wordAt(tokens, index - 1) !== 'AS') return false;
  const depth = depthAt(tokens, index);
  const open = tokens.findLastIndex((token, at) => at < index && isSymbol(token, '(') && depthAt(tokens, at) === depth - 1);
  return wordAt(tokens, open - 1) === 'CAST';
}

/** `name(10)` or `name(10, 2)` where the grammar wants a type: a column's, or that of a cast. The same text elsewhere is a call. */
function isSizedType(tokens: readonly Token[], start: number, open: number): boolean {
  const [size, next, scale, end] = tokens.slice(open + 1, open + 5);
  const sized = size?.kind === 'number' && (isSymbol(next, ')') || (isSymbol(next, ',') && scale?.kind === 'number' && isSymbol(end, ')')));
  if (!sized) return false;
  const from = wordAt(tokens, open - 1) === 'VARYING' && ['CHARACTER', 'CHAR', 'BIT'].includes(wordAt(tokens, open - 2)) ? open - 2 : start;
  return (isSymbol(tokens[from - 1], ':') && isSymbol(tokens[from - 2], ':')) || followsCast(tokens, from) || followsColumnName(tokens, from);
}

/** The first thing that is, or could be, such a call; `undefined` when there is none. */
export function foreignCall(tokens: readonly Token[]): string | undefined {
  for (const [at, token] of tokens.entries()) {
    const opens = isSymbol(token, '(');
    if (!opens && !isSymbol(token, '.')) continue;
    const previous = tokens[at - 1];
    // `(row).f` calls f(row) when the row has no field f.
    if (!opens && isSymbol(previous, ')')) return `a name after ")."`;
    if (previous?.kind !== 'word' && previous?.kind !== 'name') continue;
    let start = at - 1;
    while (isSymbol(tokens[start - 1], '.')) start -= 2;
    const name = tokens.slice(Math.max(start, 0), opens ? at : at + 2).map(({ value }) => value).join('');
    if (isNamePlace(tokens, start, opens ? BEFORE_TABLE : BEFORE_NAME)) continue;
    // `kv.f` calls f(kv) when the table has no column f.
    if (!opens) {
      if (isSymbol(tokens[at + 2], '(') && name === `pg_catalog.${tokens[at + 1]?.value}`) continue;
      return name;
    }
    const plain = previous.kind === 'word' ? name.replace(/^pg_catalog\./, '').toLowerCase() : '';
    if (BUILT_IN.has(plain) || (start === at - 1 && isSyntax(tokens, start)) || isSizedType(tokens, start, at)) continue;
    return name;
  }
  return undefined;
}
