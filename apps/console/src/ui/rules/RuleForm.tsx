/** @jsxRuntime automatic */
import type { ReactNode } from 'react';
import { at, type Json, type Row } from '../../definition.js';
import { EFFECTS, VALUES, isRow, listOf, numberOf, typedOf, withEffect, withKind, without } from '../../rules.js';
import { stateOf } from '../../values.js';
import { Check, Pick, TextBox } from '../connect/fields.js';
import { useAround } from '../context.js';
import { ConditionView } from './ConditionView.js';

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
          <Check label={texts['r.dualControl']} hint={texts['r.dualControlHint']} value={confirmation['dualControl'] === true} onSet={set} />
          {more.length > 0 && <p className="hint">{texts['r.moreInJson']}: <code dir="ltr">{more.join(', ')}</code></p>}
        </>
      );
    }
    case 'step_up':
      return <Pick label={texts['r.requiredLevel']} value={typedOf(row['requiredAuthLevel'])} options={[['', texts['r.usualLevel']], ...(VALUES.auth_level ?? []).slice(1).map((level) => [level, stateOf(texts, level)] as const)]} onPick={(level) => onChange(without(row, { requiredAuthLevel: level }))} />;
    case 'escalate':
      return <TextBox label={texts['r.queue']} hint={texts['r.queueHint']} plain value={typedOf(row['queue'])} onType={(queue) => onChange(without(row, { queue }))} />;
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
      <TextBox label={texts['r.id']} hint={texts['r.idHint']} plain value={typedOf(row['id'])} onType={(id) => onChange({ ...row, id })} />
      <TextBox label={texts['r.description']} value={typedOf(row['description'])} onType={(description) => onChange(without(row, { description }))} />
      <h4>{texts['r.when']}</h4>
      <ConditionView condition={row['when'] ?? null} name="1" onChange={(when) => onChange({ ...row, when })} />
      <h4>{texts['r.then']}</h4>
      <Pick label={texts['r.effectOf']} value={effect} options={withOwn(effect, EFFECTS.map((one) => [one, stateOf(texts, one)]))} onPick={(next) => onChange(withEffect(row, next))} />
      <OfEffect row={row} onChange={onChange} />
      <TextBox label={texts['r.reasonCode']} hint={texts['r.reasonCodeHint']} plain value={typedOf(at(row, 'reason.code'))} onType={(code) => reason({ code })} />
      <TextBox label={texts['r.reasonMessage']} hint={texts['r.reasonMessageHint']} value={typedOf(at(row, 'reason.message'))} onType={(message) => reason({ message })} />
    </>
  );
}

function Velocity({ row, onChange }: FormProps): ReactNode {
  const { texts } = useAround();
  const per = typedOf(row['per']);
  return (
    <>
      <Pick label={texts['r.per']} value={per} options={withOwn(per, (['customer', 'session', 'tenant'] as const).map((one) => [one, texts[`r.per.${one}`]]))} onPick={(next) => onChange({ ...row, per: next })} />
      <TextBox label={texts['r.maxCount']} plain value={typedOf(row['maxCount'])} onType={(typed) => onChange({ ...row, maxCount: numberOf(typed) })} />
      <TextBox label={texts['r.window']} hint={texts['r.windowHint']} plain value={typedOf(row['windowSeconds'])} onType={(typed) => onChange({ ...row, windowSeconds: numberOf(typed) })} />
      <TextBox label={texts['r.maxTotal']} hint={texts['r.maxTotalHint']} plain value={typedOf(row['maxTotal'])} onType={(maxTotal) => onChange(without(row, { maxTotal }))} />
    </>
  );
}

export function LimitForm({ row, onChange }: FormProps): ReactNode {
  const { texts } = useAround();
  const [kind, effect] = [typedOf(row['kind']), typedOf(row['effect'] ?? 'deny')];
  return (
    <>
      <TextBox label={texts['r.id']} hint={texts['r.idHint']} plain value={typedOf(row['id'])} onType={(id) => onChange({ ...row, id })} />
      <Pick label={texts['r.limitKind']} value={kind} options={withOwn(kind, [['velocity', texts['r.velocity']], ['ceiling', texts['r.ceiling']]])} onPick={(next) => onChange(withKind(row, next))} />
      <TextBox label={texts['r.actions']} hint={texts['r.actionsHint']} long plain value={listOf(row['actions']).map(typedOf).join('\n')} onType={(typed) => onChange({ ...row, actions: typed.split('\n').map((line) => line.trim()) })} />
      {kind === 'ceiling' ? <TextBox label={texts['r.max']} hint={texts['r.maxTotalHint']} plain value={typedOf(row['max'])} onType={(max) => onChange({ ...row, max })} /> : <Velocity row={row} onChange={onChange} />}
      <TextBox label={texts['r.currency']} hint={texts['r.currencyHint']} plain value={typedOf(row['currency'])} onType={(currency) => onChange(without(row, { currency }))} />
      <Pick label={texts['r.limitEffect']} value={effect} options={withOwn(effect, (['deny', 'escalate'] as const).map((one) => [one, stateOf(texts, one)]))} onPick={(next) => onChange({ ...row, effect: next })} />
    </>
  );
}
