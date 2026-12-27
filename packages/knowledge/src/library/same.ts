import { canonicalJson } from '@ameen/kernel';

/** Whether two values say the same, whatever the order of their members. */
export const sameValue = (a: unknown, b: unknown): boolean => canonicalJson(a) === canonicalJson(b);
