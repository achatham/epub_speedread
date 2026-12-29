import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { DEFAULT_RSVP_SETTINGS, DEFAULT_PAGINATED_FONT_SIZE, DEFAULT_PAGINATED_MARGIN } from '../constants';
import type { RsvpSettings, ReadingMode, PacerUnit, ProgressUnit } from '../utils/storage';
import { getGeminiApiKey, setGeminiApiKey as saveGeminiApiKey } from '../utils/gemini';
import { normalizeRsvpSettings } from '../utils/rsvp-settings';

export type Theme = 'light' | 'dark' | 'bedtime' | 'system';
export type FontFamily = 'system' | 'inter' | 'roboto' | 'merriweather' | 'mono';

const THEME_CYCLE: readonly Theme[] = ['light', 'dark', 'bedtime', 'system'];

export const FONT_FAMILY_CSS: Record<FontFamily, string> = {
  system: 'ui-sans-serif, system-ui, sans-serif',
  inter: 'Inter, ui-sans-serif, system-ui, sans-serif',
  roboto: 'Roboto, ui-sans-serif, system-ui, sans-serif',
  merriweather: 'Merriweather, "Georgia", "Times New Roman", serif',
  mono: 'ui-monospace, "Courier New", monospace',
};

const VALID_FONT_FAMILIES = new Set<string>(Object.keys(FONT_FAMILY_CSS));

export function normalizeFontFamily(value: unknown): FontFamily {
  if (value === 'serif') return 'merriweather';
  if (typeof value === 'string' && VALID_FONT_FAMILIES.has(value)) return value as FontFamily;
  return 'system';
}

interface SettingsState {
  ttsSpeed: number;
  geminiApiKey: string;
  syncApiKey: boolean;
  autoLandscape: boolean;
  theme: Theme;
  fontFamily: FontFamily;
  rsvpSettings: RsvpSettings;
  paginatedFontSize: number;
  paginatedMargin: number;
  readingMode: ReadingMode;
  pacerUnit: PacerUnit;
  traceRailSide: 'right' | 'left';
  traceLayout: 'page' | 'scroll';
  progressUnit: ProgressUnit;
  lastBookId: string | null | undefined;
  onboardingCompleted: boolean;
  wpm: number;
  apiSyncToken?: string;

  setTtsSpeed: (speed: number) => void;
  setGeminiApiKey: (key: string) => void;
  setSyncApiKey: (sync: boolean) => void;
  setAutoLandscape: (auto: boolean) => void;
  setTheme: (theme: Theme) => void;
  toggleTheme: () => void;
  setFontFamily: (family: FontFamily) => void;
  setRsvpSettings: (settings: Partial<RsvpSettings>) => void;
  setPaginatedFontSize: (size: number) => void;
  setPaginatedMargin: (margin: number) => void;
  setReadingMode: (mode: ReadingMode) => void;
  setPacerUnit: (unit: PacerUnit) => void;
  setTraceRailSide: (side: 'right' | 'left') => void;
  setTraceLayout: (layout: 'page' | 'scroll') => void;
  setProgressUnit: (unit: ProgressUnit) => void;
  setLastBookId: (id: string | null) => void;
  setOnboardingCompleted: (completed: boolean) => void;
  setWpm: (wpm: number) => void;
  setApiSyncToken: (token: string) => void;
}

const getInitialTheme = (): Theme => {
  if (typeof window !== 'undefined' && window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches) {
    return 'dark';
  }
  return 'light';
};

export const useSettingsStore = create<SettingsState>()(
  persist(
    (set, get) => ({
      ttsSpeed: 1.0,
      geminiApiKey: getGeminiApiKey() || '',
      syncApiKey: true,
      autoLandscape: true,
      theme: getInitialTheme(),
      fontFamily: 'system',
      rsvpSettings: DEFAULT_RSVP_SETTINGS,
      paginatedFontSize: DEFAULT_PAGINATED_FONT_SIZE,
      paginatedMargin: DEFAULT_PAGINATED_MARGIN,
      readingMode: 'rsvp',
      pacerUnit: 'line',
      traceRailSide: 'right',
      traceLayout: 'page',
      // Pages by default: "I read 30 pages" is how people describe a
      // sitting, and it is the number that means the same thing whatever
      // speed you happen to be reading at.
      progressUnit: 'pages',
      lastBookId: undefined,
      onboardingCompleted: false,
      wpm: 300,
      apiSyncToken: undefined,

      setTtsSpeed: (speed) => set({ ttsSpeed: speed }),
      setGeminiApiKey: (key) => { set({ geminiApiKey: key }); saveGeminiApiKey(key); },
      setSyncApiKey: (sync) => set({ syncApiKey: sync }),
      setAutoLandscape: (auto) => set({ autoLandscape: auto }),
      setTheme: (theme) => set({ theme }),
      toggleTheme: () => {
        const current = get().theme;
        const nextTheme = THEME_CYCLE[(THEME_CYCLE.indexOf(current) + 1) % THEME_CYCLE.length];
        set({ theme: nextTheme });
      },
      setFontFamily: (family) => set({ fontFamily: family }),
      setRsvpSettings: (settings) => set((state) => ({ rsvpSettings: { ...state.rsvpSettings, ...settings } })),
      setPaginatedFontSize: (size) => set({ paginatedFontSize: size }),
      setPaginatedMargin: (margin) => set({ paginatedMargin: margin }),
      setReadingMode: (mode) => set({ readingMode: mode }),
      setPacerUnit: (unit) => set({ pacerUnit: unit }),
      setTraceRailSide: (side) => set({ traceRailSide: side }),
      setTraceLayout: (layout) => set({ traceLayout: layout }),
      setProgressUnit: (unit) => set({ progressUnit: unit }),
      setLastBookId: (id) => set({ lastBookId: id }),
      setOnboardingCompleted: (completed) => set({ onboardingCompleted: completed }),
      setWpm: (wpm) => set({ wpm }),
      setApiSyncToken: (token) => set({ apiSyncToken: token }),
    }),
    {
      name: 'user_settings',
      version: 2,
      // v0 -> v1: shorten the 3000ms chapter interlude that shipped as the
      // original default. Firestore-loaded settings get the same treatment in
      // App.tsx, otherwise a sync would put the old value straight back.
      // v1 -> v2: align legacy fontFamily IDs ('serif' -> 'merriweather', unknown -> 'system').
      migrate: (persisted, version) => {
        const state = persisted as Partial<SettingsState> | undefined;
        if (!state) return state;
        let next = state;
        if (version < 1 && next.rsvpSettings) {
          next = { ...next, rsvpSettings: normalizeRsvpSettings(next.rsvpSettings) };
        }
        if (version < 2 && next.fontFamily !== undefined) {
          next = { ...next, fontFamily: normalizeFontFamily(next.fontFamily) };
        }
        return next;
      },
    }
  )
);
