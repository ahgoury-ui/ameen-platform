/** What goes into the container image, by name. What is not named here is not in it (decision 0098). */

/** The programs an operator starts. `lib/` stays out, and with it the demonstration. */
export const PROGRAMS = Object.freeze(['serve.mjs', 'serve-reader.mjs', 'probe.mjs', 'migrate.mjs', 'make-roles.mjs', 'place-files.mjs', 'backup.mjs', 'restore.mjs', 'make-signing-key.mjs', 'make-wrapping-key.mjs', 'verify-ledger.mjs', 'check-edge.mjs']);

/** Beside the compiled code of a package: what it reads while it runs. */
export const DATA_OF = Object.freeze(/** @type {Record<string, readonly string[]>} */ ({ store: ['migrations'], server: ['openapi.json'] }));

/** Of a library that is mostly for browsers, the files our code opens. Whatever it names as its own dependencies is built into them. Of the others, everything. */
export const ONLY_FILES_OF = Object.freeze(/** @type {Record<string, readonly string[]>} */ ({
  'pdfjs-dist': ['legacy/build/pdf.mjs', 'legacy/build/pdf.worker.mjs', 'image_decoders/pdf.image_decoders.mjs'],
  'onnxruntime-web': ['dist/ort.wasm.bundle.min.mjs', 'dist/ort-wasm-simd-threaded.wasm'],
}));

/** Never copied, whatever package it stands in. */
export const LEFT_OUT = /(?:\.map|\.d\.[cm]?ts|\.[cm]?tsx?|\.tsbuildinfo|\.md|\.test\.[cm]?js)$|(?:^|\/)(?:tests?|\.[^/]+)(?:\/|$)/;
