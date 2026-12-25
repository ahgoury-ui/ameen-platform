# 0064 — The console and its dependencies

Date: 2026-12-25. Work package: WP10.

**Dependencies**, in exact versions, and with them what they bring:

| Package | Version | Use | Licence |
|---|---|---|---|
| `react`, `react-dom` | 19.3.1 | in the page (with `scheduler` 0.28.0) | MIT |
| `vite` | 8.4.6 | builds | MIT |
| `@vitejs/plugin-react` | 6.4.0 | builds | MIT |
| `@types/react`, `@types/react-dom` | 19.3.4, 19.3.0 | types | MIT |

`vite` brings `lightningcss` (MPL-2.0) and `rolldown` (MIT) as tools of the build. Nothing of them is in the page or in the running server. No router, state library, component library or font was added: the console has one level of screens and native elements for the rest.

**Screens are data.** A screen names endpoints, fields and columns; one renderer draws all of them. What a person sees is computed from the API's description and their permissions, so a screen cannot offer what the API does not have. The tests compare both: every endpoint is on a screen and every screen's endpoints exist.

**Accessible by construction.** Native `dialog`, `table`, `label` and `details`; focus goes to what is wrong and back to where it was; nothing is told by colour alone; every size is relative. Arabic is laid out from right to left with logical properties; identifiers are isolated. This is designed to support conformance with WCAG 2.2 AA. It was checked with the rendering tests and by hand in one browser, not by an audit or with a screen reader.

**The build** goes to `apps/console/dist` and is a stage of `npm run verify`. It uses the network at no time. The server reads the files once at the start and serves them from its own origin (`CONSOLE_DIR`); without them it runs all the same and `/admin` is 404.

**The demo** signs in made-up staff on a page that asks for no password. The page belongs to the demo site under `tools/`, is not in the server, and returns only to the demo's own consoles. `--demo` and operator's settings given as a value are refused in production.
