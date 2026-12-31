/** @jsxRuntime automatic */
import { useState, type FormEvent, type ReactNode } from 'react';
import { at, type Json, type Row, type RulesBlock } from '../../definition.js';
import { issuesAt, issuesElsewhere, lineOf, listOf, typedOf, without } from '../../rules.js';
import { stateOf } from '../../values.js';
import { Pick, TextBox } from '../connect/fields.js';
import { useAround } from '../context.js';
import { Problem } from '../parts.js';
import { EffectView } from './EffectView.js';
import { Issues, RowCard } from './RowCard.js';
import { LimitForm, RuleForm } from './RuleForm.js';
import { useRules, type Part, type RuleWork } from './work.js';

/** A limit in one line. */
const limitLine = (row: Row): string => `${listOf(row['actions']).map(typedOf).join(', ')}: ${row['kind'] === 'ceiling' ? typedOf(row['max']) : `${typedOf(row['maxCount'])} / ${typedOf(row['windowSeconds'])} s`}`;

function Rows({ work, part }: { readonly work: RuleWork; readonly part: Part }): ReactNode {
  const { texts, say } = useAround();
  const rows = work.rows[part];
  return (
    <>
      <h3>{texts[part === 'rules' ? 'q.rules' : 'q.limits']}</h3>
      <p className="hint">{texts[part === 'rules' ? 'q.rulesHint' : 'q.limitsHint']}</p>
      {rows.length === 0 && <p>{texts['u.empty']}</p>}
      {rows.map(({ key, row, fresh }, index) => {
        const name = typedOf(row['id']);
        const props = { row, onChange: (next: Row): void => work.change(part, key, next) };
        const move = (by: -1 | 1): void => {
          work.move(part, key, by);
          say(`${name}: ${texts['q.nowNumber']} ${index + 1 + by}`);
        };
        return (
          <RowCard key={key} number={index + 1} of={rows.length} name={name} fresh={fresh} outcome={stateOf(texts, typedOf(row['effect'] ?? 'deny'))} line={part === 'rules' ? lineOf(row['when']) : limitLine(row)} issues={issuesAt(work.issues ?? [], `$.${part}[${index}]`)} onMove={move} onRemove={() => work.remove(part, key)}>
            {part === 'rules' ? <RuleForm {...props} /> : <LimitForm {...props} />}
          </RowCard>
        );
      })}
      <button type="button" onClick={() => work.add(part)}>{texts[part === 'rules' ? 'q.addRule' : 'q.addLimit']}</button>
    </>
  );
}

/** What has a field here. The form of a rule set is always the same. */
const SHOWN: readonly string[] = ['schema', 'version', 'description', 'defaultEffect', 'timeZone'];

function Settings({ work }: { readonly work: RuleWork }): ReactNode {
  const { texts } = useAround();
  const { settings, set } = work;
  const more = Object.keys(settings).filter((name) => !SHOWN.includes(name));
  return (
    <>
      <TextBox label={texts['q.version']} hint={texts['q.versionHint']} plain value={typedOf(settings['version'])} onType={(version) => set({ ...settings, version })} />
      <TextBox label={texts['q.description']} value={typedOf(settings['description'])} onType={(description) => set(without(settings, { description }))} />
      <Pick label={texts['q.otherwise']} hint={texts['q.otherwiseHint']} value={typedOf(settings['defaultEffect'] ?? 'deny')} options={(['deny', 'escalate'] as const).map((one) => [one, stateOf(texts, one)])} onPick={(defaultEffect) => set({ ...settings, defaultEffect })} />
      <TextBox label={texts['q.timeZone']} hint={texts['q.timeZoneHint']} plain value={typedOf(settings['timeZone'])} onType={(timeZone) => set(without(settings, { timeZone }))} />
      {more.length > 0 && <p className="hint">{texts['q.moreInJson']}: <code dir="ltr">{more.join(', ')}</code></p>}
    </>
  );
}

/** Once they are stored, whoever wrote them asks for them to be put in force. */
function Stored({ work, version, first }: { readonly work: RuleWork; readonly version: string; readonly first: boolean }): ReactNode {
  const { texts } = useAround();
  const [reason, setReason] = useState('');
  const [tried, setTried] = useState(false);
  const send = (event: FormEvent): void => {
    event.preventDefault();
    setTried(true);
    if (reason.trim() !== '') void work.askFor(reason.trim());
  };
  if (work.asked) return <p className="note" role="status">{texts['u.waits']}</p>;
  return (
    <div className="about">
      <p>{texts['q.storedAs']} <code dir="ltr">{version}</code></p>
      {first ? <p>{texts['q.firstOnes']}</p> : (
        <form onSubmit={send} noValidate>
          <TextBox label={texts['l.reason']} hint={texts['h.reason']} long value={reason} mistake={tried && reason.trim() === '' ? texts['e.required'] : undefined} onType={setReason} />
          <button type="submit" className="main" aria-disabled={work.busy}>{texts['a.activateRules']}</button>
        </form>
      )}
    </div>
  );
}

function Json({ work }: { readonly work: RuleWork }): ReactNode {
  const { texts } = useAround();
  return (
    <div className="rules-json">
      <TextBox label={texts['l.ruleSet']} long plain value={work.typed ?? ''} mistake={work.badJson ? texts['e.object'] : undefined} onType={work.type} />
      <Issues issues={work.issues ?? []} />
    </div>
  );
}

/** The rules of a tenant, one below the other, from what is in force to what somebody asks to put in force, with its effect on past requests before that. */
export function RulesView({ block, answer }: { readonly block: RulesBlock; readonly answer: Json }): ReactNode {
  const { texts } = useAround();
  const work = useRules(block, answer);
  const from = typedOf(at(answer, 'from'));
  const first = from !== 'rules_in_force';
  const press = (run: () => Promise<void>) => (): void => (work.busy ? undefined : void run());
  return (
    <div className="wizard rules">
      <p>{texts['l.startsFrom']}: {stateOf(texts, from)}. <button type="button" onClick={work.turn}>{texts[work.typed === undefined ? 'q.asJson' : 'q.asRows']}</button></p>
      {work.typed === undefined ? (
        <>
          <Issues issues={issuesElsewhere(work.issues ?? [])} />
          <Settings work={work} />
          <Rows work={work} part="rules" />
          <Rows work={work} part="limits" />
        </>
      ) : <Json work={work} />}
      <h3>{texts['q.effect']}</h3>
      <p className="hint">{texts[first ? 'q.firstNoEffect' : 'q.effectHint']}</p>
      {!first && <Pick label={texts['q.days']} value={work.days} options={['7', '30', '90'].map((days) => [days, days])} onPick={work.setDays} />}
      {work.problem !== undefined && <Problem error={work.problem} />}
      <div className="buttons">
        <button type="button" aria-disabled={work.busy} onClick={press(work.check)}>{texts['q.check']}</button>
        {!first && <button type="button" aria-disabled={work.busy} onClick={press(work.tryOut)}>{texts['q.make']}</button>}
        <button type="button" className="main" aria-disabled={work.busy} onClick={press(work.store)}>{texts['q.store']}</button>
      </div>
      {work.effect && <EffectView effect={work.effect} />}
      {work.stored !== undefined && <Stored work={work} version={work.stored} first={first} />}
    </div>
  );
}
