/** @jsxRuntime automatic */
import type { ReactNode } from 'react';
import type { Json, Row } from '../../definition.js';
import { FIELDS, NEW_CONDITION, VALUES, asked, isRow, kindOf, listOf, operatorsOf, partsOf, reshaped, shapeOf, takesList, typedOf, valueOf, type Shape } from '../../rules.js';
import type { TextKey } from '../../texts/en.js';
import { stateOf } from '../../values.js';
import { Pick, TextBox } from '../connect/fields.js';
import { useAround } from '../context.js';
import { ListBox } from './ListBox.js';

export interface ConditionProps {
  readonly condition: Json;
  /** Which one it is, for whoever hears only the name of a field: "2.1". */
  readonly name: string;
  onChange(condition: Row): void;
  /** Not given for the only one there is. */
  readonly onRemove?: (() => void) | undefined;
}

/** Stands for a field of the action, whose name is typed. */
const OWN = 'args.';
const SHAPES: readonly (readonly [Shape, TextKey])[] = [['one', 'q.shapeOne'], ['all', 'q.shapeAll'], ['any', 'q.shapeAny'], ['not', 'q.shapeNot']];
/** As deep as the server takes them. */
const DEEPEST = 8;

function ValueInput({ condition, label, onChange }: { readonly condition: Row; readonly label: string; onChange(value: Json | undefined): void }): ReactNode {
  const { texts } = useAround();
  const [field, op] = [String(condition['field'] ?? ''), String(condition['op'] ?? '')];
  const kind = kindOf(field);
  const typed = typedOf(condition['value']);
  const give = (text: string): void => onChange(valueOf(field, op, text, condition['value']));
  const list = takesList(op);
  if (op === 'exists' || (kind === 'boolean' && !list)) return <Pick label={label} value={typed} options={[['true', texts['v.yes']], ['false', texts['v.no']]]} onPick={give} />;
  const choices = list ? undefined : VALUES[kind];
  if (choices) return <Pick label={label} value={typed} options={[...(choices.includes(typed) ? [] : [[typed, texts['u.choose']] as const]), ...choices.map((one) => [one, stateOf(texts, one)] as const)]} onPick={give} />;
  const hint = op === 'time_between' ? 'q.hintClock' : op === 'between' ? 'q.hintBetween' : list ? 'u.oneLine' : kind === 'date' ? 'q.hintDate' : field === 'time.dayOfWeek' ? 'q.hintDay' : kind === 'dynamic' ? 'q.hintOwn' : undefined;
  const about = { label, ...(hint === undefined ? {} : { hint: texts[hint] }) };
  if (list) return <ListBox {...about} values={condition['value']} read={(text) => listOf(valueOf(field, op, text, condition['value']))} onChange={onChange} />;
  return <TextBox {...about} plain value={typed} onType={give} />;
}

function Comparison({ condition, name, onChange }: Omit<ConditionProps, 'condition' | 'onRemove'> & { readonly condition: Row }): ReactNode {
  const { texts } = useAround();
  const [field, op] = [String(condition['field'] ?? ''), String(condition['op'] ?? '')];
  const known = Object.hasOwn(FIELDS, field);
  const operators = operatorsOf(kindOf(field)) as readonly string[];
  const label = (text: TextKey): string => `${texts[text]} (${name})`;
  return (
    <div className="comparison">
      <Pick label={label('q.field')} value={known ? field : OWN} options={[...Object.keys(FIELDS).map((one) => [one, `${texts[`q.f.${one}` as TextKey]} (${one})`] as const), [OWN, texts['q.ownField']]]} onPick={(next) => onChange(asked(condition, { field: next }))} />
      {!known && <TextBox label={label('q.ownName')} hint={texts['q.ownNameHint']} plain value={field} onType={(next) => onChange(asked(condition, { field: next }))} />}
      <Pick label={label('q.op')} value={op} options={[...(operators.includes(op) ? [] : [[op, op] as const]), ...operators.map((one) => [one, texts[`q.op.${one}` as TextKey]] as const)]} onPick={(next) => onChange(asked(condition, { op: next }))} />
      <ValueInput condition={condition} label={label('q.value')} onChange={(value) => onChange(value === undefined ? { field, op } : { ...condition, value })} />
    </div>
  );
}

/** A condition with all that is in it. What stands together is one group, for the eye and for a screen reader. */
export function ConditionView({ condition: given, name, onChange, onRemove }: ConditionProps): ReactNode {
  const { texts } = useAround();
  const condition = isRow(given) ? given : NEW_CONDITION;
  const shape = shapeOf(condition);
  const parts = partsOf(condition);
  const put = (next: readonly Json[]): void => onChange({ [shape]: next });
  const deep = name.split('.').length >= DEEPEST;
  return (
    <div className="condition" role="group" aria-label={`${texts['q.condition']} ${name}`}>
      <Pick label={`${texts['q.shape']} (${name})`} value={shape} options={SHAPES.filter(([one]) => !deep || one === shape || one === 'one').map(([one, text]) => [one, texts[text]])} onPick={(next) => onChange(reshaped(condition, next as Shape))} />
      {shape === 'one' && <Comparison condition={condition} name={name} onChange={onChange} />}
      {shape === 'not' && <ConditionView condition={parts[0] ?? NEW_CONDITION} name={`${name}.1`} onChange={(next) => onChange({ not: next })} />}
      {(shape === 'all' || shape === 'any') && (
        <>
          {parts.map((part, index) => <ConditionView key={`${parts.length} ${index}`} condition={part} name={`${name}.${index + 1}`} onChange={(next) => put(parts.map((one, place) => (place === index ? next : one)))} onRemove={parts.length < 2 ? undefined : () => put(parts.filter((_, place) => place !== index))} />)}
          <button type="button" aria-label={`${texts['q.addCondition']} (${name})`} onClick={() => put([...parts, NEW_CONDITION])}>{texts['q.addCondition']}</button>
        </>
      )}
      {onRemove && <button type="button" className="grave" aria-label={`${texts['q.removeCondition']} (${name})`} onClick={onRemove}>{texts['q.removeCondition']}</button>}
    </div>
  );
}
