import type { WordData } from './text-processing';

export type NavigationType = 'book' | 'chapter' | 'prev-paragraph' | 'prev-sentence' | 'next-paragraph' | 'next-sentence';

export interface ChapterBounds {
  index: number;
  start: number;
  end: number;
  label: string;
}

/**
 * Returns the chapter index, half-open [start, end) word range, and label for
 * the section holding `index`. Indices before the first section stay in [0, firstStart).
 */
export function findChapterBounds(
  sections: readonly { label?: string; startIndex: number }[],
  wordCount: number,
  index: number
): ChapterBounds {
  let chapterIdx = -1;
  for (let i = 0; i < sections.length; i++) {
    if (sections[i].startIndex <= index) chapterIdx = i;
    else break;
  }
  return {
    index: chapterIdx,
    start: chapterIdx >= 0 ? sections[chapterIdx].startIndex : 0,
    end: chapterIdx + 1 < sections.length ? sections[chapterIdx + 1].startIndex : wordCount,
    label: chapterIdx >= 0 ? (sections[chapterIdx].label || '') : '',
  };
}

export function calculateNavigationTarget(
  currentIndex: number,
  words: WordData[],
  sections: { label: string; startIndex: number }[],
  type: NavigationType
): number {
  if (!words.length) return currentIndex;
  let targetIndex = currentIndex;

  switch (type) {
    case 'book':
      targetIndex = 0;
      break;
    case 'chapter': {
      targetIndex = findChapterBounds(sections, words.length, currentIndex).start;
      break;
    }
    // Stepping back from the very start of a sentence or paragraph goes to the
    // one before; from anywhere inside it, to its own start.
    case 'prev-paragraph':
      targetIndex = findStart(currentIndex, words, 'isParagraphStart', -1);
      break;
    case 'prev-sentence':
      targetIndex = findStart(currentIndex, words, 'isSentenceStart', -1);
      break;
    case 'next-paragraph':
      targetIndex = findStart(currentIndex, words, 'isParagraphStart', 1);
      break;
    case 'next-sentence':
      targetIndex = findStart(currentIndex, words, 'isSentenceStart', 1);
      break;
  }

  return Math.max(0, Math.min(words.length - 1, targetIndex));
}

/**
 * The nearest sentence/paragraph start strictly after `from` (direction 1), or
 * at-or-before it (direction -1) — skipping `from` itself when it is already a
 * start, so that repeated steps back keep moving. Stays put if there is none.
 */
function findStart(
  from: number,
  words: WordData[],
  flag: 'isSentenceStart' | 'isParagraphStart',
  direction: 1 | -1
): number {
  const first = direction === 1 || words[from][flag] ? from + direction : from;
  for (let i = first; i >= 0 && i < words.length; i += direction) {
    if (words[i][flag]) return i;
  }
  return from;
}

export function findSentenceStart(currentIndex: number, words: WordData[]): number {
  if (words.length === 0) return currentIndex;
  
  for (let i = currentIndex; i >= 0; i--) {
    if (words[i].isSentenceStart) {
      return i;
    }
  }
  return currentIndex; // Fallback
}

