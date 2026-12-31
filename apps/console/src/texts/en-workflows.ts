/** Texts of the view of workflows that are under way. */
export const enWorkflows = {
  's.workflows': 'Workflows', 'i.workflows': 'Workflows that customers have begun: what each waits for, and what you can do about it. Nobody can skip a step or change a value.',
  's.runsWaiting': 'Workflows that wait for a decision', 'h.runsWaiting': 'The longest waiting first. The customer agreed to the action with these values. Without a decision in time it is not carried out.',
  's.runsEvents': 'Workflows that wait for something to happen', 'h.runsEvents': 'They go on once somebody reports it here.', 's.runs': 'All workflows under way or ended', 'h.runs': 'Newest first. When one has ended, its values are gone.',
  'h.decideRun': 'You decide on this action with these values, and on nothing else. If you approve, it goes on by itself; where the action needs it, the customer is asked once more. Nobody decides twice on the same workflow.',
  'a.reportEvent': 'Report it', 'h.reportEvent': 'Only report what you know has happened. The workflow goes on from it at once.', 'a.endRun': 'End', 'h.endRun': 'Nothing more is carried out for it, and the customer is told. What was carried out stays as it is.',
  'l.workflow': 'Workflow', 'l.step': 'Step', 'l.waitsFor': 'Waits for', 'l.event': 'What happened', 'l.eventsOpen': 'Can be reported', 'l.startedAt': 'Began', 'l.endedAt': 'Ended', 'l.decisions': 'Decisions before',
  'w.approval': 'a decision of staff', 'w.event': 'something to happen', 'w.time': 'its time', 'w.customer': 'the customer', 'w.second': 'a second person', 'w.outcome': 'an outcome nobody knows', 'w.nobody': 'nothing, it goes on', 'w.ended': 'nothing, it has ended',
  'v.cancelled': 'ended by somebody',
} as const;
