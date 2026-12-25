# 0036 — Pack hooks are registered by the deployment's code, never by a pack's data

Date: 2026-12-25. Work package: WP07.

- Hooks are TypeScript in `packs/<id>/hooks/`, for what data cannot say. `packs/hooks.ts` imports each pack's `hooks/index.ts` by name and exports the map `PACK_HOOKS`. The loader is given that map.
- **Nothing in a pack causes code to be loaded.** The loader reads `.ts` files as text, for the digest. A binding names a hook; if the pack's own module did not register it, the pack does not load. There is no dynamic import.
- A module says which pack and which version it was written for. Another version is refused, which catches a stale build.
- Hooks get their tables from the pack's `data/`, verified with it, when the pack loads. A table a hook cannot use stops the load.
- **Checks:** hooks are compiled with no ambient types, so `process`, `fetch` and timers do not exist there. The boundary check lets hook code import `@ameen/kernel`, `@ameen/packs` and its own directory only, and refuses a computed import. The size check covers them. A `packs/<id>/tests/` may import any package.
- `packs/` is not an npm workspace: it is content with a little code, compiled to `dist/packs`.

**What this does not cover.** The signature covers the hook's *source*. That the compiled code in a release is made from that source is a property of the release (WP14). Hook code runs inside the process with the rights of the process: a hook is reviewed like engine code.
