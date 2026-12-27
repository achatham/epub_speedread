import type { WordData } from './text-processing';

export interface SentenceBounds {
  start: number;
  end: number;
}

/**
 * Inclusive [start, end] word indices of the sentence containing `index`.
 * Treats paragraph starts as implicit sentence starts.
 */
export function getSentenceBounds(words: WordData[], index: number): SentenceBounds {
  if (words.length === 0) return { start: 0, end: 0 };
  const clamped = Math.max(0, Math.min(words.length - 1, index));

  let start = clamped;
  while (start > 0 && !words[start].isSentenceStart && !words[start].isParagraphStart) {
    start--;
  }

  let end = clamped;
  while (
    end < words.length - 1 &&
    !words[end + 1].isSentenceStart &&
    !words[end + 1].isParagraphStart
  ) {
    end++;
  }

  return { start, end };
}

export interface RsvpContextWindow {
  start: number;
  end: number;
  sentenceStart: number;
}

/**
 * Returns a readable slice of preceding text ending at `currentIndex` for
 * RSVP hold-to-peek context. Bounded by the current chapter start and
 * `maxWords`, while always retaining at least the start of the active sentence.
 */
export function getRsvpContextWindow(
  words: WordData[],
  currentIndex: number,
  sections: { startIndex: number }[],
  maxWords: number = 60
): RsvpContextWindow {
  if (words.length === 0) return { start: 0, end: 0, sentenceStart: 0 };
  const clamped = Math.max(0, Math.min(words.length - 1, currentIndex));

  let chapterStart = 0;
  for (const section of sections) {
    if (section.startIndex <= clamped) chapterStart = section.startIndex;
    else break;
  }

  const { start: sentenceStart } = getSentenceBounds(words, clamped);
  const boundedSentenceStart = Math.max(chapterStart, sentenceStart);

  const safeMax = Math.max(10, maxWords);
  let start = Math.max(chapterStart, clamped - safeMax + 1);

  // Never clip the beginning of the current sentence unless it exceeds 2x maxWords.
  if (boundedSentenceStart < start && clamped - boundedSentenceStart < safeMax * 2) {
    start = boundedSentenceStart;
  }

  // If the window begins mid-sentence well before the active sentence, snap
  // forward to a clean sentence/paragraph boundary within the first ~35% so
  // the peek starts cleanly without throwing away too much context.
  if (start > chapterStart && start < boundedSentenceStart && !words[start].isSentenceStart) {
    const snapLimit = Math.min(
      boundedSentenceStart,
      start + Math.floor((clamped - start) * 0.35)
    );
    for (let i = start + 1; i <= snapLimit; i++) {
      if (words[i].isSentenceStart || words[i].isParagraphStart) {
        start = i;
        break;
      }
    }
  }

  return { start, end: clamped, sentenceStart: boundedSentenceStart };
}

export interface RailDragResult {
  targetIndex: number;
  /** 0..1 fill toward flipping to the next page when dragging past page end. */
  overscrollNext: number;
  /** 0..1 fill toward flipping to the previous page when dragging past page start. */
  overscrollPrev: number;
  shouldTurnNext: boolean;
  shouldTurnPrev: boolean;
}

/**
 * Maps a clutchable relative vertical drag on the tablet thumb rail into a
 * word index on the current page, plus overscroll progress for seamless page
 * turns at either boundary.
 */
export function computeRailTarget(
  startIndex: number,
  deltaY: number,
  pxPerWord: number,
  pageStart: number,
  pageEnd: number,
  overscrollPx: number = 48
): RailDragResult {
  const lastOnPage = Math.max(pageStart, pageEnd - 1);
  const wordDelta = Math.round(deltaY / pxPerWord);
  const rawTarget = startIndex + wordDelta;
  const targetIndex = Math.max(pageStart, Math.min(lastOnPage, rawTarget));

  const pxToPageEnd = (lastOnPage - startIndex) * pxPerWord;
  const pxPastBottom = deltaY - pxToPageEnd;
  const overscrollNext = pxPastBottom > 0 ? Math.min(1, pxPastBottom / overscrollPx) : 0;

  const pxToPageStart = (startIndex - pageStart) * pxPerWord;
  const pxPastTop = -deltaY - pxToPageStart;
  const overscrollPrev = pxPastTop > 0 ? Math.min(1, pxPastTop / overscrollPx) : 0;

  return {
    targetIndex,
    overscrollNext,
    overscrollPrev,
    shouldTurnNext: pxPastBottom >= overscrollPx,
    shouldTurnPrev: pxPastTop >= overscrollPx,
  };
}

/**
 * Finds the word index of the `[data-word-idx]` element closest to (x, y)
 * within `maxDistance`. A `yWeight > 1` favors staying on the same horizontal
 * line when a finger sweeps across spaces between words.
 */
export function findWordIndexAtPoint(
  spans: Iterable<Element>,
  x: number,
  y: number,
  maxDistance: number,
  yWeight: number = 1
): number {
  let picked = -1;
  let pickedDistance = maxDistance;
  for (const span of spans) {
    for (const rect of span.getClientRects()) {
      const dx = Math.max(rect.left - x, 0, x - rect.right);
      const dy = Math.max(rect.top - y, 0, y - rect.bottom);
      const distance = Math.hypot(dx, dy * yWeight);
      if (distance < pickedDistance) {
        pickedDistance = distance;
        picked = Number(span.getAttribute('data-word-idx'));
      }
    }
  }
  return picked;
}
