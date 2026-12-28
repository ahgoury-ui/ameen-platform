/** @jsxRuntime automatic */
import type { ReactNode } from 'react';
import { nameIn, wordFor } from '../../connect.js';
import type { Json } from '../../definition.js';
import { PLACE_CHANGES, WHOSE, type ActionSummary, type Move, type RuleChange, type Summary, type SystemSummary } from '../../summary.js';
import { compact } from '../../values.js';
import { useAround } from '../context.js';

const Fact = ({ name, children }: { readonly name: string; readonly children: ReactNode }): ReactNode => <div><dt>{name}</dt><dd>{children}</dd></div>;
const Way = ({ children }: { readonly children: string }): ReactNode => <code dir="ltr">{children}</code>;
/** Words of the business in each of its languages: whoever approves approves all of them. */
const InEach = ({ texts }: { readonly texts: Readonly<Record<string, string>> }): ReactNode => Object.entries(texts).map(([locale, text], index) => <span key={locale}>{index > 0 && ' / '}<bdi lang={locale}>{text}</bdi></span>);
const Several = ({ values }: { readonly values: readonly string[] }): ReactNode => {
  const { texts } = useAround();
  return values.map((value, index) => <span key={value}>{index > 0 && texts['u.comma']}<Way>{value}</Way></span>);
};

/** Requests that go elsewhere than they do now. */
export function MovesView({ moves }: { readonly moves: readonly Move[] }): ReactNode {
  const { texts } = useAround();
  const place = (name: string | null): ReactNode => (name === null ? texts['c.nowhere'] : <Way>{name}</Way>);
  if (moves.length === 0) return null;
  return (
    <div className="note">
      <p>{texts['c.moves']}</p>
      <ul>{moves.map(({ text, from, to }) => <li key={text}>«<bdi>{text}</bdi>»: {texts['u.now']} {place(from)}{texts['u.comma']}{texts['u.after']} {place(to)}</li>)}</ul>
    </div>
  );
}

/** Where everything will go, and with which credential: the first thing to look at. */
function SystemView({ system }: { readonly system: SystemSummary }): ReactNode {
  const { texts } = useAround();
  const also = Object.entries(system.alsoSet ?? {});
  return (
    <section aria-label={texts['c.sumSystem']}>
      <h4>{texts['c.sumSystem']}</h4>
      <p>{texts[system.isNew ? 'c.systemNew' : 'c.systemInUse']}</p>
      <dl className="facts">
        <Fact name={texts['c.location']}><Way>{system.address}</Way></Fact>
        <Fact name={texts['c.credential']}>{system.credential === null ? texts['c.noCredential'] : <><Way>{system.credential}</Way>{system.sentAs !== null && <> ({system.sentAs === 'bearer' ? texts['c.bearer'] : <Way>{system.sentAs}</Way>})</>}</>}</Fact>
        <Fact name={texts['c.systemName']}><bdi>{system.name}</bdi> <Way>{system.id}</Way></Fact>
        <Fact name={texts['c.kind']}>{texts[system.kind === 'mcp' ? 'c.mcp' : 'c.rest']}</Fact>
        <Fact name={texts['c.region']}><Way>{system.region}</Way></Fact>
        {system.readOnly && <Fact name={texts['c.does']}>{texts['c.onlyReads']}</Fact>}
      </dl>
      {system.changes.length > 0 && <><p>{texts['c.systemChanges']}</p><ul>{system.changes.map(({ what, name, from, to }, index) => <li key={index}>{texts[PLACE_CHANGES[what]]}{name !== undefined && <>: <Way>{name}</Way></>}{from !== undefined && to !== undefined && <> <Way>{compact(from as Json)}</Way> <span className="arrow">→</span> <Way>{compact(to as Json)}</Way></>}</li>)}</ul></>}
      {also.length > 0 && <p className="small">{texts['c.alsoSet']}: {also.map(([name, value], index) => <span key={name}>{index > 0 && texts['u.comma']}<Way>{`${name}: ${compact(value)}`}</Way></span>)}</p>}
    </section>
  );
}

function Asked({ action }: { readonly action: ActionSummary }): ReactNode {
  const { texts } = useAround();
  if (action.asksFor.length === 0) return texts['c.nothingAsked'];
  return (
    <ul>
      {action.asksFor.map(({ field, question, values, couldName }) => (
        <li key={field}>
          <InEach texts={question} /> <span className="arrow">→</span> <Way>{field}</Way>
          {values && <> {texts['c.oneOf']}: {values.map((value, index) => <span key={value}>{index > 0 && texts['u.comma']}<bdi>{value}</bdi></span>)}</>}
          {couldName && <strong> {texts[couldName === 'person' ? 'c.couldNamePerson' : 'c.customerChooses']}</strong>}
        </li>
      ))}
    </ul>
  );
}

