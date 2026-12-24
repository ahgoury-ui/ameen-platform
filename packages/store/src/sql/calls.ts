import type { Token } from './tokens.js';

/*
 * Finds what in a statement could call a function that is not built in. A function can do anything,
 * so a migration may call only these without a reason.
 */
const BUILT_IN = new Set([
  'coalesce', 'nullif', 'greatest', 'least', 'lower', 'upper', 'length', 'char_length', 'octet_length', 'substr', 'replace', 'trim', 'btrim', 'starts_with', 'concat',
  'abs', 'round', 'floor', 'ceil', 'mod', 'sum', 'min', 'max', 'count', 'now', 'clock_timestamp', 'gen_random_uuid', 'jsonb_typeof', 'json_valid', 'json_type', 'unixepoch',
]);
/** Words before a parenthesis that no function can be named after, and types with a length. */
const SYNTAX = new Set([
  'CHECK', 'UNIQUE', 'VALUES', 'IN', 'ANY', 'ALL', 'SOME', 'EXISTS', 'AND', 'OR', 'NOT', 'WHERE', 'CASE', 'WHEN', 'THEN', 'ELSE', 'DEFAULT', 'AS', 'WITH', 'SELECT', 'FROM', 'SET', 'IS', 'ARRAY', 'ROW', 'CAST',
  'NUMERIC', 'DECIMAL', 'VARCHAR', 'CHAR', 'CHARACTER', 'VARYING', 'TIMESTAMP', 'TIMESTAMPTZ', 'TIME',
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

function isSyntax(tokens: readonly Token[], index: number): boolean {
  const word = wordAt(tokens, index);
  if (word === 'KEY') return ['PRIMARY', 'FOREIGN'].includes(wordAt(tokens, index - 1));
  if (word === 'CONFLICT') return wordAt(tokens, index - 1) === 'ON';
  if (word === 'INCLUDE') return isSymbol(tokens[index - 1], ')');
  return SYNTAX.has(word);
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
    if (BUILT_IN.has(plain) || (start === at - 1 && isSyntax(tokens, start))) continue;
    return name;
  }
  return undefined;
}
