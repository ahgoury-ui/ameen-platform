/** The look of the widget. A sheet made in code, so that the build is the compiler alone and the page needs no permission for inline styles. */
export const STYLE = `
:root { --ink: #16202b; --muted: #52606d; --paper: #fff; --ground: #f3f5f7; --line: #cbd2d9; --main: #0b5c8a; --on-main: #fff; --warn: #8a3b0b; --fill: var(--main); --on-fill: var(--on-main); color-scheme: light dark; }
@media (prefers-color-scheme: dark) { :root { --ink: #eef2f5; --muted: #a9b5c0; --paper: #1d2730; --ground: #121a21; --line: #3b4956; --main: #7cc4ee; --on-main: #0c1a24; --warn: #ffb185; } }
* { box-sizing: border-box; }
html, body { height: 100%; margin: 0; }
body { display: flex; flex-direction: column; background: var(--ground); color: var(--ink); font: 1rem/1.5 system-ui, sans-serif; }
header { display: flex; align-items: center; justify-content: space-between; padding: .25rem .25rem .25rem 1rem; padding-inline: 1rem .25rem; background: var(--paper); border-bottom: 1px solid var(--line); border-top: .25rem solid var(--fill); }
h2 { font-size: 1.0625rem; margin: 0; overflow-wrap: anywhere; }
h3 { font-size: 1rem; margin: 0 0 .5rem; }
p { margin: 0 0 .5rem; overflow-wrap: anywhere; }
p:last-child { margin-bottom: 0; }
button, input, textarea { font: inherit; color: inherit; }
button { min-height: 2.75rem; min-width: 2.75rem; padding: .375rem .875rem; border: 1px solid var(--main); border-radius: .5rem; background: transparent; color: var(--main); cursor: pointer; }
button.primary { background: var(--fill); color: var(--on-fill); }
button.close { border-color: transparent; font-size: 1.5rem; line-height: 1; }
button:disabled { opacity: .55; cursor: default; }
:focus-visible { outline: 3px solid var(--main); outline-offset: 2px; }
.notice { padding: .5rem 1rem; margin: 0; font-size: .875rem; color: var(--muted); background: var(--paper); border-bottom: 1px solid var(--line); white-space: pre-line; }
.notice:empty { display: none; }
.log { flex: 1; overflow-y: auto; padding: 1rem; display: flex; flex-direction: column; gap: .75rem; }
article { max-width: 88%; padding: .625rem .875rem; border-radius: .75rem; background: var(--paper); border: 1px solid var(--line); }
article.mine { align-self: flex-end; background: var(--fill); color: var(--on-fill); border-color: var(--line); }
article.theirs { align-self: flex-start; }
article.person { border-inline-start: .25rem solid var(--fill); }
article.platform { max-width: 100%; align-self: stretch; background: transparent; border-style: dashed; color: var(--muted); }
.from { font-size: .875rem; margin: 0 0 .25rem; overflow-wrap: anywhere; }
.people { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: .25rem .75rem; padding: .5rem 1rem; font-size: .875rem; background: var(--paper); border-top: 1px solid var(--line); }
.people[data-state=none] { display: none; }
.people p { margin: 0; }
/* Beside the field to write in, never in its place. */
.voice { display: flex; flex-wrap: wrap; align-items: center; gap: .5rem; padding: .5rem 1rem; background: var(--paper); border-top: 1px solid var(--line); }
.voice[data-state=none], .voice [data-shown=false] { display: none; }
.telephone { display: flex; flex-wrap: wrap; align-items: center; gap: .5rem; padding: .5rem 1rem; background: var(--paper); border-top: 1px solid var(--line); }
.telephone[data-shown=false], .telephone [data-shown=false], .telephone p:empty, .telephone output:empty { display: none; }
.telephone p { flex: 1 0 100%; margin: 0; font-size: .875rem; }
.telephone .digits { flex: 1 0 100%; font-size: 1.75rem; font-weight: 700; letter-spacing: .1em; text-align: center; }
.voice p { flex: 1 0 100%; margin: 0; font-size: .875rem; color: var(--muted); }
.voice p:empty { display: none; }
.voice[data-state=on] .talk { background: var(--warn); border-color: var(--warn); color: var(--paper); }
.card { margin-top: .5rem; padding: .75rem; border: 1px solid var(--line); border-radius: .5rem; }
.card.warning { border-color: var(--warn); }
.card.warning h3 { color: var(--warn); }
dl, dd, dt, ul { margin: 0; padding: 0; }
.list { list-style: none; }
.list > li { padding: .375rem 0; border-top: 1px solid var(--line); }
.list > li:first-child { border-top: 0; }
.more, dt { color: var(--muted); }
.row { display: flex; flex-wrap: wrap; justify-content: space-between; gap: 0 1rem; }
dd { overflow-wrap: anywhere; min-width: 0; font-variant-numeric: tabular-nums; }
.buttons, .answer { display: flex; flex-wrap: wrap; align-items: center; gap: .5rem; margin-top: .625rem; }
.answer input { flex: 1; min-width: 8rem; }
.sources { margin-top: .5rem; font-size: .875rem; }
.sources ul { padding-inline-start: 1.25rem; }
a { color: var(--main); }
.working { min-height: 1.5rem; margin: 0; padding: 0 1rem; font-size: .875rem; color: var(--muted); }
.write { display: flex; gap: .5rem; align-items: flex-end; padding: .5rem 1rem 1rem; }
/* The field gives way, not the word on the button beside it. */
.write button, .answer button { flex: none; }
textarea, input { width: 100%; min-height: 2.75rem; padding: .5rem .75rem; resize: none; border: 1px solid var(--muted); border-radius: .5rem; background: var(--paper); }
`;
