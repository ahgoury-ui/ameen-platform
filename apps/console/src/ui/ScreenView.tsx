/** @jsxRuntime automatic */
import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { Action, Column, Json, Row, Screen } from '../definition.js';
import { ActionDialog } from './ActionDialog.js';
import { BlockView } from './BlockView.js';
import { useAround } from './context.js';

/** One screen: its blocks, and the dialog of what was chosen on one of them. */
export function ScreenView({ screen, focus }: { readonly screen: Screen; readonly focus: boolean }): ReactNode {
  const { texts } = useAround();
  const heading = useRef<HTMLHeadingElement>(null);
  const [chosen, setChosen] = useState<{ readonly action: Action; readonly row: Row | undefined; readonly columns: readonly Column[] } | undefined>(undefined);
  const [last, setLast] = useState<Json | undefined>(undefined);
  const [round, setRound] = useState(0);
  // Whoever chose another section is taken to its heading, and hears it.
  useEffect(() => {
    if (focus) heading.current?.focus();
  }, []);
  return (
    <>
      <h1 ref={heading} tabIndex={-1}>{texts[screen.title]}</h1>
      <p className="intro">{texts[screen.intro]}</p>
      {screen.blocks.map((block) => <BlockView key={block.id} block={block} round={round} onChoose={(action, row) => setChosen({ action, row, columns: block.kind === 'list' && row !== undefined ? block.columns : [] })} />)}
      {chosen !== undefined && (
        <ActionDialog
          key={`${chosen.action.id}-${round}`} action={chosen.action} row={chosen.row} columns={chosen.columns} last={last}
          onClose={(answer) => {
            setChosen(undefined);
            if (answer === undefined || chosen.action.method === 'GET') return;
            // The digest of a file that was checked is asked for by what comes next. A secret is never kept.
            if (typeof answer === 'object' && answer !== null && 'digest' in answer) setLast({ digest: answer['digest'] });
            setRound((now) => now + 1);
          }}
        />
      )}
    </>
  );
}
