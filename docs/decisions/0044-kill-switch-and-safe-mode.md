# 0044 — Kill switch and safe mode

Date: 2026-12-25. Work package: WP08.

- Three modes: `normal`, `safe`, `stopped`. **Safe**: ceiling L0, no model call, no write; reads at L0 and approved answers go on. **Stopped**: every turn is refused with a governed message and audited.
- **Per tenant**, the mode is kept in the tenant's store and set through `runtime.switches.set`, which writes an audit record (`runtime.mode.changed`) with who changed it and why, before the new mode holds.
- **For the whole deployment**, the engine is given `platformMode`, a function the server keeps current (a setting, a file, a signal). The engine has no storage outside a tenant, so it cannot keep that switch itself. The stricter of the two holds.
- The mode is read at the start of a turn and **before every step**: a turn that is running when the switch is set stops before its next request or model call.
- A mode that cannot be read counts as `stopped`.
- Permissions for who may set the switch are the control plane's (WP10).
