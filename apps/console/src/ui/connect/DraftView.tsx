/** @jsxRuntime automatic */
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { ApiError } from '../../api.js';
import { STEPS, STEP_TITLES, stepFor, stepToStart, wordFor, type Looked, type PackView, type Step } from '../../connect.js';
import type { WizardBlock } from '../../definition.js';
import { useAround } from '../context.js';
import { Problem } from '../parts.js';
import { Approval } from './Approval.js';
import { AssistantStep, ConnectionStep } from './basics.js';
import { Operations } from './Operations.js';
import { Trial } from './Trial.js';
import { useWork, type Work } from './work.js';

/** What went wrong, and why, in the language of the page where the API's reason is one the console knows. */
export function WorkProblem({ work }: { readonly work: Work }): ReactNode {
  const { texts } = useAround();
  const { problem } = work;
  if (problem === undefined) return null;
  const code = problem instanceof ApiError ? /: ([a-z_]+)$/.exec(problem.detail ?? '')?.[1] : undefined;
  const why = code === undefined ? undefined : [wordFor(texts, 'r', code), wordFor(texts, 'p', code)].find((word) => word !== code);
  if (why !== undefined) return <div className="problem" role="alert"><p>{why}</p></div>;
  return (
    <>
      <Problem error={problem} />
      {problem instanceof ApiError && problem.status === 409 && <p>{texts['c.changedByOther']} <button type="button" onClick={() => void work.again()}>{texts['c.again']}</button></p>}
    </>
  );
}

function Steps({ now, work, onMove }: { readonly now: Step; readonly work: Work; onMove(step: Step): void }): ReactNode {
  const { texts } = useAround();
  const open = new Set(work.looked.problems.map(stepFor));
  return (
    <nav aria-label={texts['c.steps']} className="steps">
      <ol>{STEPS.map((step) => <li key={step}><button type="button" aria-current={step === now ? 'step' : undefined} onClick={() => onMove(step)}>{texts[STEP_TITLES[step]]}{open.has(step) && <span className="small"> ({texts['c.stillOpen']})</span>}</button></li>)}</ol>
    </nav>
  );
}

const VIEWS: Readonly<Record<Step, (props: { readonly work: Work }) => ReactNode>> = { assistant: AssistantStep, connection: ConnectionStep, operations: Operations, trial: Trial, approval: Approval };

export interface DraftProps {
  readonly block: WizardBlock;
  readonly start: Looked;
  readonly packs: readonly PackView[];
  /** The step to begin with, where it is not the first one with something open. */
  readonly step?: Step;
  onClose(): void;
}

/** One draft, step by step. The steps can be gone through in any order: what is still open is said, and nothing takes effect before a second person agrees. */
export function DraftView({ block, start, packs, step: first, onClose }: DraftProps): ReactNode {
  const { texts } = useAround();
  const work = useWork(block, start, packs);
  const [step, setStep] = useState<Step>(first ?? stepToStart(start));
  const heading = useRef<HTMLHeadingElement>(null);
  const moved = useRef(false);
  // Whoever goes to another step is taken to its heading, and hears it.
  useEffect(() => {
    if (moved.current) heading.current?.focus();
    moved.current = true;
  }, [step]);
  const go = async (next: Step): Promise<void> => {
    // What was typed is kept on the way. If that does not work, nobody goes on without knowing.
    if (work.dirty && (await work.save()) === undefined) return;
    setStep(next);
  };
  const [View, place] = [VIEWS[step], STEPS.indexOf(step)];
  const [before, after] = [STEPS[place - 1], STEPS[place + 1]];
  return (
    <div className="wizard" aria-busy={work.busy}>
      <p><strong><bdi>{work.content.title}</bdi></strong> <span className="small">{texts['c.notLive']}</span></p>
      <Steps now={step} work={work} onMove={(next) => void go(next)} />
      <h3 ref={heading} tabIndex={-1}>{texts[STEP_TITLES[step]]}</h3>
      <WorkProblem work={work} />
      <View work={work} />
      <div className="buttons">
        {before && <button type="button" onClick={() => void go(before)}>{texts['c.back']}</button>}
        {after && <button type="button" className="main" aria-disabled={work.busy} onClick={() => void go(after)}>{texts[work.dirty ? 'c.saveOn' : 'c.next']}</button>}
        {work.dirty && <button type="button" aria-disabled={work.busy} onClick={() => void work.save()}>{texts['c.save']}</button>}
        {work.dirty && <button type="button" aria-disabled={work.busy} onClick={() => void work.again()}>{texts['c.discard']}</button>}
        <button type="button" onClick={async () => (work.dirty && (await work.save()) === undefined ? undefined : onClose())}>{texts['c.close']}</button>
      </div>
    </div>
  );
}
