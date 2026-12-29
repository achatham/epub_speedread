import React from 'react';
import type { WordData } from '../../utils/text-processing';
import { getParagraphStyles, LIST_MARKER_WIDTH_EM, QUOTE_INDENT_EM, type ParagraphStyle } from '../../utils/word-style';
import type { GenericFamily } from '../../utils/epub-css';
import { FONT_FAMILY_CSS, type Theme, type FontFamily } from '../../stores/useSettingsStore';
import type { SentenceBounds } from '../../utils/reading-modes';

const CONTRAST_SERIF = '"Georgia", "Times New Roman", serif';

/**
 * A book that switches font family mid-page is marking something — in Children
 * of Strife, `span.special` sets one character's speech in sans-serif so you
 * can tell who is talking. The reader picks its own base family, so preserve
 * the contrast rather than the book's literal font.
 */
export function faceFamilies(base: FontFamily): Record<GenericFamily, string> {
  const contrast = base === 'merriweather' ? FONT_FAMILY_CSS.system : CONTRAST_SERIF;
  return { mono: FONT_FAMILY_CSS.mono, sans: contrast, serif: contrast };
}

const HIGHLIGHT_CLASS =
  'underline decoration-red-500/50 dark:decoration-red-400/50 decoration-2 underline-offset-4';
/** Added to the highlight while it marks a word the reader picked by hand. */
const PICKED_CLASS: Record<Theme, string> = {
  light: 'rounded bg-red-500/15',
  dark: 'rounded bg-red-400/20',
  bedtime: 'rounded bg-amber-700/25',
  system: 'rounded bg-red-500/15 dark:bg-red-400/20',
};

export function renderPeekWords(
  words: WordData[],
  start: number,
  end: number,
  sentenceStart: number,
  theme: Theme
) {
  const focusClass = theme === 'bedtime'
    ? 'text-amber-500 font-semibold'
    : 'text-red-600 dark:text-red-400 font-semibold';

  const paragraphs: { word: WordData; idx: number }[][] = [];
  let current: { word: WordData; idx: number }[] = [];
  for (let i = start; i <= end && i < words.length; i++) {
    const w = words[i];
    if (w.isImage) continue;
    if (w.isParagraphStart && current.length > 0) {
      paragraphs.push(current);
      current = [];
    }
    current.push({ word: w, idx: i });
  }
  if (current.length > 0) paragraphs.push(current);

  return (
    <div className="space-y-1.5">
      {paragraphs.map((para, pIdx) => (
        <p key={pIdx} className="m-0">
          {pIdx === 0 && start > 0 && !words[start]?.isSentenceStart ? (
            <span className="opacity-40">… </span>
          ) : null}
          {para.map(({ word, idx }, wIdx) => {
            const space = wIdx > 0 && !word.glueLeft ? ' ' : '';
            const toneClass = idx === end
              ? focusClass
              : idx >= sentenceStart
                ? 'opacity-95'
                : 'opacity-45';
            return (
              <span key={idx} className={toneClass}>
                {space}{word.text}
              </span>
            );
          })}
        </p>
      ))}
    </div>
  );
}

interface PositionedWord {
  word: WordData;
  globalIdx: number;
}

export interface RenderContext {
  theme: Theme;
  /** Font stacks for runs the book set in a different family */
  faces: Record<GenericFamily, string>;
  highlightIndex?: number;
  /** The highlighted word was long-pressed, so make the mark unmissable. */
  isHighlightPicked?: boolean;
  /** Active line or sentence range kept at full contrast in Spotlight / Trace modes. */
  spotlightBounds?: SentenceBounds;
  spotlightStyle?: 'spotlight' | 'trace';
  /** True when the active line band is highlighting the entire line instead of a single word pill. */
  isLineHighlight?: boolean;
  /** Max height in px so an image + caption never overflows a page. */
  maxImageHeight?: number;
  onImageLoad?: () => void;
}

