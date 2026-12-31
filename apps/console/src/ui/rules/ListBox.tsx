/** @jsxRuntime automatic */
import { useState, type ReactNode } from 'react';
import type { Json } from '../../definition.js';
import { typedOf } from '../../rules.js';
import { TextBox } from '../connect/fields.js';

export interface ListBoxProps {
  readonly label: string;
  readonly hint?: string;
  readonly values: Json | undefined;
  /** What the lines say, beside what was there. */
  read(typed: string): readonly Json[];
  onChange(values: readonly Json[]): void;
}

/** Several values, one on each line. The blank line somebody has just begun is theirs, and none of the values. */
export function ListBox({ label, hint, values, read, onChange }: ListBoxProps): ReactNode {
  const [typed, setTyped] = useState<string | undefined>(undefined);
  const theirs = typed !== undefined && JSON.stringify(read(typed)) === JSON.stringify(values);
  return <TextBox label={label} {...(hint === undefined ? {} : { hint })} long plain value={theirs ? typed : typedOf(values)} onType={(text) => (setTyped(text), onChange(read(text)))} />;
}
