import { create } from 'zustand';
import type { IllustrationRecord } from '../utils/storage';

export interface AiExchange {
  question: string;
  answer: string;
}

export interface PendingIllustration {
  id: string;
  description: string;
  error?: boolean;
  errorMessage?: string;
}

interface UIState {
  isSettingsOpen: boolean;
  isAskAiOpen: boolean;
  isStatsOpen: boolean;
  isTtsDebugOpen: boolean;
  isOnboardingOpen: boolean;
  isBookSettingsOpen: boolean;
  isLogsOpen: boolean;
  isRecordingsOpen: boolean;
  
  aiTab: 'ask' | 'illustrate';
  aiQuestion: string;
  aiContextMode: 'recent' | 'full';
  illustrationQuery: string;
  aiExchanges: AiExchange[];
  pendingAiQuestion: string;
  isAiLoading: boolean;
  
  illustrationPrompt: string;
  illustrationImage: string | null;
  isIllustrationLoading: boolean;
  illustrationSuggestions: string[];
  selectedSuggestions: string[];
  isSuggesting: boolean;
  illustrations: IllustrationRecord[];
  pendingIllustrations: PendingIllustration[];

  setIsSettingsOpen: (open: boolean) => void;
  setIsAskAiOpen: (open: boolean) => void;
  setIsStatsOpen: (open: boolean) => void;
  setIsTtsDebugOpen: (open: boolean) => void;
  setIsOnboardingOpen: (open: boolean) => void;
  setIsBookSettingsOpen: (open: boolean) => void;
  setIsLogsOpen: (open: boolean) => void;
  setIsRecordingsOpen: (open: boolean) => void;

  setAiTab: (tab: 'ask' | 'illustrate') => void;
  setAiQuestion: (q: string) => void;
  setAiContextMode: (mode: 'recent' | 'full') => void;
  setIllustrationQuery: (q: string) => void;
  addAiExchange: (exchange: AiExchange) => void;
  clearAiExchanges: () => void;
  setPendingAiQuestion: (q: string) => void;
  setIsAiLoading: (loading: boolean) => void;

  setIllustrationPrompt: (prompt: string) => void;
  setIllustrationImage: (img: string | null) => void;
  setIsIllustrationLoading: (loading: boolean) => void;
  setIllustrationSuggestions: (suggestions: string[] | ((prev: string[]) => string[])) => void;
  setSelectedSuggestions: (suggestions: string[] | ((prev: string[]) => string[])) => void;
  setIsSuggesting: (suggesting: boolean) => void;
  setIllustrations: (illustrations: IllustrationRecord[] | ((prev: IllustrationRecord[]) => IllustrationRecord[])) => void;
  setPendingIllustrations: (pending: PendingIllustration[] | ((prev: PendingIllustration[]) => PendingIllustration[])) => void;
}

export const useUIStore = create<UIState>((set) => ({
  isSettingsOpen: false,
  isAskAiOpen: false,
  isStatsOpen: false,
  isTtsDebugOpen: false,
  isOnboardingOpen: false,
  isBookSettingsOpen: false,
  isLogsOpen: false,
  isRecordingsOpen: false,

  aiTab: 'ask',
  aiQuestion: '',
  aiContextMode: 'recent',
  illustrationQuery: '',
  aiExchanges: [],
  pendingAiQuestion: '',
  isAiLoading: false,

  illustrationPrompt: '',
  illustrationImage: null,
  isIllustrationLoading: false,
  illustrationSuggestions: [],
  selectedSuggestions: [],
  isSuggesting: false,
  illustrations: [],
  pendingIllustrations: [],

  setIsSettingsOpen: (open) => set({ isSettingsOpen: open }),
  setIsAskAiOpen: (open) => set({ isAskAiOpen: open }),
  setIsStatsOpen: (open) => set({ isStatsOpen: open }),
  setIsTtsDebugOpen: (open) => set({ isTtsDebugOpen: open }),
  setIsOnboardingOpen: (open) => set({ isOnboardingOpen: open }),
  setIsBookSettingsOpen: (open) => set({ isBookSettingsOpen: open }),
  setIsLogsOpen: (open) => set({ isLogsOpen: open }),
  setIsRecordingsOpen: (open) => set({ isRecordingsOpen: open }),

  setAiTab: (tab) => set({ aiTab: tab }),
  setAiQuestion: (q) => set({ aiQuestion: q }),
  setAiContextMode: (mode) => set({ aiContextMode: mode }),
  setIllustrationQuery: (q) => set({ illustrationQuery: q }),
  addAiExchange: (exchange) => set((state) => ({ aiExchanges: [...state.aiExchanges, exchange] })),
  clearAiExchanges: () => set({ aiExchanges: [] }),
  setPendingAiQuestion: (q) => set({ pendingAiQuestion: q }),
  setIsAiLoading: (loading) => set({ isAiLoading: loading }),

  setIllustrationPrompt: (prompt) => set({ illustrationPrompt: prompt }),
  setIllustrationImage: (img) => set({ illustrationImage: img }),
  setIsIllustrationLoading: (loading) => set({ isIllustrationLoading: loading }),
  // Updater-function form matters: the picker toggles one suggestion at a time
  // off the latest selection.
  setIllustrationSuggestions: (suggestions) => set((state) => ({
    illustrationSuggestions: typeof suggestions === 'function' ? suggestions(state.illustrationSuggestions) : suggestions
  })),
  setSelectedSuggestions: (suggestions) => set((state) => ({
    selectedSuggestions: typeof suggestions === 'function' ? suggestions(state.selectedSuggestions) : suggestions
  })),
  setIsSuggesting: (suggesting) => set({ isSuggesting: suggesting }),
  setIllustrations: (illustrations) => set((state) => ({
    illustrations: typeof illustrations === 'function' ? illustrations(state.illustrations) : illustrations
  })),
  setPendingIllustrations: (pending) => set((state) => ({
    pendingIllustrations: typeof pending === 'function' ? pending(state.pendingIllustrations) : pending
  })),
}));
