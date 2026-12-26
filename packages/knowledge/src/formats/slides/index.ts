import { refused } from '../../reading/refused.js';

export const readSlides = async (): Promise<never> => {
  throw refused('format_unsupported');
};
