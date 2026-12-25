# Console

The console for a tenant's staff, for auditors and for the operator, served by the server at `/admin`. React, built by Vite. What it can do and how to sign in: [guide](../../docs/guides/control-plane.md). Why it is built like this: decisions [0063](../../docs/decisions/0063-admin-api-and-staff-sign-in.md) and [0064](../../docs/decisions/0064-console-and-its-dependencies.md).

```
npm run build:console     # into apps/console/dist
npm run start:demo        # then http://demo-shop.localhost:8080/admin
```

| In `src/` | |
|---|---|
| `definition.ts` | what a screen is: blocks, columns, fields and actions, as data |
| `screens/` | the screens |
| `allowed.ts` | what a person sees, from the API's description and their permissions |
| `api.ts` | requests; no token ever passes through here |
| `form.ts`, `values.ts` | what was typed, and what is shown |
| `texts/` | English and Arabic; the compiler asks for the same keys in both |
| `ui/` | the one renderer of all screens |

**To add an endpoint to the console**, add a block or an action to a screen and its texts. `tools/tests/console-on-api.test.ts` fails while an endpoint has no place here, or a screen names one that does not exist or sends a field it does not take.

**Every `.tsx` file begins with `/** @jsxRuntime automatic */`**, because the test runner does not read a `tsconfig` for it.

Nothing may need an inline script or style, another host, or markup from text: the page's policy refuses it. Show text as text, never through `dangerouslySetInnerHTML`.
