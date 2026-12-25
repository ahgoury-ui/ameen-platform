# 0036 — Pack hooks are registered by the deployment's code, never by a pack's data

Date: 2026-12-25. Work package: WP07.

- Hooks are TypeScript in `packs/<id>/hooks/`, for what data cannot say. `packs/hooks.ts` imports each pack's `hooks/index.ts` by name and exports the map `PACK_HOOKS`. The loader is given that map.
- **Nothing in a pack causes code to be loaded.** The loader reads `.ts` files as text, for the digest. A pack's binding names a hook; if the pack's own module did not register it, the pack does not load. There is no dynamic import.
- **A hook is found only for a tenant that has its pack installed.** A tenant can bind an action to a hook itself, with approval, and the name could be one of another pack. The registry gives the action gateway a lookup that is asked with the tenant; what it does not give is refused with `binding_missing`. For this the gateway's option `hooks` takes a lookup as well as a map.
- A module says which pack and which version it was written for. Another version is refused, which catches a stale build when the version was raised.
- Hooks get their tables from the pack's `data/`, verified with it, when the pack loads. A table a hook says it cannot use stops the load.
- `packs/` is not an npm workspace: it is content with a little code, compiled to `dist/packs`.

## Checks on hook code

Hooks are meant to work something out from their arguments and tables, and nothing else. The boundary check holds hooks and `packs/hooks.ts` to that:

- They import types and a few named functions of `@ameen/kernel` and `@ameen/packs`, and files of their own directory. No namespace import, no import at run time.
- Of the globals they may use those on a list (`Object`, `Math`, `JSON`, `Map` and the like). Whatever is not on it is refused, so `process`, `globalThis`, `fetch`, `Date`, `eval`, `Function`, timers and `WebAssembly` need no list of their own.
- Refused anywhere: `constructor`, `prototype`, `Math.random` and other names that lead from a value to code or chance; members by a computed name; changing or handing on a built-in object.
- They are compiled without ambient types, and the size check covers them. A `packs/<id>/tests/` is not held to these rules.

**This is a lint and not a sandbox.** It stops accidents and plain attempts, and somebody determined may find a way past it. Hook code runs in the process with all its rights. What protects a deployment is that an operator ships it, that people review it like engine code, and that it is signed.

**The signature covers the hook's source.** That the compiled code in a release is made from that source is a property of the release (WP14).
