import type { WordData } from './text-processing';

export type NavigationType = 'book' | 'chapter' | 'prev-paragraph' | 'prev-sentence' | 'next-paragraph' | 'next-sentence';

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
      const currentSection = sections.reduce((prev, curr) => {
        return (curr.startIndex <= currentIndex && curr.startIndex > prev.startIndex) ? curr : prev;
      }, sections[0] || { startIndex: 0 });
      targetIndex = currentSection.startIndex;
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

