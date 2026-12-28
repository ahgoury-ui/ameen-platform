/** @jsxRuntime automatic */
/**
 * Pages that were read as pictures, beside what was read of them (decision 0085). The page is drawn
 * and not linked, so that the console needs no permission to show pictures from anywhere. Every
 * figure and every place that was not read is framed in it.
 */
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { at, type Json, type Row } from '../definition.js';
import { lookedOf, scannedOf, type FigureShown, type Looked, type ScannedShown, type SpotShown } from '../pictures.js';
import type { TextKey } from '../texts/en.js';
import { useAround } from './context.js';

const COLOURS = { open: '#a35200', right: '#14663b', gap: '#a81d14' } as const;

/** The pages of one version, each read once. `null`: it could not be had. */
function usePages(source: string, version: string, inUse: boolean, pages: readonly number[]): ReadonlyMap<number, ImageBitmap | null> {
  const { api } = useAround();
  const [found, setFound] = useState<ReadonlyMap<number, ImageBitmap | null>>(new Map());
  useEffect(() => {
    let gone = false;
    const read = async (page: number): Promise<ImageBitmap | null> => {
      const answer = await api.call('GET', `/knowledge/sources/${encodeURIComponent(source)}/page`, { page, version: inUse ? 'active' : 'waiting' });
      // Another version was laid down meanwhile: its picture says nothing about this text.
      if (at(answer, 'version') !== version) return null;
      const bytes = Uint8Array.from(atob(String(at(answer, 'picture'))), (sign) => sign.charCodeAt(0));
      return createImageBitmap(new Blob([bytes], { type: 'image/png' }));
    };
    const all = async (): Promise<void> => {
      for (const page of pages) {
        const picture = await read(page).catch(() => null);
        if (gone) return;
        setFound((now) => new Map(now).set(page, picture));
      }
    };
    setFound(new Map());
    void all();
    return () => {
      gone = true;
    };
  }, [source, version, inUse, pages.join()]);
  return found;
}

/** How much larger the page was than what is shown of it. */
const scaleOf = (picture: ImageBitmap, { width }: { readonly width: number }): number => picture.width / width;

/** The place of a sign is its middle: the frame stands off by about a letter, so that it cuts through none. */
const OFF = 0.45;

function frame(ink: CanvasRenderingContext2D, [left, top, right, bottom]: SpotShown['box'], scale: number, colour: string, dashed: boolean): void {
  ink.strokeStyle = colour;
  ink.lineWidth = 2;
  ink.setLineDash(dashed ? [6, 4] : []);
  const off = OFF * (bottom - top);
  ink.strokeRect((left - off) * scale, top * scale - 2, (right - left + 2 * off) * scale, (bottom - top) * scale + 4);
}

function Page({ picture, scanned, page }: { readonly picture: ImageBitmap; readonly scanned: ScannedShown; readonly page: number }): ReactNode {
  const { texts, locale } = useAround();
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const ink = canvas.current?.getContext('2d');
    const size = scanned.sizes.find((one) => one.page === page);
    if (!ink || !size) return;
    const scale = scaleOf(picture, size);
    ink.drawImage(picture, 0, 0);
    for (const gap of scanned.gaps) if (gap.page === page) frame(ink, gap.box, scale, COLOURS.gap, true);
    for (const figure of scanned.figures) if (figure.page === page) frame(ink, figure.box, scale, figure.confirmed ? COLOURS.right : COLOURS.open, false);
  }, [picture, scanned, page]);
  const name = `${texts['l.page']} ${new Intl.NumberFormat(locale).format(page)}`;
  return <canvas ref={canvas} className="scan" role="img" aria-label={name} width={picture.width} height={picture.height} />;
}

/** The place of one figure, larger, with what stands around it. */
function CloseUp({ picture, figure, width }: { readonly picture: ImageBitmap; readonly figure: FigureShown; readonly width: number }): ReactNode {
  const canvas = useRef<HTMLCanvasElement>(null);
  const scale = scaleOf(picture, { width });
  const [left, top, right, bottom] = figure.box.map((side) => side * scale) as [number, number, number, number];
  const [high, wide] = [bottom - top, right - left];
  const from = { x: Math.max(0, left - 6 * high), y: Math.max(0, top - high) };
  const size = { x: Math.min(picture.width - from.x, wide + 12 * high), y: Math.min(picture.height - from.y, 3 * high) };
  useEffect(() => {
    const ink = canvas.current?.getContext('2d');
    if (!ink) return;
    ink.drawImage(picture, from.x, from.y, size.x, size.y, 0, 0, size.x * 2, size.y * 2);
    ink.translate(-from.x * 2, -from.y * 2);
    frame(ink, figure.box, scale * 2, COLOURS.open, false);
    ink.setTransform(1, 0, 0, 1, 0, 0);
  }, [picture, figure]);
  return <canvas ref={canvas} className="close-up" aria-hidden="true" width={Math.max(1, Math.round(size.x * 2))} height={Math.max(1, Math.round(size.y * 2))} />;
}

const numbers = (locale: string, list: readonly number[]): string => new Intl.ListFormat(locale).format(list.map((one) => new Intl.NumberFormat(locale).format(one)));

