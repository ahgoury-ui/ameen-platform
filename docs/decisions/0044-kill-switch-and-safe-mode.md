# 0044 — Kill switch and safe mode

Date: 2026-12-25. Work package: WP08. Changed after the review of WP08: the deployment's switch is required, and a turn that is stopped still tells what it did.

> Since WP10: `switches.set` is the permission for the switch. See decision 0057.

- Three modes: `normal`, `safe`, `stopped`. **Safe**: ceiling L0, no model call, no write, no accepted confirmation; reads at L0, approved answers and a no to a confirmation go on. **Stopped**: every turn is refused with a governed message and audited.
- **Per tenant**, the mode is kept in the tenant's store and set through `runtime.switches.set`, which writes an audit record (`runtime.mode.changed`) with who changed it and why, before the new mode holds.
- **For the whole deployment**, the engine is given `platformMode`, a function the server keeps current (a setting, a file, a signal). The engine has no storage outside a tenant, so it cannot keep that switch itself. The stricter of the two holds.
- **`platformMode` is required.** `createAgentRuntime` throws without it, so a deployment cannot run without its kill switch by leaving a line out.
- **Anything unclear counts as `stopped`**: a `platformMode` that throws or gives an unknown value, a tenant's switch that cannot be read, and a stored value that is no mode.
- **When the mode is asked.** At the start of a turn, at the gate immediately before every step (every request, every answer to a confirmation, every lookup, every model call and every knowledge call; 0040), and once more before the answer is composed. A turn that is running when the switch is set stops before its next step.
- **A confirmation that waits in safe mode stays open.** A yes is held back and audited (`runtime.action.refused`, reason `mode`); it can be given again when the mode is lifted. A turn that began in safe mode stays at L0 to its end.
- **A turn that is stopped after it carried something out still says so.** The answer first tells what was done, with its receipt; then, when a write or a yes was started and has no answer on record, that it is not known whether it was carried out; then that the assistant is not available. No model words this answer: it is built from what the gateway answered. The turn is audited as `runtime.turn.failed` with the reason `stopped`.
- **A turn that is taken up again under `stopped`** still tells what its record holds and stops at its first new step.
- **Without the customer's verified name, no model.** When the source of the name (`customerName`) fails, no model is called in that turn: the name could not be kept out of what a model sees (0045). The turn goes on by rules and templates.
- Permissions for who may set the switch are the control plane's (WP10).
