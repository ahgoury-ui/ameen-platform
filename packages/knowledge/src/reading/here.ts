/** Reads texts in this process: for tests, evaluations and other texts one wrote oneself. The server never uses it, and it reads no files of other programs. */
import { decodeBytes } from '../extract/decode.js';
import { extract } from '../extract/index.js';
import { passagesOf } from '../chunk.js';
import type { GiveWay } from '../pace.js';
import { isFileFormat, isPictureFormat } from './kinds.js';
import type { DocumentReader } from './port.js';
import { Refused, refused } from './refused.js';

export function createTextReader(giveWay?: GiveWay): DocumentReader {
  return {
    async read(_scope, { bytes, format, charset, limits }) {
      try {
        if (isFileFormat(format) || isPictureFormat(format)) throw refused('format_unsupported');
        const { blocks, title: _title, ...left } = await extract(decodeBytes(bytes, charset), format, limits, giveWay);
        return { passages: passagesOf(blocks, limits.maxSourcePassages), ...left };
      } catch (error) {
        if (error instanceof Refused) return { refused: error.details.reason };
        throw error;
      }
    },
  };
}
