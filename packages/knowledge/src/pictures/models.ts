/**
 * The files pictures are read with (decision 0085). They are not in the repository and never fetched
 * by the server: an operator fetches them with `npm run models:fetch`. Their size and digest are
 * fixed here and looked at when they are fetched and again each time they are loaded.
 */
import { readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { cryptoRegistry } from '@ameen/kernel';
import { refused } from '../reading/refused.js';

export interface ModelFile {
  readonly name: string;
  /** Names one state of the publisher's files, which cannot change afterwards. */
  readonly from: string;
  readonly size: number;
  /** SHA-256. */
  readonly digest: string;
}

const at = (model: string, state: string, file: string): string => `https://huggingface.co/PaddlePaddle/${model}_onnx/resolve/${state}/${file}`;
const [LINES, LATIN, ARABIC] = [['PP-OCRv6_small_det', '28fe5895c24fd108c19eb3e8479f4ab385fbfc62'], ['PP-OCRv6_small_rec', 'b8f84f0b80c529de40b4fbb3544b84fa7233a513'], ['arabic_PP-OCRv5_mobile_rec', '14aaedcd75825982689ecf5cd64ab33ee083215a']] as const;

export const PICTURE_MODELS = Object.freeze({
  lines: { name: 'lines.onnx', from: at(...LINES, 'inference.onnx'), size: 9_880_512, digest: 'd73e0058b7a8086bbd57f3d10b8bcd4ff95363f67e06e2762b5e814fe9c9410e' },
  latin: { name: 'latin.onnx', from: at(...LATIN, 'inference.onnx'), size: 21_159_378, digest: '5435fd747c9e0efe15a96d0b378d5bd157e9492ed8fd80edf08f30d02fa24634' },
  latinSigns: { name: 'latin.yml', from: at(...LATIN, 'inference.yml'), size: 150_579, digest: 'ab078671bb49f06228eadccd34f1bb501e157f7a047095ffb943ba81512c77d1' },
  arabic: { name: 'arabic.onnx', from: at(...ARABIC, 'inference.onnx'), size: 7_998_947, digest: '799113ebf267fbe742deb99eb36e8d42c9ddc5291ceacf92add41b4d52a59110' },
  arabicSigns: { name: 'arabic.yml', from: at(...ARABIC, 'inference.yml'), size: 6165, digest: '21368419e6c016c31db55d316d59e11c128e1913e6e6fe10287084710043d3a6' },
} satisfies Readonly<Record<string, ModelFile>>);
export type ModelName = keyof typeof PICTURE_MODELS;

/** Whether these bytes are the file they should be, to the last bit. */
export function isModelFile({ size, digest }: ModelFile, bytes: Uint8Array): boolean {
  return bytes.length === size && Buffer.from(cryptoRegistry.hash('sha-256', bytes).value, 'base64url').toString('hex') === digest;
}

/** Reads one file and gives it only where it is the right one. What is used is what was looked at: it is read once. */
export function loadModel(directory: string, name: ModelName): Uint8Array {
  const model = PICTURE_MODELS[name];
  let bytes: Uint8Array;
  try {
    const file = join(directory, model.name);
    if (statSync(file).size !== model.size) throw refused('models_changed');
    bytes = readFileSync(file);
  } catch (error) {
    throw (error as { readonly name?: unknown }).name === 'Refused' ? error : refused('models_missing');
  }
  if (!isModelFile(model, bytes)) throw refused('models_changed');
  return bytes;
}

/** The signs a reader knows, from the publisher's description of it: one sign to a line, in quotes where it needs them. */
export function signsOf(description: string): readonly string[] {
  const lines = (description.split('character_dict:')[1] ?? '').split(/\r?\n/);
  const signs = lines.flatMap((line) => {
    const sign = /^\s*- (.+)$/su.exec(line)?.[1];
    if (sign === undefined) return [];
    if (/^'.*'$/su.test(sign)) return [sign.slice(1, -1).replaceAll("''", "'")];
    return [/^".*"$/su.test(sign) ? (JSON.parse(sign) as string) : sign];
  });
  // The first answer of a reader stands for "nothing here", its last one for a space.
  return ['', ...signs, ' '];
}
