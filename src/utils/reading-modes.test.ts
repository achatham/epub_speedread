import { describe, it, expect } from 'vitest';
import type { WordData } from './text-processing';
import {
  computeRailTarget,
  getRsvpContextWindow,
  getSentenceBounds,
} from './reading-modes';

function makeWords(sentences: string[][]): WordData[] {
  const words: WordData[] = [];
  sentences.forEach((para) => {
    para.forEach((sentence, sIdx) => {
      sentence.split(' ').forEach((text, wIdx) => {
        words.push({
          text,
          isParagraphStart: sIdx === 0 && wIdx === 0,
          isSentenceStart: wIdx === 0,
        });
      });
    });
  });
  return words;
}

describe('getSentenceBounds', () => {
  const words = makeWords([
    ['First sentence here.', 'Second sentence follows.'],
    ['New paragraph starts.'],
  ]);

  it('finds exact inclusive bounds for a middle word', () => {
    expect(getSentenceBounds(words, 1)).toEqual({ start: 0, end: 2 });
    expect(getSentenceBounds(words, 4)).toEqual({ start: 3, end: 5 });
  });

  it('respects paragraph boundaries as sentence boundaries', () => {
    expect(getSentenceBounds(words, 6)).toEqual({ start: 6, end: 8 });
  });
});

describe('getRsvpContextWindow', () => {
  const words = makeWords([
    ['Chapter one opening sentence.', 'Second sentence here.'],
    ['Chapter two begins now.', 'Another sentence follows closely.'],
  ]);
  const sections = [
    { startIndex: 0 },
    { startIndex: 7 },
  ];

  it('stays inside the active chapter and highlights the active sentence start', () => {
    const ctx = getRsvpContextWindow(words, 12, sections, 60);
    expect(ctx.start).toBe(7);
    expect(ctx.end).toBe(12);
    expect(ctx.sentenceStart).toBe(11);
  });

  it('snaps cleanly to a sentence boundary when window starts mid-sentence', () => {
    const longWords = Array.from({ length: 40 }, (_, i) => ({
      text: `w${i}`,
      isParagraphStart: i === 0 || i === 20,
      isSentenceStart: i % 5 === 0,
    }));
    const ctx = getRsvpContextWindow(longWords, 32, [{ startIndex: 0 }], 20);
    // Raw start would be 13; snaps forward cleanly to sentence start 15.
    expect(ctx.start).toBe(15);
    expect(ctx.end).toBe(32);
    expect(ctx.sentenceStart).toBe(30);
  });
});

describe('computeRailTarget', () => {
  it('advances and backtracks proportionally to vertical drag', () => {
    const forward = computeRailTarget(10, 30, 6, 0, 50, 48);
    expect(forward.targetIndex).toBe(15);
    expect(forward.shouldTurnNext).toBe(false);

    const back = computeRailTarget(10, -24, 6, 0, 50, 48);
    expect(back.targetIndex).toBe(6);
    expect(back.shouldTurnPrev).toBe(false);
  });

  it('clamps to page bounds and reports overscroll page turns', () => {
    // 2 words remaining to reach index 49 (12px), plus 48px overscroll = 60px
    const almostTurn = computeRailTarget(47, 36, 6, 0, 50, 48);
    expect(almostTurn.targetIndex).toBe(49);
    expect(almostTurn.overscrollNext).toBeCloseTo(0.5);
    expect(almostTurn.shouldTurnNext).toBe(false);

    const turnNext = computeRailTarget(47, 60, 6, 0, 50, 48);
    expect(turnNext.targetIndex).toBe(49);
    expect(turnNext.shouldTurnNext).toBe(true);

    const turnPrev = computeRailTarget(2, -60, 6, 0, 50, 48);
    expect(turnPrev.targetIndex).toBe(0);
    expect(turnPrev.shouldTurnPrev).toBe(true);
  });
});
