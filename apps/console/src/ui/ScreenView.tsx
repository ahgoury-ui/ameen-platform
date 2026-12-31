/** @jsxRuntime automatic */
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { hasNew, idsOf } from '../cases.js';
import type { Action, Block, Column, ListBlock, Row, Screen } from '../definition.js';
import { afterDialog, type Shown } from '../form.js';
import { ActionDialog } from './ActionDialog.js';
import { BlockView } from './BlockView.js';
import { CaseView } from './cases/CaseView.js';
import { isEnded, useAround } from './context.js';

interface Chosen {
  readonly action: Action;
  readonly row: Row | undefined;
  readonly block: Block;
}

const NEWS_MS = 30_000;

/** Looks now and then whether something came into the list, and says so. Only then is the list read again: nothing moves under whoever reads it for no reason. */
function useNews(blocks: readonly Block[], onNews: () => void): void {
  const { api, texts, say, ended } = useAround();
  const watched = blocks.find((block): block is ListBlock => block.kind === 'list' && block.news === true);
  useEffect(() => {
    if (!watched) return undefined;
    let known: readonly string[] | undefined;
    const look = (): void => void api.call(watched.read.method, watched.read.path, watched.fixed).then((answer) => {
      const ids = idsOf(answer);
      if (known !== undefined && hasNew(known, ids)) {
        say(texts['y.came']);
        onNews();
      }
      known = ids;
    }, (problem: unknown) => (isEnded(problem) ? ended() : undefined));
    look();
    const timer = setInterval(look, NEWS_MS);
    return () => clearInterval(timer);
  }, [watched?.id]);
}

/** The blocks of a screen, as long as nothing is open in their place. */
function Blocks({ blocks, round, onChoose, onNews }: { readonly blocks: readonly Block[]; readonly round: number; onChoose(chosen: Chosen): void; onNews(): void }): ReactNode {
  useNews(blocks, onNews);
  return blocks.map((block) => <BlockView key={block.id} block={block} round={round} onChoose={(action, row) => onChoose({ action, row, block })} />);
}

const columnsOf = ({ block, row }: Chosen): readonly Column[] => (block.kind === 'list' && row !== undefined ? block.columns : []);

/** One screen: its blocks, and the dialog of what was chosen on one of them. */
export function ScreenView({ screen, focus }: { readonly screen: Screen; readonly focus: boolean }): ReactNode {
  const { texts } = useAround();
  const heading = useRef<HTMLHeadingElement>(null);
  const [chosen, setChosen] = useState<Chosen | undefined>(undefined);
  const [{ round, last }, setShown] = useState<Shown>({ round: 0, last: undefined });
  // Whoever chose another section is taken to its heading, and hears it.
  useEffect(() => {
    if (focus) heading.current?.focus();
  }, []);
  const again = (): void => setShown((now) => ({ ...now, round: now.round + 1 }));
  const inPlace = chosen?.action.answer === 'case';
  return (
    <>
      <h1 ref={heading} tabIndex={-1}>{texts[screen.title]}</h1>
      <p className="intro">{texts[screen.intro]}</p>
      {inPlace ? <CaseView acts={chosen.block.kind === 'list' ? (chosen.block.rowActions ?? []) : []} id={String(chosen.row?.['id'])} onBack={() => {
        setChosen(undefined);
        heading.current?.focus();
      }} /> : <Blocks blocks={screen.blocks} round={round} onChoose={setChosen} onNews={again} />}
      {chosen !== undefined && !inPlace && (
        <ActionDialog
          key={`${chosen.action.id}-${round}`} action={chosen.action} row={chosen.row} columns={columnsOf(chosen)} last={last}
          onClose={(answer, sent) => {
            setChosen(undefined);
            setShown((now) => afterDialog(now, chosen.action, answer, sent));
          }}
        />
      )}
    </>
  );
}
