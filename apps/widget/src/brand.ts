/** The color a business chose, with a text on it that can be read whatever the color is. */

/** Relative luminance as WCAG 2.2 defines it. */
function lightOf(color: string): number {
  const [red = 0, green = 0, blue = 0] = [1, 3, 5].map((from) => Number.parseInt(color.slice(from, from + 2), 16) / 255).map((part) => (part <= 0.04045 ? part / 12.92 : ((part + 0.055) / 1.055) ** 2.4));
  return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
}

/** The fill and the text on it, black or white. One of the two always stands out by more than 4.5 to 1. Nothing for what is no color. */
export function paintOf(color: string | undefined): { readonly fill: string; readonly on: string } | undefined {
  if (color === undefined || !/^#[0-9a-f]{6}$/i.test(color)) return undefined;
  const light = lightOf(color);
  return { fill: color, on: 1.05 / (light + 0.05) >= (light + 0.05) / 0.05 ? '#ffffff' : '#000000' };
}
