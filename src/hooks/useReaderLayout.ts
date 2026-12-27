import { useState, useRef, useCallback, useLayoutEffect, type RefObject } from 'react';
import type { WordData } from '../utils/text-processing';
import { computePageEndIndex } from '../utils/layout';

/** Space above the page text, in px — matches the reader's pt-8. */
const PAGE_PADDING_TOP = 32;
/** Space kept clear below the page text, in px — matches the reader's pb-16. */
const PAGE_PADDING_BOTTOM = 64;
/** Most words ever rendered to measure one page; no page holds more. */
const MAX_PAGE_WORDS = 800;

interface Section {
  startIndex: number;
  label: string;
}

/**
 * What the reading area is showing, as the half-open word range [start, end).
 *
 * - `page` with a null `end` is a page whose start is decided but whose extent
 *   still has to be measured from the DOM (forwards from `start`). `maxEnd`
 *   stops it short of text the reader is about to see on the next page.
 * - `backward` is a page whose *end* is decided — a turn back from the page
 *   that starts there — and whose start is still to be measured, by rendering
 *   the run of text leading up to `end` and seeing how much of its tail fits.
 */
type PageLayout =
  | { kind: 'page'; start: number; end: number | null; maxEnd?: number }
  | { kind: 'backward'; end: number; floor: number; renderStart: number };

interface UseReaderLayoutProps {
  /** The element the page text is rendered into (and measured in). */
  pageRef: RefObject<HTMLDivElement | null>;
  currentIndex: number;
  isPlaying: boolean;
  /** True when the paginated page stays visible while playing (Spotlight mode). */
  keepPageVisible?: boolean;
  words: WordData[];
  sections: Section[];
  areaDims: { w: number; h: number } | null;
  /** Side margin of the page, in px — the user-set reading margin. */
  horizontalPadding: number;
  fontSize: number;
  fontFamilyStr: string;
  lineHeight: number;
  setCurrentIndex: (idx: number) => void;
}

/** The [start, end) word range of the chapter holding `index`. */
function chapterBounds(sections: Section[], wordCount: number, index: number) {
  let chapter = -1;
  for (let i = 0; i < sections.length; i++) {
    if (sections[i].startIndex <= index) chapter = i;
    else break;
  }
  return {
    start: chapter >= 0 ? sections[chapter].startIndex : 0,
    end: chapter >= 0 && chapter + 1 < sections.length ? sections[chapter + 1].startIndex : wordCount,
  };
}

/**
 * The box of the word itself. A word that wrapped leaves its leading space
 * behind on the line above, so only the last fragment says where the word is.
 */
function wordRect(span: Element): DOMRect {
  const rects = span.getClientRects();
  return rects.length > 0 ? rects[rects.length - 1] : span.getBoundingClientRect();
}

function startsBlock(span: Element): boolean {
  return span.tagName === 'FIGURE' || !span.previousElementSibling?.hasAttribute('data-word-idx');
}

/**
 * Given the rendered run of words that ends where a page must end, finds the
 * earliest word that can start that page: the first word of the highest line
 * that still leaves the last word inside the page. Returns an offset into
 * `spans`.
 */
function measurePageStart(spans: Element[], available: number, lineHeight: number): number {
  const rects: (DOMRect | undefined)[] = new Array(spans.length);
  const rectAt = (i: number) => (rects[i] ??= wordRect(spans[i]));

  const last = spans.length - 1;
  const bottom = rectAt(last).bottom;
  // Even if not one whole line fits, a page turn must still move.
  let best = last;

  for (let i = last; i >= 0; i--) {
    const rect = rectAt(i);
    const blockStart = startsBlock(spans[i]);
    const lineStart = i === 0 || blockStart || rect.top - rectAt(i - 1).top > rect.height / 2;
    if (!lineStart) continue;

    let top: number;
    if (blockStart) {
      // A paragraph or figure that opens the page keeps its top margin.
      const block = spans[i].tagName === 'FIGURE' ? spans[i] : spans[i].parentElement;
      top = block
        ? block.getBoundingClientRect().top - (parseFloat(getComputedStyle(block).marginTop) || 0)
        : rect.top;
    } else {
      top = rect.top - Math.max(0, (lineHeight - rect.height) / 2);
    }
    if (bottom - top > available + 0.5) break;
    best = i;
  }
  return best;
}