function ActionView({ action }: { readonly action: ActionSummary }): ReactNode {
  const { texts, locale } = useAround();
  const { described, departures, shows } = action;
  return (
    <section aria-label={nameIn(action.title, locale) || action.action}>
      <h4><InEach texts={action.title} /> <Way>{action.action}</Way></h4>
      {!action.isNew && <p>{texts['c.actionInUse']}</p>}
      <p><strong>{texts[action.does === 'read' ? 'c.onlyReads' : 'c.changesSomething']}</strong>{texts['u.comma']}{texts['c.risk']}: {texts[`v.${action.riskTier}` as 'v.low'] ?? action.riskTier}. {action.confirmation === 'always' ? texts['c.alwaysConfirmed'] : texts['c.neverConfirmed']}</p>
      {departures.length > 0 && (
        <div className="note">
          <p>{texts['c.departures']}</p>
          <ul>{departures.map(({ code, field }, index) => <li key={index}>{wordFor(texts, 'd', code)}{field !== undefined && <> <Way>{field}</Way></>}</li>)}</ul>
        </div>
      )}
      <dl className="facts">
        <Fact name={texts['c.calls']}><Way>{action.calls}</Way></Fact>
        <Fact name={texts['c.whose']}>{texts[WHOSE[action.customerFrom]]}{action.customerIn.length > 0 && <> (<Several values={action.customerIn} />)</>}</Fact>
        <Fact name={texts['c.customerAsked']}><Asked action={action} /></Fact>
        {action.always.length > 0 && <Fact name={texts['c.fixed']}>{action.always.map(({ field, value }, index) => <span key={field}>{index > 0 && texts['u.comma']}<Way>{`${field}: ${compact(value)}`}</Way></span>)}</Fact>}
        {action.notSent.length > 0 && <Fact name={texts['c.notSent']}><Several values={action.notSent} /></Fact>}
        <Fact name={texts['c.customerSees']}>{shows.length === 0 ? texts['c.onlyDone'] : <ul>{shows.map(({ from, as, masked, personal }) => <li key={from}><bdi>{as}</bdi> <span className="arrow">←</span> <Way>{from}</Way>{masked && <>{texts['u.comma']}{texts['c.maskedValue']}</>}{personal && <>{texts['u.comma']}{texts['c.personal']}</>}</li>)}</ul>}</Fact>
        {action.notShown.length > 0 && <Fact name={texts['c.notShown']}><Several values={action.notShown} /></Fact>}
        <Fact name={texts['c.phrases']}>{action.phrases.map((phrase) => <span key={phrase}>«<bdi>{phrase}</bdi>» </span>)}</Fact>
        <Fact name={texts['c.agent']}><Way>{action.agent}</Way></Fact>
      </dl>
      {`${described.title}${described.description}` !== '' && <details><summary>{texts['c.documentSays']}</summary><p dir="auto"><bdi>{described.title}</bdi> <bdi>{described.description}</bdi></p></details>}
    </section>
  );
}

/** The name and the notices beside what is always said: only somebody who reads both sees that one takes back the other. */
function AssistantView({ assistant }: Pick<Summary, 'assistant'>): ReactNode {
  const { texts } = useAround();
  const { brand, brandNow, notices, alwaysSaid, speaksOfPerson } = assistant;
  if (!brand && notices.length === 0) return null;
  return (
    <section aria-label={texts['c.sumAssistant']}>
      <h4>{texts['c.sumAssistant']}</h4>
      <p className="note">{texts['c.neverHuman']}</p>
      <dl className="facts">
        {brand && <Fact name={texts['c.brandName']}><bdi>{brand.name}</bdi>{brand.color !== undefined && <> <Way>{brand.color}</Way></>}{brandNow && brandNow.name !== brand.name && <> ({texts['u.now']}: <bdi>{brandNow.name}</bdi>)</>}</Fact>}
        {notices.length > 0 && <Fact name={texts['c.notice']}>{notices.map(({ locale, text }) => <p key={locale} lang={locale} dir="auto">{text}</p>)}</Fact>}
        <Fact name={texts['c.packNotice']}>{alwaysSaid.map(({ locale, text }) => <p key={`${locale} ${text}`} lang={locale} dir="auto">{text}</p>)}</Fact>
      </dl>
      {speaksOfPerson.length > 0 && <div className="note"><p><strong>{texts['c.speaksOfPerson']}</strong></p><ul>{speaksOfPerson.map((text) => <li key={text}>«<bdi>{text}</bdi>»</li>)}</ul></div>}
    </section>
  );
}

/** Every rule that is added or becomes another one, in words. */
function RulesView({ changes }: { readonly changes: readonly RuleChange[] }): ReactNode {
  const { texts } = useAround();
  const effect = (name: string): ReactNode => (name === 'allow' ? texts['c.ruleAllow'] : name === 'confirm' ? texts['c.ruleConfirm'] : <Way>{name}</Way>);
  if (changes.length === 0) return null;
  return (
    <>
      <p>{texts['c.ruleChanges']}</p>
      <ul>{changes.map(({ rule, action, from, to }) => <li key={rule}><Way>{rule}</Way> (<Way>{action}</Way>): {from !== null && <>{texts['u.now']} {effect(from)}{texts['u.comma']}{texts['u.after']} </>}{effect(to)}</li>)}</ul>
    </>
  );
}

/** A draft in plain words, before anybody has to read a difference between two configurations. */
export function SummaryView({ summary }: { readonly summary: Summary }): ReactNode {
  const { texts } = useAround();
  const { system, actions, assistant, rules, moves } = summary;
  return (
    <div className="summary">
      {system && <SystemView system={system} />}
      {actions.map((action) => <ActionView key={action.action} action={action} />)}
      <MovesView moves={moves} />
      <AssistantView assistant={assistant} />
      {actions.length > 0 && rules.firstOfTenant && <p>{texts['c.firstRules']}</p>}
      <RulesView changes={rules.changes} />
      {rules.kept.length > 0 && <p className="note">{texts['c.rulesKept']}: <Several values={rules.kept} /></p>}
      <p className="small">{texts['c.preparedBy']}: <bdi>{summary.preparedBy}</bdi></p>
    </div>
  );
}
