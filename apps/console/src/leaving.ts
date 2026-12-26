/** Whether somebody would lose what they typed by going elsewhere, and the one question about it. */
import { useEffect } from 'react';

let unsaved = false;

/** Keeps the page from being closed or reloaded without a question while something is not kept yet. */
export function useUnsaved(dirty: boolean): void {
  useEffect(() => {
    unsaved = dirty;
    if (!dirty) return undefined;
    const ask = (event: BeforeUnloadEvent): void => {
      if (unsaved) event.preventDefault();
    };
    window.addEventListener('beforeunload', ask);
    return () => {
      unsaved = false;
      window.removeEventListener('beforeunload', ask);
    };
  }, [dirty]);
}

/** Asks whoever has something unsaved whether to drop it. Who says yes is not asked again. */
export function mayLeave(question: string, ask: (question: string) => boolean = (text) => window.confirm(text)): boolean {
  if (unsaved && !ask(question)) return false;
  unsaved = false;
  return true;
}

/** For tests. */
export const setUnsaved = (value: boolean): void => void (unsaved = value);
