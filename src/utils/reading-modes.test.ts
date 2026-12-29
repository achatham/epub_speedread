import { describe, it, expect } from 'vitest';
import type { WordData } from './text-processing';
import {
  applyStepHysteresis,
  buildPhraseChunks,
  buildWordTraceUnits,
  computeLineRailTarget,
  computeRailTarget,
  EMPTY_TRACE_PACE_STATE,
  findVisualLineIndex,
  findWordIndexInWordRects,
  getRsvpContextWindow,
  getSentenceBounds,
  isPunctuationOnlyToken,
  recordTracePaceStep,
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

  it('keeps ellipses and dashes attached without consuming phrase word budget', () => {
    const w = (text: string, extra: Partial<WordData> = {}): WordData => ({
      text,
      isParagraphStart: false,
      isSentenceStart: false,
      ...extra,
    });
    const words: WordData[] = [
      w('Wait', { isParagraphStart: true, isSentenceStart: true }),
      w('...', { glueLeft: true }),
      w('what', { glueLeft: true }),
      w('is'),
      w('this', { glueLeft: false }),
      w('—', { glueLeft: true }),
      w('really?', { glueLeft: true }),
    ];
    // 5 real words (Wait..., what, is, this—, really? -> 3 + 2)
    expect(buildPhraseChunks(words, [{ start: 0, end: 6 }])).toEqual([
      { start: 0, end: 3 }, // Wait... what is
      { start: 4, end: 6 }, // this— really?
    ]);
  });
});

describe('buildWordTraceUnits and isPunctuationOnlyToken', () => {
  const w = (text: string, extra: Partial<WordData> = {}): WordData => ({
    text,
    isParagraphStart: false,
    isSentenceStart: false,
    ...extra,
  });

  it('identifies punctuation-only tokens and ignores images/dividers', () => {
    expect(isPunctuationOnlyToken(w('...'))).toBe(true);
    expect(isPunctuationOnlyToken(w('…'))).toBe(true);
    expect(isPunctuationOnlyToken(w('—'))).toBe(true);
    expect(isPunctuationOnlyToken(w('”'))).toBe(true);
    expect(isPunctuationOnlyToken(w('word'))).toBe(false);
    expect(isPunctuationOnlyToken(w('123'))).toBe(false);
    expect(isPunctuationOnlyToken(w('', { isImage: true }))).toBe(false);
    expect(isPunctuationOnlyToken(w('***', { isDivider: true }))).toBe(false);
  });

  it('groups ellipses, dashes, closing quotes, and glued hyphenated halves with their word', () => {
    const words: WordData[] = [
      w('“', { isParagraphStart: true, isSentenceStart: true }),
      w('Wait'),
      w('...', { glueLeft: true }),
      w('”', { glueLeft: true }),
      w('well-', { glueLeft: false }),
      w('known', { glueLeft: true }),
      w('fact'),
      w('—', { glueLeft: true }),
      w('yes', { glueLeft: true }),
      w('…', { glueLeft: true }),
    ];
    expect(buildWordTraceUnits(words, 0, words.length)).toEqual([
      { start: 0, end: 3 }, // “Wait...”
      { start: 4, end: 5 }, // well-known
      { start: 6, end: 7 }, // fact—
      { start: 8, end: 9 }, // yes…
    ]);
  });

  it('keeps spaced . . . dots inside the same sentence and phrase even if flagged isSentenceStart', () => {
    const words: WordData[] = [
      w('Wait', { isParagraphStart: true, isSentenceStart: true }),
      w('.', { isSentenceStart: false }),
      w('.', { isSentenceStart: true }),
      w('.', { isSentenceStart: true }),
      w('what', { isSentenceStart: true }),
      w('now'),
    ];
    expect(getSentenceBounds(words, 2)).toEqual({ start: 0, end: 5 });
    expect(buildWordTraceUnits(words, 0, words.length)).toEqual([
      { start: 0, end: 3 }, // Wait . . .
      { start: 4, end: 4 }, // what
      { start: 5, end: 5 }, // now
    ]);
    expect(buildPhraseChunks(words, [{ start: 0, end: 5 }])).toEqual([
      { start: 0, end: 5 }, // Wait . . . what now (3 real words)
    ]);
  });
});

describe('applyStepHysteresis', () => {
  it('prevents back-and-forth stutter near half-step boundaries', () => {
    expect(applyStepHysteresis(0.6, 0, 0.18)).toBe(0);
    expect(applyStepHysteresis(0.7, 0, 0.18)).toBe(1);
    // Slight finger tremor back to 0.55 stays on 1 instead of flickering back to 0
    expect(applyStepHysteresis(0.55, 1, 0.18)).toBe(1);
    // Intentional pull back past 1 - 0.68 = 0.32 cleanly steps back to 0
    expect(applyStepHysteresis(0.3, 1, 0.18)).toBe(0);
  });
});

