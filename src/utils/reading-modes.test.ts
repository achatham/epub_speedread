import { describe, it, expect } from 'vitest';
import type { WordData } from './text-processing';
import {
  buildPhraseChunks,
  computeLineRailTarget,
  computeRailTarget,
  findVisualLineIndex,
  getRsvpContextWindow,
  getSentenceBounds,
  recordTracePaceSample,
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

describe('findVisualLineIndex and computeLineRailTarget', () => {
  const lines = [
    { start: 0, end: 7 },
    { start: 8, end: 15 },
    { start: 16, end: 23 },
    { start: 24, end: 30 },
  ];

  it('finds the containing visual line and clamps out-of-range indices', () => {
    expect(findVisualLineIndex([], 5)).toBe(-1);
    expect(findVisualLineIndex(lines, 0)).toBe(0);
    expect(findVisualLineIndex(lines, 12)).toBe(1);
    expect(findVisualLineIndex(lines, 30)).toBe(3);
    expect(findVisualLineIndex(lines, 99)).toBe(3);
  });

  it('maps vertical drag into line steps and overscroll page turns', () => {
    const downTwo = computeLineRailTarget(0, 64, 32, lines, 48);
    expect(downTwo.lineIndex).toBe(2);
    expect(downTwo.targetWordIndex).toBe(16);
    expect(downTwo.shouldTurnNext).toBe(false);

    // 1 line left (32px) + 48px overscroll = 80px
    const turnNext = computeLineRailTarget(2, 80, 32, lines, 48);
    expect(turnNext.lineIndex).toBe(3);
    expect(turnNext.targetWordIndex).toBe(24);
    expect(turnNext.shouldTurnNext).toBe(true);

    const turnPrev = computeLineRailTarget(0, -50, 32, lines, 48);
    expect(turnPrev.lineIndex).toBe(0);
    expect(turnPrev.shouldTurnPrev).toBe(true);
  });
});

describe('buildPhraseChunks', () => {
  it('balances 4-word runs as 2+2 and respects sentence and line boundaries', () => {
    const words = makeWords([
      ['One two three four.', 'Five six seven eight nine.'],
    ]);
    // Line 1 covers all 4 words of sentence 1 plus first 2 words of sentence 2
    const lines = [
      { start: 0, end: 5 },
      { start: 6, end: 8 },
    ];
    expect(buildPhraseChunks(words, lines)).toEqual([
      { start: 0, end: 1 },
      { start: 2, end: 3 },
      { start: 4, end: 5 },
      { start: 6, end: 8 },
    ]);
  });
});

describe('recordTracePaceSample', () => {
  it('continues rolling WPM across quick finger reposition gaps and resets on long pauses or backtrack', () => {
    let state = recordTracePaceSample([], 1000, 1);
    expect(state.wpm).toBeNull();

    // Advance 6 words over 1000ms => 360 WPM
    state = recordTracePaceSample(state.samples, 2000, 6);
    expect(state.wpm).toBe(360);

    // Quick finger reposition gap (1200ms <= 5000ms) followed by 6 more words
    state = recordTracePaceSample(state.samples, 3200, 6);
    expect(state.wpm).toBe(330);

    // Long idle pause (> 5000ms) resets cleanly instead of crashing WPM
    state = recordTracePaceSample(state.samples, 10000, 3);
    expect(state.wpm).toBeNull();
    expect(state.samples).toHaveLength(1);

    // Backtracking clears the rolling WPM
    state = recordTracePaceSample(state.samples, 10500, -2);
    expect(state.wpm).toBeNull();
    expect(state.samples).toHaveLength(0);
  });
});
