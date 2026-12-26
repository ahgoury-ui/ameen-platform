import { refused } from '../../reading/refused.js';

export const readPdf = async (): Promise<never> => {
  throw refused('format_unsupported');
};