describe('recordTracePaceStep', () => {
  it('computes accurate active-time WPM, excludes reposition air-time, and ignores seek jumps', () => {
    // 1 word every 200ms = 300 WPM
    let state = recordTracePaceStep(EMPTY_TRACE_PACE_STATE, 1000, 1);
    expect(state.wpm).toBeNull();

    for (let i = 1; i <= 10; i++) {
      state = recordTracePaceStep(state, 1000 + i * 200, 1);
    }
    // 10 words over 2000ms = exactly 300 WPM
    expect(state.wpm).toBe(300);

    // Lift & reposition finger for 1500ms: air-time excluded, WPM stays 300
    state = recordTracePaceStep(state, 4500, 1, { isRepositionAnchor: true });
    expect(state.wpm).toBe(300);

    // Continue at 300 WPM (5 more words over 1000ms): WPM remains 300 (never dragged down by 1.5s lift!)
    for (let i = 1; i <= 5; i++) {
      state = recordTracePaceStep(state, 4500 + i * 200, 1);
    }
    expect(state.wpm).toBe(300);

    // Big page/paragraph seek (+35 words) must NOT spike WPM
    state = recordTracePaceStep(state, 5600, 35);
    expect(state.wpm).toBe(300);

    // Real idle pause (> 8000ms) resets cleanly
    state = recordTracePaceStep(state, 20000, 1);
    expect(state.wpm).toBeNull();
    expect(state.samples).toHaveLength(0);

    // Backtracking clears WPM
    state = recordTracePaceStep(state, 20200, -2);
    expect(state.wpm).toBeNull();
  });
});

describe('opening quotes, standalone punctuation boundaries, and findWordIndexInWordRects', () => {
  const w = (text: string, extra: Partial<WordData> = {}): WordData => ({
    text,
    isParagraphStart: false,
    isSentenceStart: false,
    ...extra,
  });

  it('attaches mid-paragraph standalone opening quotes and brackets forward, not backward', () => {
    const words: WordData[] = [
      w('said', { isParagraphStart: true, isSentenceStart: true }),
      w('“'),
      w('Hello'),
      w('('),
      w('quietly'),
    ];
    expect(buildWordTraceUnits(words, 0, words.length)).toEqual([
      { start: 0, end: 0 }, // said
      { start: 1, end: 2 }, // “Hello
      { start: 3, end: 4 }, // (quietly
    ]);
  });

  it('does not merge two distinct sentences across a standalone closing quote or dash', () => {
    const words: WordData[] = [
      w('First.', { isParagraphStart: true, isSentenceStart: true }),
      w('”', { isSentenceStart: false }),
      w('Second.', { isSentenceStart: true }),
      w('—', { isSentenceStart: false }),
      w('Third.', { isSentenceStart: true }),
    ];
    expect(getSentenceBounds(words, 0)).toEqual({ start: 0, end: 1 });
    expect(getSentenceBounds(words, 2)).toEqual({ start: 2, end: 3 });
    expect(getSentenceBounds(words, 4)).toEqual({ start: 4, end: 4 });
    expect(buildPhraseChunks(words, [{ start: 0, end: 4 }])).toEqual([
      { start: 0, end: 1 },
      { start: 2, end: 3 },
      { start: 4, end: 4 },
    ]);
  });

  it('picks the closest word rect with yWeight and returns -1 beyond maxDistance', () => {
    const rects = new Map([
      [1, { top: 0, bottom: 20, left: 0, right: 40 }],
      [2, { top: 0, bottom: 20, left: 60, right: 100 }],
      [3, { top: 30, bottom: 50, left: 0, right: 40 }],
    ]);
    // At (45, 18): dx=5 to word 1 (same line, dy=0), dx=5/dy=12 to word 3 -> word 1 wins
    expect(findWordIndexInWordRects(rects, 45, 18, 40, 2.2)).toBe(1);
    // At (50, 25): dx=10, dy=5 to word 1 (hypot(10, 11)=14.87) vs word 3 (hypot(10, 11)=14.87)
    // Closer vertically to line 2 at y=28 -> word 3 wins with yWeight=2.2
    expect(findWordIndexInWordRects(rects, 35, 28, 40, 2.2)).toBe(3);
    // Beyond maxDistance
    expect(findWordIndexInWordRects(rects, 300, 300, 40, 2.2)).toBe(-1);
  });
});
