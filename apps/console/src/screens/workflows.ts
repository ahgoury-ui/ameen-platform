/** Runs of workflows: what waits for a decision first, then what waits for something to happen, then all of them. */
import { BY_CURSOR, REASON, col, get, type Action, type ListBlock, type Row, type Screen } from '../definition.js';

const ONE = '/workflow-runs/:id';
const look: Action = { id: 'look', method: 'GET', path: ONE, title: 'a.look', answer: 'show' };
const end: Action = { id: 'end', method: 'POST', path: `${ONE}/end`, title: 'a.endRun', hint: 'h.endRun', grave: true, fields: [REASON], when: ({ waitsFor }) => waitsFor !== 'ended' };
const report: Action = { id: 'report', method: 'POST', path: `${ONE}/event`, title: 'a.reportEvent', hint: 'h.reportEvent', fields: [{ name: 'event', label: 'l.event', kind: 'text', from: 'events.0' }], when: ({ events }) => Array.isArray(events) && events.length > 0 };
const decide: Action = {
  id: 'decide', method: 'POST', path: `${ONE}/decision`, title: 'a.decide', hint: 'h.decideRun', first: get(ONE),
  // What is sent back is the digest of what is shown here, and not of what the list showed before.
  shows: [col('l.action', 'first.run.approval.action.id', 'code'), col('l.risk', 'first.run.approval.action.riskTier', 'state'), col('l.values', 'first.run.approval.args', 'code'), col('l.decisions', 'first.run.decisions', 'list')],
  fixed: { digest: '$first.run.approval.digest' }, fields: [{ name: 'accepted', label: 'l.approve', kind: 'choice', choices: ['yes', 'no'] }], body: ({ accepted, ...rest }) => ({ ...rest, accepted: accepted === 'yes' }),
  // Of an action that is another one now, nothing that is shown is what the customer agreed to.
  when: ({ approval }) => typeof approval === 'object' && approval !== null && (approval as Row)['changed'] !== true,
};

const WORKFLOW = [col('l.workflow', 'workflow.title', 'title'), col('l.customer', 'customerId')] as const;
export const decisionsBlock: ListBlock = {
  kind: 'list', id: 'runs-waiting', title: 's.runsWaiting', hint: 'h.runsWaiting', read: get('/workflow-runs'), fixed: { waitsFor: 'approval' }, next: BY_CURSOR,
  columns: [...WORKFLOW, col('l.action', 'approval.action.title', 'title'), col('l.askedAt', 'approval.askedAt', 'time'), col('l.until', 'approval.until', 'time')],
  rowActions: [decide, look, end],
};

export const workflowScreens: readonly Screen[] = [{
  id: 'workflows', level: 'tenant', group: 'serve', title: 's.workflows', intro: 'i.workflows',
  blocks: [
    decisionsBlock,
    { kind: 'list', id: 'runs-events', title: 's.runsEvents', hint: 'h.runsEvents', read: get('/workflow-runs'), fixed: { waitsFor: 'event' }, next: BY_CURSOR, columns: [...WORKFLOW, col('l.eventsOpen', 'events', 'list'), col('l.until', 'waitsUntil', 'time')], rowActions: [report, look, end] },
    { kind: 'list', id: 'runs', title: 's.runs', hint: 'h.runs', read: get('/workflow-runs'), next: BY_CURSOR, columns: [...WORKFLOW, col('l.startedAt', 'startedAt', 'time'), col('l.step', 'at', 'code'), col('l.waitsFor', 'waitsFor', 'waits'), col('l.until', 'waitsUntil', 'time'), col('l.outcome', 'outcome.end', 'state'), col('l.why', 'outcome.reason', 'code'), col('l.endedAt', 'endedAt', 'time')], rowActions: [look, end] },
  ],
}];
