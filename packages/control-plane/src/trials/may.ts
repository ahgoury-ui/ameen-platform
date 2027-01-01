/**
 * What a trial may do, in one place. A route that changes something or gives out a file is closed
 * to a trial unless it says itself that it is not: one that somebody adds later is closed until
 * they thought of trials. It is asked before the roles of the caller and does not rely on them.
 */
import type { Route } from '../route.js';

export const mayInTrial = ({ method, writes, file, trial }: Pick<Route, 'method' | 'writes' | 'file' | 'trial'>): boolean => trial === true || (method === 'GET' && !writes && file === undefined);