/** What everybody has to know who relies on a text that was read from pictures. */
export function PictureNotes({ scanned }: { readonly scanned: ScannedShown }): ReactNode {
  const { texts, locale } = useAround();
  const { open, struck, notRead, marked } = scanned;
  const count = (value: number): string => new Intl.NumberFormat(locale).format(value);
  return (
    <div className="note">
      <p><strong>{texts['u.fromPictures']}</strong></p>
      <p>{texts['u.figuresMissing']}</p>
      {open > 0 && <p>{texts['u.figuresOpen']}: {count(open)}</p>}
      {struck > 0 && <p>{texts['u.figuresStruck']}: {count(struck)}</p>}
      {notRead.length > 0 && <p>{texts['u.pagesNotRead']}: {numbers(locale, notRead)}</p>}
      {!marked && <p>{texts['u.noPictures']}</p>}
    </div>
  );
}

/** The pages, for beside their text. */
export function PictureView({ answer }: { readonly answer: Json }): ReactNode {
  const { texts } = useAround();
  const scanned = scannedOf(answer);
  const pages = scanned?.marked ? scanned.pages : [];
  const found = usePages(String(at(answer, 'source') ?? ''), String(at(answer, 'version') ?? ''), at(answer, 'inUse') === true, pages);
  if (!scanned || pages.length === 0) return null;
  return (
    <div className="scans">
      <p className="small">{texts['u.frames']}</p>
      {pages.map((page) => {
        const picture = found.get(page);
        return picture ? <Page key={page} picture={picture} scanned={scanned} page={page} /> : <p key={page}>{texts[picture === null ? 'u.pictureGone' : 'u.loading']}</p>;
      })}
    </div>
  );
}

const CHOICES: readonly (readonly [Looked[string]['is'], TextKey])[] = [['right', 'u.figureRight'], ['wrong', 'u.figureWrong']];

/** Each figure beside its place in the picture. Nothing is chosen beforehand, and nothing chooses all of them. */
export function Figures({ name, first, typed, mistake, onType }: { readonly name: string; readonly first: Json | undefined; readonly typed: string; readonly mistake: TextKey | undefined; onType(typed: string): void }): ReactNode {
  const { texts, locale } = useAround();
  const scanned = scannedOf(first ?? null);
  const found = usePages(String(at(first, 'source') ?? ''), String(at(first, 'version') ?? ''), at(first, 'inUse') === true, scanned?.pages ?? []);
  if (!scanned) return null;
  const looked = lookedOf(typed);
  const choose = ({ id, text }: FigureShown, is: Looked[string]['is']): void => onType(JSON.stringify({ ...looked, [id]: { text, is } }));
  return (
    <fieldset className="figures" name={name} tabIndex={-1} aria-describedby={mistake === undefined ? undefined : `${name}-mistake`}>
      <legend className="unseen">{texts['l.figuresOpen']}</legend>
      {mistake !== undefined && <p className="mistake" id={`${name}-mistake`}>{texts['e.figures']}</p>}
      {scanned.figures.map((figure, index) => {
        const { id, text, certainty, confirmed, page } = figure;
        const [picture, size] = [found.get(page), scanned.sizes.find((one) => one.page === page)];
        return (
          <fieldset key={id}>
            <legend>{texts['l.figure']} {new Intl.NumberFormat(locale).format(index + 1)}: <bdi dir="ltr"><strong>{text}</strong></bdi> <span className="small">({texts['l.page']} {new Intl.NumberFormat(locale).format(page)}{texts['u.comma']}{texts['l.certainty']}: {new Intl.NumberFormat(locale, { style: 'percent' }).format(certainty / 100)})</span></legend>
            {picture && size ? <CloseUp picture={picture} figure={figure} width={size.width} /> : <p>{texts[picture === null ? 'u.pictureGone' : 'u.loading']}</p>}
            {confirmed && <p className="small">{texts['u.figureCompared']}</p>}
            {CHOICES.filter(([is]) => is === 'wrong' || !confirmed).map(([is, label]) => (
              <span key={is} className="choice">
                <input type="radio" id={`${name}-${id}-${is}`} name={`${name}-${id}`} checked={looked[id]?.is === is} onChange={() => choose(figure, is)} />
                <label htmlFor={`${name}-${id}-${is}`}>{texts[label]}</label>
              </span>
            ))}
          </fieldset>
        );
      })}
    </fieldset>
  );
}

const isMarked = (word: string, figures: ReadonlySet<string>): boolean => figures.has(word.replace(/;$/, ''));

/** A text with what was not read and every figure of the pictures marked. */
export function MarkedText({ text, scanned, page }: { readonly text: string; readonly scanned: ScannedShown; readonly page: number | undefined }): ReactNode {
  const figures = new Set(scanned.figures.filter((figure) => page === undefined || figure.page === page).map((figure) => figure.text));
  return text.split(/(\s+)/).map((word, index) => (word.startsWith('[…]') ? <mark key={index} className="gap">{word}</mark> : isMarked(word, figures) ? <mark key={index} className="figure">{word}</mark> : word));
}

export const pageIn = (item: Row): number | undefined => ((page) => (typeof page === 'number' ? page : undefined))(at(item, 'place.number'));
