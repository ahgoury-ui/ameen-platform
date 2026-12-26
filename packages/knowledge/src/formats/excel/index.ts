import { refused } from '../../reading/refused.js';

export const readExcel = async (): Promise<never> => {
  throw refused('format_unsupported');
};