export function useReaderLayout({
  pageRef,
  currentIndex,
  isPlaying,
  keepPageVisible = false,
  words,
  sections,
  areaDims,
  horizontalPadding,
  fontSize,
  fontFamilyStr,
  lineHeight,
  setCurrentIndex,
}: UseReaderLayoutProps) {
  const [layout, setLayout] = useState<PageLayout>({ kind: 'page', start: currentIndex, end: null });
  const isPageHidden = isPlaying && !keepPageVisible;

  // Pages the reader has turned past, most recent last, so that turning back
  // retraces exactly the pages they saw. An entry is only trusted if it ends
  // where the page on screen starts, so a seek needs no bookkeeping here.
  const historyRef = useRef<{ start: number; end: number }[]>([]);

  // Anything that changes how much fits on a page voids every measured extent.
  useLayoutEffect(() => {
    historyRef.current = [];
    setLayout(prev => (prev.kind === 'page' && prev.end !== null
      ? { kind: 'page', start: prev.start, end: null }
      : prev));
  }, [areaDims?.w, areaDims?.h, horizontalPadding, fontSize, fontFamilyStr, lineHeight, words]);

  // Keep the page on the reading position. The position moves without a page
  // turn when RSVP/Spotlight runs, when the menu or read-aloud seeks, and when
  // progress arrives from another device; the page only moves if that left it behind.
  const wasHiddenRef = useRef(isPageHidden);
  const wantsContextRef = useRef(false);
  useLayoutEffect(() => {
    if (wasHiddenRef.current && !isPageHidden) wantsContextRef.current = true;
    wasHiddenRef.current = isPageHidden;
    if (isPageHidden || layout.kind !== 'page') return;

    const onPage = currentIndex >= layout.start && (layout.end === null || currentIndex < layout.end);
    if (onPage) {
      if (layout.end !== null) wantsContextRef.current = false;
      return;
    }

    let start = currentIndex;
    if (wantsContextRef.current) {
      // Coming out of RSVP the reader stopped mid-thought, so show what led up
      // to the word: put it about half a page down rather than at the top.
      wantsContextRef.current = false;
      const chapter = chapterBounds(sections, words.length, currentIndex);
      if (currentIndex > chapter.start) {
        if (!areaDims || areaDims.w <= 0 || areaDims.h <= 0) {
          start = Math.max(chapter.start, currentIndex - 40);
        } else {
          const halfPage = Math.max(lineHeight, areaDims.h - PAGE_PADDING_TOP * 2 - lineHeight) / 2;
          // Step from a paragraph start so each step lands on a real line start.
          start = Math.max(chapter.start, currentIndex - 400);
          while (start > chapter.start && !words[start].isParagraphStart) start--;
          while (start < currentIndex) {
            const next = computePageEndIndex(words, start, areaDims.w - horizontalPadding * 2, halfPage, fontSize, fontFamilyStr, chapter.end);
            if (next >= currentIndex || next === start) break;
            start = next;
          }
        }
      }
    } else if (layout.end === currentIndex) {
      // Read-aloud or Spotlight walked off the bottom of the page: that is a page turn.
      historyRef.current.push({ start: layout.start, end: layout.end });
    }
    setLayout({ kind: 'page', start, end: null });
  }, [isPageHidden, layout, currentIndex, sections, areaDims, horizontalPadding, lineHeight, fontSize, fontFamilyStr, words]);

  // Measure whichever edge of the page is still undecided, from the real DOM.
  useLayoutEffect(() => {
    if (isPageHidden) return;
    const inner = pageRef.current;
    if (!inner || !areaDims || areaDims.w === 0 || areaDims.h === 0) return;
    if (layout.kind === 'page' && layout.end !== null) return;

    const spans = Array.from(inner.querySelectorAll('[data-word-idx]'));
    if (spans.length === 0) return;
    const pageRect = inner.getBoundingClientRect();

    if (layout.kind === 'page') {
      const limit = pageRect.bottom - PAGE_PADDING_BOTTOM;
      let fits = spans.length;
      for (let i = 0; i < spans.length; i++) {
        const rect = spans[i].getBoundingClientRect();
        if (rect.height > 0 && rect.bottom > limit) {
          fits = i;
          break;
        }
      }
      const end = Math.min(
        layout.start + Math.max(1, fits),
        // A page never runs on into the next chapter.
        chapterBounds(sections, words.length, layout.start).end,
        layout.maxEnd ?? words.length,
      );
      setLayout({ ...layout, end });
      return;
    }

    const available = (pageRect.height || areaDims.h) - PAGE_PADDING_TOP - PAGE_PADDING_BOTTOM;
    let start = layout.renderStart + measurePageStart(spans, available, lineHeight);
    // Don't strand a few lines on a page of their own at the top of a chapter:
    // open on the chapter start instead and let the page run as far as it goes.
    if (start - layout.floor <= (layout.end - start) / 2) start = layout.floor;

    setCurrentIndex(start);
    setLayout({ kind: 'page', start, end: null, maxEnd: layout.end });
  }, [isPageHidden, layout, areaDims, lineHeight, sections, words, pageRef, setCurrentIndex]);

  const navigateNextPage = useCallback(() => {
    if (layout.kind !== 'page' || layout.end === null || layout.end >= words.length) return;
    historyRef.current.push({ start: layout.start, end: layout.end });
    setCurrentIndex(layout.end);
    setLayout({ kind: 'page', start: layout.end, end: null });
  }, [layout, words.length, setCurrentIndex]);

  const navigatePrevPage = useCallback(() => {
    // Always relative to the page on screen, not the reading position — which
    // sits mid-page after RSVP, where "a page back from here" is half a page.
    if (layout.kind !== 'page' || layout.start <= 0) return;
    const target = layout.start;

    const seen = historyRef.current.pop();
    if (seen && seen.end === target) {
      setCurrentIndex(seen.start);
      setLayout({ kind: 'page', start: seen.start, end: seen.end });
      return;
    }
    historyRef.current = [];

    // From the top of a chapter this is the chapter before.
    const floor = chapterBounds(sections, words.length, target - 1).start;
    let renderStart = Math.max(floor, target - MAX_PAGE_WORDS);
    // Lines only break where the page will break them if the paragraph is whole.
    while (renderStart > floor && !words[renderStart].isParagraphStart) renderStart--;
    setLayout({ kind: 'backward', end: target, floor, renderStart });
  }, [layout, sections, words, setCurrentIndex]);

  const invalidateLayout = useCallback(() => {
    setLayout(prev => (prev.kind === 'page' && prev.end !== null
      ? { kind: 'page', start: prev.start, end: null }
      : prev));
  }, []);

  const isMeasuring = layout.kind !== 'page' || layout.end === null;
  return {
    /** The words to draw: the page, or the run being measured to find it. */
    renderStart: layout.kind === 'page' ? layout.start : layout.renderStart,
    renderEnd: layout.kind === 'page' && layout.end === null
      ? Math.min(words.length, layout.start + MAX_PAGE_WORDS)
      : layout.end!,
    /** Where the page on screen ends, once known. */
    pageEnd: isMeasuring ? null : layout.end,
    isMeasuring,
    canGoPrev: layout.kind !== 'page' || layout.start > 0,
    navigateNextPage,
    navigatePrevPage,
    invalidateLayout,
  };
}
