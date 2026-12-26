import { refused } from '../../reading/refused.js';

export const readWord = async (): Promise<never> => {
  throw refused('format_unsupported');
};
