/** @jsxRuntime automatic */
import type { ReactNode } from 'react';
import { at, type Json, type Row } from '../../definition.js';
import { EFFECTS, VALUES, isRow, listed, numberOf, typedOf, withEffect, withKind, without } from '../../rules.js';
import { stateOf } from '../../values.js';
import { Check, Pick, TextBox } from '../connect/fields.js';
import { useAround } from '../context.js';
import { ConditionView } from './ConditionView.js';
import { ListBox } from './ListBox.js';

export interface FormProps {
  readonly row: Row;
  onChange(row: Row): void;
}

/** A choice, with what is there now even where it is none of them. */
const withOwn = (value: string, options: readonly (readonly [string, string])[]): readonly (readonly [string, string])[] => (options.some(([one]) => one === value) ? options : [[value, value], ...options]);

/** What goes with one effect and no other. */
function OfEffect({ row, onChange }: FormProps): ReactNode {
  const { texts } = useAround();
  const confirmation = isRow(row['confirmation']) ? row['confirmation'] : {};
  switch (row['effect']) {
    case 'confirm': {
      const more = Object.keys(confirmation).filter((name) => name !== 'dualControl');
      const set = (dualControl: boolean): void => {
        const next = without(confirmation, { dualControl: dualControl ? true : undefined });
        onChange(without(row, { confirmation: Object.keys(next).length === 0 ? undefined : next }));
      };
      return (
        <>
          <Check label={texts['q.dualControl']} hint={texts['q.dualControlHint']} value={confirmation['dualControl'] === true} onSet={set} />
          {more.length > 0 && <p className="hint">{texts['q.moreInJson']}: <code dir="ltr">{more.join(', ')}</code></p>}
        </>
      );
    }
    case 'step_up':
      return <Pick label={texts['q.requiredLevel']} value={typedOf(row['requiredAuthLevel'])} options={[['', texts['q.usualLevel']], ...(VALUES.auth_level ?? []).slice(1).map((level) => [level, stateOf(texts, level)] as const)]} onPick={(level) => onChange(without(row, { requiredAuthLevel: level }))} />;
    case 'escalate':
      return <TextBox label={texts['q.queue']} hint={texts['q.queueHint']} plain value={typedOf(row['queue'])} onType={(queue) => onChange(without(row, { queue }))} />;
    default:
      return null;
  }
}

export function RuleForm({ row, onChange }: FormProps): ReactNode {
  const { texts } = useAround();
  const effect = typedOf(row['effect']);
  const reason = (change: Readonly<Record<string, Json>>): void => {
    const next = without(isRow(row['reason']) ? row['reason'] : {}, change);
    onChange(without(row, { reason: Object.keys(next).length === 0 ? undefined : next }));
  };
  return (
    <>
      <TextBox label={texts['q.id']} hint={texts['q.idHint']} plain value={typedOf(row['id'])} onType={(id) => onChange({ ...row, id })} />
      <TextBox label={texts['q.description']} value={typedOf(row['description'])} onType={(description) => onChange(without(row, { description }))} />
      <h4>{texts['q.when']}</h4>
      <ConditionView condition={row['when'] ?? null} name="1" onChange={(when) => onChange({ ...row, when })} />
      <h4>{texts['q.then']}</h4>
      <Pick label={texts['q.effectOf']} value={effect} options={withOwn(effect, EFFECTS.map((one) => [one, stateOf(texts, one)]))} onPick={(next) => onChange(withEffect(row, next))} />
      <OfEffect row={row} onChange={onChange} />
      <TextBox label={texts['q.reasonCode']} hint={texts['q.reasonCodeHint']} plain value={typedOf(at(row, 'reason.code'))} onType={(code) => reason({ code })} />
      <TextBox label={texts['q.reasonMessage']} hint={texts['q.reasonMessageHint']} value={typedOf(at(row, 'reason.message'))} onType={(message) => reason({ message })} />
    </>
  );
}

function Velocity({ row, onChange }: FormProps): ReactNode {
  const { texts } = useAround();
  const per = typedOf(row['per']);
  return (
    <>
      <Pick label={texts['q.per']} value={per} options={withOwn(per, (['customer', 'session', 'tenant'] as const).map((one) => [one, texts[`q.per.${one}`]]))} onPick={(next) => onChange({ ...row, per: next })} />
      <TextBox label={texts['q.maxCount']} plain value={typedOf(row['maxCount'])} onType={(typed) => onChange({ ...row, maxCount: numberOf(typed) })} />
      <TextBox label={texts['q.window']} hint={texts['q.windowHint']} plain value={typedOf(row['windowSeconds'])} onType={(typed) => onChange({ ...row, windowSeconds: numberOf(typed) })} />
      <TextBox label={texts['q.maxTotal']} hint={texts['q.maxTotalHint']} plain value={typedOf(row['maxTotal'])} onType={(maxTotal) => onChange(without(row, { maxTotal }))} />
    </>
  );
}

export function LimitForm({ row, onChange }: FormProps): ReactNode {
  const { texts } = useAround();
  const [kind, effect] = [typedOf(row['kind']), typedOf(row['effect'] ?? 'deny')];
  return (
    <>
      <TextBox label={texts['q.id']} hint={texts['q.idHint']} plain value={typedOf(row['id'])} onType={(id) => onChange({ ...row, id })} />
      <Pick label={texts['q.limitKind']} value={kind} options={withOwn(kind, [['velocity', texts['q.velocity']], ['ceiling', texts['q.ceiling']]])} onPick={(next) => onChange(withKind(row, next))} />
      <ListBox label={texts['q.actions']} hint={texts['q.actionsHint']} values={row['actions']} read={(typed) => listed(typed, row['actions'], (line) => line.trim())} onChange={(actions) => onChange({ ...row, actions })} />
      {kind === 'ceiling' ? <TextBox label={texts['q.max']} hint={texts['q.maxTotalHint']} plain value={typedOf(row['max'])} onType={(max) => onChange({ ...row, max })} /> : <Velocity row={row} onChange={onChange} />}
      <TextBox label={texts['q.currency']} hint={texts['q.currencyHint']} plain value={typedOf(row['currency'])} onType={(currency) => onChange(without(row, { currency }))} />
      <Pick label={texts['q.limitEffect']} value={effect} options={withOwn(effect, (['deny', 'escalate'] as const).map((one) => [one, stateOf(texts, one)]))} onPick={(next) => onChange({ ...row, effect: next })} />
    </>
  );
}
