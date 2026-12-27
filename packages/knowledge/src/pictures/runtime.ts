/** Runs a model file with ONNX Runtime in WebAssembly: one thread, no network, nothing fetched. */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export interface Tensor {
  readonly data: Float32Array;
  readonly dims: readonly number[];
}
export type Model = (input: Tensor) => Promise<Tensor>;

interface Session {
  readonly inputNames: readonly string[];
  run(given: Readonly<Record<string, unknown>>): Promise<Readonly<Record<string, Tensor & { dispose?(): void }>>>;
}
interface Runtime {
  readonly env: { logLevel: string; readonly wasm: { numThreads: number; proxy: boolean; wasmBinary: Uint8Array } };
  readonly InferenceSession: { create(model: Uint8Array, options: object): Promise<Session> };
  readonly Tensor: new (kind: 'float32', data: Float32Array, dims: readonly number[]) => unknown;
}

let runtime: Promise<Runtime> | undefined;

async function start(): Promise<Runtime> {
  const library = await import('onnxruntime-web/wasm' as string) as Runtime;
  library.env.logLevel = 'fatal';
  library.env.wasm.numThreads = 1;
  library.env.wasm.proxy = false;
  // Given to it, or it would ask for it by an address.
  library.env.wasm.wasmBinary = readFileSync(fileURLToPath(import.meta.resolve('onnxruntime-web/ort-wasm-simd-threaded.wasm')));
  return library;
}

export async function loadRuntime(bytes: Uint8Array): Promise<Model> {
  const library = await (runtime ??= start());
  const session = await library.InferenceSession.create(bytes, { executionProviders: ['wasm'], graphOptimizationLevel: 'all', logSeverityLevel: 4 });
  const [name = 'x'] = session.inputNames;
  return async ({ data, dims }) => {
    const [result] = Object.values(await session.run({ [name]: new library.Tensor('float32', data, dims) }));
    if (!result) throw new Error('the model gave nothing');
    return { data: result.data, dims: result.dims };
  };
}
