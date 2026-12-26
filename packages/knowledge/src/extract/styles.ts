/**
 * Whether a style written into a tag hides the text of its element. A visitor's browser is not
 * at hand, so this is a judgement, and it falls to one side: what hides, what nearly hides, and
 * what cannot be read with certainty all count as hidden. Text that is left out by mistake is
 * counted and an approver is told; text that is taken in by mistake would be told to customers.
 */
const MAX_STYLE = 4000;
/** A longer value is one that cannot be told. */
const MAX_VALUE = 400;
const LEAST_PIXELS = 6;
/** Pixels in one unit, near enough to tell text that can be read from text that cannot. */
const PIXELS: Readonly<Record<string, number>> = { px: 1, pt: 4 / 3, pc: 16, em: 16, rem: 16, ex: 8, ch: 8, cm: 37.8, mm: 3.78, in: 96, q: 0.945, '%': 10, vw: 10, vh: 10, vmin: 10, vmax: 10 };
/** Values that are worked out elsewhere. */
const ELSEWHERE = /\b(?:var|calc|env|attr|min|max|clamp|url)\(/;
/** The names of colours that are all but white. */
const PALE = new Set('white snow ivory whitesmoke ghostwhite floralwhite azure mintcream seashell honeydew aliceblue lavenderblush oldlace linen cornsilk lightyellow lightcyan'.split(' '));

/** The lengths in a value, in pixels. `undefined` where one of them has a unit that is not known. */
function lengthsIn(value: string): readonly number[] | undefined {
  const found = [...value.matchAll(/([-+]?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?)([a-z%]*)/g)].map(([, figure, unit = '']) => Number(figure) * (unit === '' ? 1 : (PIXELS[unit] ?? Number.NaN)));
  return found.some(Number.isNaN) ? undefined : found;
}

/** Whether something is moved so far that it is off the screen. Half of its own size is how things are put in the middle. */
function isFar(value: string): boolean {
  const shares = [...value.matchAll(/(?<![\d.])([-+]?[\d.]+)(?:%|v(?:w|h|min|max))/g)].map(([, figure]) => Number(figure));
  const lengths = lengthsIn(value.replace(/(?<![\d.])[-+]?[\d.]+(?:%|v(?:w|h|min|max))/g, ''));
  return shares.some((share) => !(Math.abs(share) < 100)) || (lengths?.some((length) => length >= 1500 || length <= -100) ?? true);
}
const isTiny = (value: string, least: number): boolean => /\d/.test(value) && (lengthsIn(value)?.some((length) => length < least) ?? true);
const isSmall = (value: string): boolean => isTiny(value.replace(/^([\d.]+)%$/, (_whole, share: string) => `${Number(share) * 0.16}px`), LEAST_PIXELS);
/** A share between 0 and 1, or a percentage: whether it is so little that text is hardly there. */
const isFaint = (value: string): boolean => ((share) => !(share >= 0.3))(value.endsWith('%') ? Number(value.slice(0, -1)) / 100 : Number(value));

/** The three parts and the strength of a colour, where it is written in one of the common ways. */
function colourOf(value: string): readonly [number, number, number, number] | undefined {
  if (PALE.has(value)) return [255, 255, 255, 1];
  if (value === 'black') return [0, 0, 0, 1];
  const hex = /^#([0-9a-f]{3,8})$/.exec(value)?.[1];
  if (hex !== undefined && hex.length !== 5 && hex.length !== 7) {
    const parts = hex.length <= 4 ? [...hex].map((sign) => Number.parseInt(sign + sign, 16)) : (hex.match(/../g) ?? []).map((pair) => Number.parseInt(pair, 16));
    return [parts[0] as number, parts[1] as number, parts[2] as number, (parts[3] ?? 255) / 255];
  }
  const [red, green, blue, strength = '1'] = /^rgba?\(([^()]*)\)$/.exec(value)?.[1]?.split(/[\s,/]+/).filter((part) => part !== '') ?? [];
  if (red === undefined || green === undefined || blue === undefined) return undefined;
  const parts = [red, green, blue].map((part) => (part.endsWith('%') ? Number(part.slice(0, -1)) * 2.55 : Number(part)));
  return [parts[0] as number, parts[1] as number, parts[2] as number, strength.endsWith('%') ? Number(strength.slice(0, -1)) / 100 : Number(strength)];
}

const alike = (a: readonly number[], b: readonly number[]): boolean => [0, 1, 2].every((part) => Math.abs((a[part] as number) - (b[part] as number)) < 40);

/** Whether text of this colour cannot be told from what is behind it. Without a background of its own the page is taken to be white. */
export function isUnseenColour(value: string, background = ''): boolean {
  if (value === 'transparent' || (value.includes('(') && !/^rgba?\(/.test(value))) return true;
  const colour = colourOf(value);
  // Any other name of a colour is one that can be seen, but not on a ground of the same name.
  if (!colour) return background !== '' && background === value;
  if (colour.some(Number.isNaN) || colour[3] < 0.3) return true;
  const behind = colourOf(background) ?? (background === '' ? [255, 255, 255, 1] as const : undefined);
  return behind !== undefined && alike(colour, behind);
}

function isMoved(value: string): boolean {
  for (const [, name = '', given = ''] of value.matchAll(/(?<![a-z0-9])([a-z0-9]+)\(([^()]*)\)/g)) {
    if (name === 'rotate' || name === 'rotatez') continue;
    if (!/^translate(?:x|y|z|3d)?$/.test(name) || isFar(given)) return true;
  }
  return value !== 'none' && !value.includes('(');
}

const KEPT = new Set(['inherit', 'initial', 'unset', 'revert', 'normal', 'none', 'auto', '']);
const place = (value: string): boolean => isFar(value);
const room = (value: string): boolean => isTiny(value, 4);
const HIDES: Readonly<Record<string, (value: string) => boolean>> = {
  display: (value) => value === 'none',
  // Seen, and said not to hold any more.
  'text-decoration': (value) => value.includes('line-through'),
  'text-decoration-line': (value) => value.includes('line-through'),
  visibility: (value) => value !== 'visible',
  'content-visibility': (value) => value !== 'visible',
  opacity: isFaint,
  zoom: isFaint,
  'font-size': isSmall,
  // The size is the first figure with a unit: one without is how bold it is, unless it is nothing.
  font: (value) => isSmall(value.split(/[\s/]+/).find((part) => /^(?:[0.]+|[\d.]+[a-z%]+)$/.test(part)) ?? ''),
  'line-height': (value) => isTiny(value, 0.3),
  'letter-spacing': (value) => lengthsIn(value)?.some((length) => length < -3 || length > 200) ?? true,
  clip: () => true,
  'clip-path': () => true,
  mask: () => true,
  'mask-image': () => true,
  filter: () => true,
  transform: isMoved,
  translate: place,
  scale: isFaint,
  rotate: (value) => /[xy]/.test(value),
  'z-index': (value) => value.startsWith('-'),
  'text-indent': place,
  left: place, right: place, top: place, bottom: place, inset: place, 'inset-inline': place, 'inset-block': place, 'inset-inline-start': place, 'inset-inline-end': place, 'inset-block-start': place, 'inset-block-end': place,
  margin: place, 'margin-left': place, 'margin-right': place, 'margin-top': place, 'margin-bottom': place, 'margin-inline': place, 'margin-block': place, 'margin-inline-start': place, 'margin-block-start': place,
  width: room, height: room, 'max-width': room, 'max-height': room, 'inline-size': room, 'block-size': room, 'max-inline-size': room, 'max-block-size': room,
};

type Declared = readonly [name: string, value: string];

function declaredIn(style: string): readonly Declared[] {
  const bare = style.replace(/\/\*[^]*?(?:\*\/|$)/g, '').toLowerCase();
  return bare.split(';').flatMap((one): Declared[] => {
    const colon = one.indexOf(':');
    const value = one.slice(colon + 1).replace(/!\s*important/, '').trim().replace(/\s+/g, ' ');
    return colon < 0 ? [] : [[one.slice(0, colon).trim(), value.length > MAX_VALUE ? 'var()' : value]];
  });
}
const groundOf = (declared: readonly Declared[]): string => declared.findLast(([name]) => name === 'background-color' || name === 'background')?.[1] ?? '';
const isColour = (name: string): boolean => name === 'color' || name === '-webkit-text-fill-color';

function hides([name, value]: Declared, ground: string): boolean {
  if (isColour(name)) return !KEPT.has(value) && (ELSEWHERE.test(value) || isUnseenColour(value, ground));
  const judge = Object.hasOwn(HIDES, name) ? HIDES[name] : undefined;
  return judge !== undefined && !KEPT.has(value === 'none' && name === 'display' ? 'hides' : value) && (ELSEWHERE.test(value) || judge(value));
}

/** `style` as it stands in the tag, its entities read. */
export function styleHides(style: string): boolean {
  // An escape can spell any word, a sign of an entity that was not read as well, and a very long style is not written for a reader.
  if (style.length > MAX_STYLE || /[\\&]/.test(style)) return true;
  const declared = declaredIn(style);
  const ground = groundOf(declared);
  // Every declaration counts, and not only the last of a name: which of them a browser takes depends on more than is known here.
  return declared.some((one) => hides(one, ground));
}

/** What a style sheet uses for decoration as often as for hiding. */
const DECORATES = new Set(['filter', 'mask', 'mask-image', 'clip-path', 'transform', 'z-index', 'rotate', 'scale', 'zoom', 'content-visibility', 'letter-spacing', 'line-height']);

/**
 * The same for a rule of a style sheet. It holds for many elements, and what stands behind them or
 * what a variable is worth is said somewhere else: where that decides, nobody can tell from the
 * rule, and it is said that nobody can.
 */
export function ruleHides(style: string): 'hides' | 'unsure' | 'shows' {
  const declared = declaredIn(style).filter(([name]) => !name.startsWith('--'));
  const ground = groundOf(declared);
  const known = colourOf(ground) !== undefined;
  const clipped = declared.some(([name]) => name.endsWith('background-clip'));
  const found = declared.filter((one) => /\\/.test(one.join('')) || hides(one, ground));
  const sure = ([name, value]: Declared): boolean => !DECORATES.has(name) && !ELSEWHERE.test(value) && !value.includes('\\') && (!isColour(name) || (!clipped && (value === 'transparent' || (known && colourOf(value) !== undefined))));
  return found.some(sure) ? 'hides' : found.length > 0 ? 'unsure' : 'shows';
}

const NO_COLOUR = new Set([...KEPT, 'transparent', 'currentcolor', '0', '0 0']);
/** A shadow that falls inwards by more than an edge can paint all that is behind the letters. */
const fills = (value: string): boolean => value.includes('inset') && (lengthsIn(value.replace(/\([^()]*\)|#[0-9a-f]+/g, ''))?.some((length) => length >= 20) ?? true);
const isPale = (value: string): boolean => ((colour) => colour !== undefined && alike(colour, [255, 255, 255]))(colourOf(value));

/**
 * Whether a page says somewhere what colour its letters have and somewhere else what is behind
 * them. Each style is judged as if the page were white; where it has another ground, nobody can
 * tell from one style alone what can be read, and that is said.
 */
export class Colours {
  #ground = false;
  #apart = false;

  add(style: string): void {
    if (this.unknown) return;
    const set = declaredIn(style).filter(([, value]) => !NO_COLOUR.has(value));
    const grounds = set.filter(([name]) => ['background', 'background-color', 'background-image'].includes(name));
    const filled = set.some(([name, value]) => name.endsWith('box-shadow') && fills(value));
    this.#ground ||= filled || grounds.some(([, value]) => !isPale(value));
    this.#apart ||= filled || set.some(([name]) => isColour(name)) !== grounds.length > 0;
  }

  get unknown(): boolean {
    return this.#ground && this.#apart;
  }
}
