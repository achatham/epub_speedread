import { create } from 'zustand';
import type { WordData } from '../utils/text-processing';

interface ReaderState {
  currentBookId: string | null;
  bookTitle: string;
  words: WordData[];
  sections: { label: string; startIndex: number }[];
  currentIndex: number;
  realEndIndex: number | null;
  furthestIndex: number | null;
  /**
   * The word the reader long-pressed to say "start here". RSVP begins on
   * exactly this word, skipping the usual rewind, for as long as it is still
   * the reading position.
   */
  pickedIndex: number | null;
  
  isPlaying: boolean;
  isHoldPaused: boolean;
  isChapterBreak: boolean;
  isReadingAloud: boolean;
  isSynthesizing: boolean;
  /** Visual line word-index ranges measured on the currently rendered page. */
  pageLines: { start: number; end: number }[];

  setCurrentBookId: (id: string | null) => void;
  setBookTitle: (title: string) => void;
  setWords: (words: WordData[]) => void;
  setSections: (sections: { label: string; startIndex: number }[]) => void;
  setCurrentIndex: (index: number | ((prev: number) => number)) => void;
  setRealEndIndex: (index: number | null) => void;
  setFurthestIndex: (index: number | null) => void;
  setPickedIndex: (index: number | null) => void;

  setIsPlaying: (playing: boolean) => void;
  setIsHoldPaused: (paused: boolean) => void;
  setIsChapterBreak: (isBreak: boolean) => void;
  setIsReadingAloud: (reading: boolean) => void;
  setIsSynthesizing: (synth: boolean) => void;
  setPageLines: (lines: { start: number; end: number }[]) => void;

  resetReader: () => void;
}

export const useReaderStore = create<ReaderState>((set) => ({
  currentBookId: null,
  bookTitle: '',
  words: [],
  sections: [],
  currentIndex: 0,
  realEndIndex: null,
  furthestIndex: null,
  pickedIndex: null,

  isPlaying: false,
  isHoldPaused: false,
  isChapterBreak: false,
  isReadingAloud: false,
  isSynthesizing: false,
  pageLines: [],

  setCurrentBookId: (id) => set({ currentBookId: id }),
  setBookTitle: (title) => set({ bookTitle: title }),
  setWords: (words) => set({ words }),
  setSections: (sections) => set({ sections }),
  setCurrentIndex: (index) => set((state) => ({ 
    currentIndex: typeof index === 'function' ? index(state.currentIndex) : index 
  })),
  setRealEndIndex: (index) => set({ realEndIndex: index }),
  setFurthestIndex: (index) => set({ furthestIndex: index }),
  setPickedIndex: (index) => set({ pickedIndex: index }),

  setIsPlaying: (playing) => set({ isPlaying: playing }),
  setIsHoldPaused: (paused) => set({ isHoldPaused: paused }),
  setIsChapterBreak: (isBreak) => set({ isChapterBreak: isBreak }),
  setIsReadingAloud: (reading) => set({ isReadingAloud: reading }),
  setIsSynthesizing: (synth) => set({ isSynthesizing: synth }),
  setPageLines: (lines) => set((state) => {
    const prev = state.pageLines;
    if (prev.length === lines.length && prev.every((p, i) => p.start === lines[i].start && p.end === lines[i].end)) {
      return state;
    }
    return { pageLines: lines };
  }),

  resetReader: () => set((state) => {
    for (const w of state.words) {
      if (w.imageSrc?.startsWith('blob:')) {
        URL.revokeObjectURL(w.imageSrc);
      }
    }
    return {
      currentBookId: null,
      bookTitle: '',
      words: [],
      sections: [],
      currentIndex: 0,
      realEndIndex: null,
      furthestIndex: null,
      pickedIndex: null,
      isPlaying: false,
      isHoldPaused: false,
      isChapterBreak: false,
      isReadingAloud: false,
      isSynthesizing: false,
      pageLines: [],
    };
  }),
}));