function renderParagraph(
  para: PositionedWord[],
  style: ParagraphStyle,
  key: number,
  ctx: RenderContext
) {
  const { theme, faces, highlightIndex, spotlightBounds, spotlightStyle, isLineHighlight } = ctx;
  const isPacerView = spotlightStyle !== undefined;
  const highlightClass = isPacerView
    ? ''
    : ctx.isHighlightPicked
      ? `${HIGHLIGHT_CLASS} ${PICKED_CLASS[theme]}`
      : HIGHLIGHT_CLASS;
  const dimClass = spotlightStyle === 'spotlight' ? 'opacity-35' : spotlightStyle === 'trace' ? 'opacity-45' : '';
  const isDivider = para.length === 1 && para[0].word.isDivider;

  if (isDivider) {
    const { globalIdx } = para[0];
    return (
      <div key={key} className="w-full flex justify-center my-8 opacity-40">
        <span
          data-word-idx={globalIdx}
          className={`tracking-[0.5em] ${globalIdx === highlightIndex ? highlightClass : ''}`}
        >
          * * *
        </span>
      </div>
    );
  }

  const isImage = para.length === 1 && para[0].word.isImage;
  if (isImage) {
    const { word, globalIdx } = para[0];
    const isHighlighted = globalIdx === highlightIndex;
    const captionColor = theme === 'bedtime' ? 'text-stone-500' : 'text-zinc-500 dark:text-zinc-400';
    const imgStyle: React.CSSProperties = {
      maxHeight: ctx.maxImageHeight ? `${ctx.maxImageHeight}px` : '55vh',
    };
    if (word.imageWidth && word.imageHeight) {
      imgStyle.aspectRatio = `${word.imageWidth} / ${word.imageHeight}`;
    }
    return (
      <figure
        key={key}
        data-word-idx={globalIdx}
        className={`my-4 flex flex-col items-center justify-center ${
          isHighlighted && ctx.isHighlightPicked ? `p-1 ${PICKED_CLASS[theme]}` : ''
        }`}
      >
        {word.imageSrc && (
          <img
            src={word.imageSrc}
            alt={word.imageAlt || word.imageCaption || ''}
            className={`max-w-full object-contain rounded ${
              isHighlighted && !ctx.isHighlightPicked ? 'ring-2 ring-red-500/40' : ''
            }`}
            style={imgStyle}
            onLoad={word.imageWidth && word.imageHeight ? undefined : ctx.onImageLoad}
          />
        )}
        {word.imageCaption && (
          <figcaption className={`mt-2 text-center text-[0.8em] leading-snug italic ${captionColor} max-w-[90%]`}>
            {word.imageCaption}
          </figcaption>
        )}
      </figure>
    );
  }

  const paraTextColor = theme === 'bedtime' ? 'text-stone-400' : 'text-zinc-800 dark:text-zinc-200';
  const paraStyle: React.CSSProperties = {
    marginTop: style.marginTopEm > 0 ? `${style.marginTopEm}em` : 0,
    marginBottom: style.marginBottomEm > 0 ? `${style.marginBottomEm}em` : 0,
    marginLeft: 0,
    marginRight: 0,
  };
  if (style.fontScale !== 1) paraStyle.fontSize = `${style.fontScale}em`;
  if (style.textIndentEm > 0) paraStyle.textIndent = `${style.textIndentEm}em`;
  if (style.listLevel > 0) {
    // Hanging indent so wrapped lines clear the bullet/number
    paraStyle.paddingLeft = `${LIST_MARKER_WIDTH_EM}em`;
    paraStyle.textIndent = `-${LIST_MARKER_WIDTH_EM}em`;
  }

  return (
    <p
      key={key}
      className={`leading-[inherit] ${paraTextColor} ${style.isHeading ? 'font-bold' : ''}`}
      style={paraStyle}
    >
      {style.listMarker && (
        <span
          className="inline-block opacity-70"
          style={{ width: `${LIST_MARKER_WIDTH_EM}em`, textIndent: 0 }}
        >
          {style.listMarker}
        </span>
      )}
      {para.map(({ word, globalIdx }, wIdx) => {
        const inActiveRange = spotlightBounds
          ? globalIdx >= spotlightBounds.start && globalIdx <= spotlightBounds.end
          : true;
        const isHighlightedWord = globalIdx === highlightIndex;
        const wordClass = [
          isHighlightedWord ? highlightClass : '',
          !inActiveRange && dimClass ? dimClass : '',
          isPacerView ? 'transition-opacity duration-150' : '',
          word.isItalic ? 'italic' : '',
          word.isBold && !style.isHeading ? 'font-bold' : '',
        ].filter(Boolean).join(' ');
        // "well-known" and "robot—the" are several RSVP tokens but one word on
        // the page, so a glued token gets no leading space.
        const space = wIdx > 0 && !word.glueLeft ? ' ' : '';
        return (
          <span
            key={globalIdx}
            data-word-idx={globalIdx}
            data-active-word={globalIdx === highlightIndex ? 'true' : undefined}
            data-active-line={isLineHighlight && inActiveRange ? 'true' : undefined}
            className={wordClass}
            style={word.face ? { fontFamily: faces[word.face] } : undefined}
          >
            {space}{word.text}
          </span>
        );
      })}
    </p>
  );
}

export function renderPageWords(
  pageWords: WordData[],
  ctx: RenderContext,
  pageStartIndex: number
) {
  const { theme } = ctx;
  if (pageWords.length === 0) return null;

  // Group words into paragraphs
  const paragraphs: PositionedWord[][] = [];
  let current: PositionedWord[] = [];
  let currentGlobalIdx = pageStartIndex;

  for (const word of pageWords) {
    if (word.isParagraphStart && current.length > 0) {
      paragraphs.push(current);
      current = [];
    }
    current.push({ word, globalIdx: currentGlobalIdx++ });
  }
  if (current.length > 0) paragraphs.push(current);

  const styles = getParagraphStyles(paragraphs.map(para => para.map(p => p.word)));

  const quoteBorder = theme === 'bedtime'
    ? 'border-zinc-800'
    : 'border-zinc-300 dark:border-zinc-700';

  // Consecutive quoted paragraphs share one indent rule so a multi-paragraph
  // blockquote reads as a single block.
  const blocks: React.ReactNode[] = [];
  for (let i = 0; i < paragraphs.length; i++) {
    const quoteLevel = styles[i].quoteLevel;
    if (quoteLevel === 0) {
      blocks.push(renderParagraph(paragraphs[i], styles[i], i, ctx));
      continue;
    }

    const group: number[] = [];
    const startIdx = i;
    while (i < paragraphs.length && styles[i].quoteLevel === quoteLevel) {
      group.push(i);
      i++;
    }
    i--;

    blocks.push(
      <div
        key={`q${startIdx}`}
        className={`border-l-2 ${quoteBorder} opacity-90`}
        style={{ paddingLeft: `${QUOTE_INDENT_EM * quoteLevel - 0.25}em`, marginLeft: '0.25em' }}
      >
        {group.map(pIdx => renderParagraph(paragraphs[pIdx], styles[pIdx], pIdx, ctx))}
      </div>
    );
  }

  return <>{blocks}</>;
}
