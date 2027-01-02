import React, { useState, useEffect, useRef, useCallback, lazy, Suspense } from 'react';

import { type BookRecord } from './utils/storage';
import { processBook, analyzeRealEndOfBook } from './utils/ebook';
import { AudioBookPlayer } from './utils/AudioBookPlayer';
import { normalizeRsvpSettings } from './utils/rsvp-settings';
import { DEFAULT_RSVP_SETTINGS } from './constants';
import { AuthenticatedApp } from './components/AuthenticatedApp';
import { AboutView, AboutContent } from './components/AboutView';
import { ConsoleLogger } from './components/ConsoleLogger';
import { AppModals } from './components/AppModals';
import { ReaderEffects } from './components/ReaderEffects';
import { LogIn, BookOpen } from 'lucide-react';
import { askAboutBook, generateIllustrationPrompt, generateIllustration, suggestIllustrations, suggestMainCharacters } from './utils/gemini';
import { findChapterBounds } from './utils/navigation';
import { useAuth } from './hooks/useAuth';
import { useSettingsSync } from './hooks/useSettings';
import { useLibrary } from './hooks/useLibrary';
import { usePlaybackControls } from './hooks/usePlayback';
import { resolveStartPosition, forgetLocalProgress, writeLocalProgress, mergeProgress, readLocalProgress } from './utils/progress';

import { useSettingsStore, normalizeFontFamily } from './stores/useSettingsStore';
import { useReaderStore } from './stores/useReaderStore';
import { useLibraryStore } from './stores/useLibraryStore';
import { useUIStore, type PendingIllustration } from './stores/useUIStore';

const VideoRecorderModal = lazy(() =>
  import('./components/VideoRecorderModal').then(m => ({ default: m.VideoRecorderModal }))
);
const TtsDebug = import.meta.env.DEV
  ? lazy(() => import('./components/TtsDebug').then(m => ({ default: m.TtsDebug })))
  : null;

function revokeWordBlobUrls(words: { imageSrc?: string }[]) {
  for (const w of words) {
    if (w.imageSrc?.startsWith('blob:')) {
      URL.revokeObjectURL(w.imageSrc);
    }
  }
}

function App() {
  // Settings Store
  const onboardingCompleted = useSettingsStore(state => state.onboardingCompleted);
  const theme = useSettingsStore(state => state.theme);
  const geminiApiKey = useSettingsStore(state => state.geminiApiKey);
  const lastBookId = useSettingsStore(state => state.lastBookId);
  const ttsSpeed = useSettingsStore(state => state.ttsSpeed);
  const vanityWpmRatio = useSettingsStore(state => state.rsvpSettings.vanityWpmRatio);
  const wpm = useSettingsStore(state => state.wpm);

  const setOnboardingCompleted = useSettingsStore(state => state.setOnboardingCompleted);
  const setTheme = useSettingsStore(state => state.setTheme);
  const setAutoLandscape = useSettingsStore(state => state.setAutoLandscape);
  const setGeminiApiKey = useSettingsStore(state => state.setGeminiApiKey);
  const setLastBookId = useSettingsStore(state => state.setLastBookId);
  const setWpm = useSettingsStore(state => state.setWpm);
  const setTtsSpeed = useSettingsStore(state => state.setTtsSpeed);
  const setSyncApiKey = useSettingsStore(state => state.setSyncApiKey);
  const setFontFamily = useSettingsStore(state => state.setFontFamily);
  const setRsvpSettings = useSettingsStore(state => state.setRsvpSettings);
  const setReadingMode = useSettingsStore(state => state.setReadingMode);
  const setPacerUnit = useSettingsStore(state => state.setPacerUnit);
  const setProgressUnit = useSettingsStore(state => state.setProgressUnit);
  const setApiSyncToken = useSettingsStore(state => state.setApiSyncToken);

  // Reader Store (narrow — no currentIndex/words/sections subscriptions in App)
  const currentBookId = useReaderStore(state => state.currentBookId);
  const setCurrentBookId = useReaderStore(state => state.setCurrentBookId);
  const setWords = useReaderStore(state => state.setWords);
  const setSections = useReaderStore(state => state.setSections);
  const setCurrentIndex = useReaderStore(state => state.setCurrentIndex);
  const setBookTitle = useReaderStore(state => state.setBookTitle);
  const setRealEndIndex = useReaderStore(state => state.setRealEndIndex);
  const setFurthestIndex = useReaderStore(state => state.setFurthestIndex);

  // Library Store
  const isLoadingLibrary = useLibraryStore(state => state.isLoadingLibrary);
  const library = useLibraryStore(state => state.library);
  const setLibrary = useLibraryStore(state => state.setLibrary);
  const setSessions = useLibraryStore(state => state.setSessions);

  // UI Store (narrow selectors only)
  const isStatsOpen = useUIStore(state => state.isStatsOpen);
  const isTtsDebugOpen = useUIStore(state => state.isTtsDebugOpen);
  const isRecordingsOpen = useUIStore(state => state.isRecordingsOpen);
  const isAiLoading = useUIStore(state => state.isAiLoading);
  const isIllustrationLoading = useUIStore(state => state.isIllustrationLoading);
  const isSuggesting = useUIStore(state => state.isSuggesting);
  const setIsTtsDebugOpen = useUIStore(state => state.setIsTtsDebugOpen);

  const currentBookIdRef = useRef<string | null>(null);
  const lastLoadedBookIdRef = useRef<string | null>(null);
  const flushProgressRef = useRef<((bookId: string, index: number) => Promise<void>) | null>(null);
  const syncedBookWpmRef = useRef<{ bookId: string; value: number } | null>(null);
  const syncedBookVanityRef = useRef<{ bookId: string; value: number } | null>(null);

  useEffect(() => {
    currentBookIdRef.current = currentBookId;
  }, [currentBookId]);

  const [isLoading, setIsLoading] = useState(true);
  const [settingsLoaded, setSettingsLoaded] = useState(false);
  const [hasOpenedRecordings, setHasOpenedRecordings] = useState(false);
  const { user, setUser, storageProvider, setStorageProvider, handleSignIn, handleSignOut, isMockModeRef, MOCK_USER, MOCK_STORAGE } = useAuth();

  const [showAbout, setShowAbout] = useState(false);
  const [isRecomputingEnd, setIsRecomputingEnd] = useState(false);
  const [isFindingCharacters, setIsFindingCharacters] = useState(false);

  useEffect(() => {
    if (isRecordingsOpen) setHasOpenedRecordings(true);
  }, [isRecordingsOpen]);

  // Fullscreen helper
  const fileInputRef = useRef<HTMLInputElement>(null);
  const audioPlayerRef = useRef<AudioBookPlayer | null>(null);

  // Synchronizers that watch Zustand stores and sync with backend
  useSettingsSync(storageProvider, onboardingCompleted, settingsLoaded);

  // Persist WPM changes per book only for user edits (not initial hydration or
  // background fresh-settings updates).
  useEffect(() => {
    if (!storageProvider || !currentBookId) return;
    if (lastLoadedBookIdRef.current !== currentBookId) return;
    if (syncedBookWpmRef.current?.bookId === currentBookId && syncedBookWpmRef.current.value === wpm) {
      return;
    }

    const timer = setTimeout(() => {
      console.log(`[App] Persisting WPM ${wpm} for book ${currentBookId}`);
      syncedBookWpmRef.current = { bookId: currentBookId, value: wpm };
      storageProvider.updateBookWpm(currentBookId, wpm)
        .catch(err => console.error("Failed to persist WPM:", err));
    }, 1000);

    return () => clearTimeout(timer);
  }, [wpm, currentBookId, storageProvider]);

  // Persist vanityWpmRatio changes per book (same hydration guard as WPM above)
  useEffect(() => {
    if (!storageProvider || !currentBookId) return;
    if (lastLoadedBookIdRef.current !== currentBookId) return;
    if (syncedBookVanityRef.current?.bookId === currentBookId && syncedBookVanityRef.current.value === vanityWpmRatio) {
      return;
    }

    const timer = setTimeout(() => {
      syncedBookVanityRef.current = { bookId: currentBookId, value: vanityWpmRatio };
      storageProvider.updateBookStats(currentBookId, { vanityWpmRatio })
        .catch(err => console.error("Failed to persist vanityWpmRatio:", err));
    }, 1000);

    return () => clearTimeout(timer);
  }, [vanityWpmRatio, currentBookId, storageProvider]);

  const { handleSetIsPlaying, navigate } = usePlaybackControls(audioPlayerRef);

  const handleAskAi = useCallback(async (qOverride?: string) => {
    const ui = useUIStore.getState();
    const reader = useReaderStore.getState();
    const q = (qOverride || ui.aiQuestion).trim();
    if (!q || ui.isAiLoading) return;
    ui.setIsAiLoading(true);
    ui.setPendingAiQuestion(q);
    ui.setAiQuestion('');
    try {
      const currentChapterIdx = Math.max(0, findChapterBounds(reader.sections, reader.words.length, reader.currentIndex).index);

      let context = '';
      if (ui.aiContextMode === 'recent') {
        const startIdx = currentChapterIdx > 0 ? reader.sections[currentChapterIdx - 1].startIndex : 0;
        context = reader.words.slice(startIdx, reader.currentIndex + 1).map(w => w.text).join(' ');
      } else {
        context = reader.words.slice(0, reader.currentIndex + 1).map(w => w.text).join(' ');
      }
      const answer = await askAboutBook(q, context, ui.aiExchanges);
      useUIStore.getState().addAiExchange({ question: q, answer });
    } catch {
      useUIStore.getState().addAiExchange({ question: q, answer: 'Error' });
    } finally {
      const latestUi = useUIStore.getState();
      latestUi.setPendingAiQuestion('');
      latestUi.setIsAiLoading(false);
    }
  }, []);

  const performIllustrationGeneration = useCallback(async (description: string) => {
    const reader = useReaderStore.getState();
    const ui = useUIStore.getState();
    const context = reader.words.slice(0, reader.currentIndex + 1).map(w => w.text).join(' ');
    const prompt = await generateIllustrationPrompt(description, context);
    ui.setIllustrationPrompt(prompt);

    const base64Image = await generateIllustration(prompt);
    ui.setIllustrationImage(base64Image);

    if (reader.currentBookId && storageProvider) {
      const record = await storageProvider.addIllustration(reader.currentBookId, prompt, base64Image, reader.currentIndex);
      useUIStore.getState().setIllustrations(prev => [record, ...prev]);
    }
  }, [storageProvider]);

  const handleGenerateIllustration = useCallback(async (descriptionOverride?: string) => {
    const ui = useUIStore.getState();
    const description = descriptionOverride || ui.illustrationQuery;
    if (!description.trim() || ui.isIllustrationLoading) return;
    ui.setIsIllustrationLoading(true);
    ui.setIllustrationPrompt('');
    ui.setIllustrationImage(null);

    try {
      await performIllustrationGeneration(description);
    } catch (err) {
      console.error("Illustration generation failed:", err);
      const message = err instanceof Error ? err.message : String(err);
      useUIStore.getState().setIllustrationPrompt(`Error generating illustration: ${message}`);
    } finally {
      useUIStore.getState().setIsIllustrationLoading(false);
    }
  }, [performIllustrationGeneration]);

  const handleSuggestIllustrations = useCallback(async () => {
    const ui = useUIStore.getState();
    const reader = useReaderStore.getState();
    if (ui.isSuggesting) return;
    ui.setIsSuggesting(true);
    ui.setIllustrationSuggestions([]);
    ui.setSelectedSuggestions([]);
    try {
      const context = reader.words.slice(0, reader.currentIndex + 1).map(w => w.text).join(' ');
      const suggestions = await suggestIllustrations(context, ui.illustrations.map(i => i.prompt.split('\n')[0]));
      // Nothing is preselected: picking a few from the list is much less work
      // than unchecking most of a dozen.
      useUIStore.getState().setIllustrationSuggestions(suggestions);
    } catch (err) {
      console.error("Failed to suggest illustrations:", err);
    } finally {
      useUIStore.getState().setIsSuggesting(false);
    }
  }, []);

  // Bounded so a big batch doesn't trip Gemini rate limits.
  const ILLUSTRATION_CONCURRENCY = 4;

  const runPendingIllustration = useCallback(async (pending: PendingIllustration, context: string) => {
    const reader = useReaderStore.getState();
    try {
      const prompt = await generateIllustrationPrompt(pending.description, context);
      const base64Image = await generateIllustration(prompt);
      if (reader.currentBookId && storageProvider) {
        const record = await storageProvider.addIllustration(reader.currentBookId, prompt, base64Image, reader.currentIndex);
        useUIStore.getState().setIllustrations(prev => [record, ...prev]);
      }
      useUIStore.getState().setPendingIllustrations(prev => prev.filter(p => p.id !== pending.id));
    } catch (err) {
      console.error(`Illustration generation failed for "${pending.description}":`, err);
      const errorMessage = err instanceof Error ? err.message : String(err);
      useUIStore.getState().setPendingIllustrations(prev => prev.map(p => p.id === pending.id ? { ...p, error: true, errorMessage } : p));
    }
  }, [storageProvider]);

  const startIllustrationBatch = useCallback(async (descriptions: string[], context: string) => {
    if (descriptions.length === 0) return;
    const batch = descriptions.map((description, i) => ({ id: `${Date.now()}-${i}`, description }));
    useUIStore.getState().setPendingIllustrations(prev => [...prev, ...batch]);

    const queue = [...batch];
    await Promise.all(Array.from({ length: Math.min(ILLUSTRATION_CONCURRENCY, queue.length) }, async () => {
      for (let p = queue.shift(); p; p = queue.shift()) {
        await runPendingIllustration(p, context);
      }
    }));
  }, [runPendingIllustration]);

  const handleGenerateMultipleIllustrations = useCallback(async () => {
    const ui = useUIStore.getState();
    const reader = useReaderStore.getState();
    if (ui.selectedSuggestions.length === 0) return;
    const toGenerate = [...ui.selectedSuggestions];
    // Keep the ones that weren't picked, so a second pass doesn't need a new
    // round of suggestions.
    ui.setIllustrationSuggestions(prev => prev.filter(s => !toGenerate.includes(s)));
    ui.setSelectedSuggestions([]);

    const context = reader.words.slice(0, reader.currentIndex + 1).map(w => w.text).join(' ');
    await startIllustrationBatch(toGenerate, context);
  }, [startIllustrationBatch]);

  const handleGenerateMainCharacters = useCallback(async () => {
    const ui = useUIStore.getState();
    const reader = useReaderStore.getState();
    if (isFindingCharacters || ui.isSuggesting || ui.isIllustrationLoading) return;
    setIsFindingCharacters(true);
    try {
      const context = reader.words.slice(0, reader.currentIndex + 1).map(w => w.text).join(' ');
      const existingNames = [
        ...ui.illustrations.map(i => i.prompt.split('\n')[0]),
        ...ui.pendingIllustrations.map(p => p.description.split('\n')[0]),
      ];
      const characters = await suggestMainCharacters(context, existingNames);
      if (characters.length === 0) return;
      await startIllustrationBatch(characters, context);
    } catch (err) {
      console.error("Failed to generate main characters:", err);
      useUIStore.getState().setIllustrationPrompt(
        `Error finding main characters: ${err instanceof Error ? err.message : String(err)}`
      );
    } finally {
      setIsFindingCharacters(false);
    }
  }, [isFindingCharacters, startIllustrationBatch]);

  const handleRetryPendingIllustration = useCallback(async (id: string) => {
    const ui = useUIStore.getState();
    const reader = useReaderStore.getState();
    const pending = ui.pendingIllustrations.find(p => p.id === id);
    if (!pending || !pending.error) return;
    ui.setPendingIllustrations(prev => prev.map(p => p.id === id ? { ...p, error: false, errorMessage: undefined } : p));
    const context = reader.words.slice(0, reader.currentIndex + 1).map(w => w.text).join(' ');
    await runPendingIllustration(pending, context);
  }, [runPendingIllustration]);

  const handleSelectBook = useCallback(async (id: string) => {
    // A different book means a different conversation context.
    if (useReaderStore.getState().currentBookId !== id) {
      useUIStore.getState().clearAiExchanges();
      useUIStore.getState().setAiQuestion('');
    }
    useReaderStore.getState().setCurrentBookId(id);
    useSettingsStore.getState().setLastBookId(id);
    if (useSettingsStore.getState().autoLandscape) {
      if (!document.fullscreenElement) {
        document.documentElement.requestFullscreen().then(() => {
          if ((screen.orientation as any)?.lock) {
            (screen.orientation as any).lock('landscape').catch((e: any) => console.warn('Orientation lock failed', e));
          }
        }).catch(e => console.warn('Fullscreen failed via gesture', e));
      } else {
        if ((screen.orientation as any)?.lock) {
          (screen.orientation as any).lock('landscape').catch((e: any) => console.warn('Orientation lock failed', e));
        }
      }
    }
  }, []);

  const {
    handleUpdateBookTitle,
    handleUpdateBookFinishedDate,
    handleFileUpload,
    handleLoadDemoBook,
    handleDeleteBook,
    handleToggleArchive,
    refreshSessions,
    reconcileSessionsIfNeeded
  } = useLibrary(storageProvider, currentBookId, handleSelectBook, isLoading, lastBookId);

  useEffect(() => {
    if (isStatsOpen) {
      void reconcileSessionsIfNeeded();
    }
  }, [isStatsOpen, reconcileSessionsIfNeeded]);

  const handleRecomputeRealEnd = useCallback(async () => {
    const reader = useReaderStore.getState();
    if (!reader.currentBookId || !storageProvider || !geminiApiKey) return;
    setIsRecomputingEnd(true);
    try {
      const result = await analyzeRealEndOfBook(
        reader.currentBookId,
        reader.sections.map(s => s.label),
        reader.words,
        storageProvider
      );
      if (result !== null) {
        setRealEndIndex(result);
        setLibrary(await storageProvider.getAllBooks());
      }
    } catch (err) {
      console.error("Failed to recompute real end:", err);
    } finally {
      setIsRecomputingEnd(false);
    }
  }, [storageProvider, geminiApiKey, setRealEndIndex, setLibrary]);

  const handleClearFutureSessions = useCallback(async () => {
    const reader = useReaderStore.getState();
    if (!reader.currentBookId || !storageProvider) return;
    try {
      await storageProvider.clearFutureSessions(reader.currentBookId, reader.currentIndex);
      // The local record keeps the highest word it has seen, so it has to be
      // dropped here or it would restore the furthest mark we just cleared.
      forgetLocalProgress(reader.currentBookId);
      writeLocalProgress(reader.currentBookId, {
        wordIndex: reader.currentIndex,
        reachedAt: Date.now(),
        furthestWordIndex: reader.currentIndex,
        pendingSync: false,
      });
      setFurthestIndex(reader.currentIndex);
      await refreshSessions();
      setLibrary(await storageProvider.getAllBooks());
    } catch (err) {
      console.error("Failed to clear future sessions:", err);
    }
  }, [storageProvider, setFurthestIndex, refreshSessions, setLibrary]);

  const handleClearRecentSessions = useCallback(async () => {
    const reader = useReaderStore.getState();
    if (!reader.currentBookId || !storageProvider) return;
    try {
      await storageProvider.deleteRecentSessions(reader.currentBookId, 1);
      await refreshSessions();
      setLibrary(await storageProvider.getAllBooks());
    } catch (err) {
      console.error("Failed to clear recent sessions:", err);
    }
  }, [storageProvider, refreshSessions, setLibrary]);


  // Test Hook for Playwright
  useEffect(() => {
    (window as any).__loadMockWords = (mockWords: any[], mockSections?: any[], mockSessions?: any[]) => {
      isMockModeRef.current = true;
      if (mockWords === null) {
        // Special case: Simulate logged-in Library View with empty library
        setUser(u => u || (MOCK_USER as any));
        setStorageProvider(p => p || (MOCK_STORAGE as any));
        setLibrary([]);
        setCurrentBookId(null);
        setIsLoading(false);
        return;
      }

      // Pass formatting through as-is so specs can exercise any WordData
      // field; only the two positional flags have a legacy fallback.
      const processedWords = mockWords.map((w: any) => ({
        ...w,
        isParagraphStart: typeof w.isParagraphStart === 'boolean' ? w.isParagraphStart : (w.paragraphIndex === 0 && w.sentenceIndex === 0),
        isSentenceStart: typeof w.isSentenceStart === 'boolean' ? w.isSentenceStart : w.sentenceIndex === 0,
      }));

      setWords(processedWords);
      setSections(mockSections || [{ label: 'Mock Chapter', startIndex: 0 }]);
      if (mockSessions) setSessions(mockSessions);
      setCurrentIndex(0);
      setCurrentBookId('mock-book-id');
      lastLoadedBookIdRef.current = 'mock-book-id';
      handleSetIsPlaying(false);
      setUser((u: any) => u || (MOCK_USER as any));
      setStorageProvider((p: any) => p || (MOCK_STORAGE as any));
      (window as any).MOCK_STORAGE = MOCK_STORAGE;
      setIsLoading(false);
    };

    // Lets specs drive the illustration picker without calling Gemini.
    (window as any).__setIllustrationSuggestions = (suggestions: string[]) => {
      useUIStore.getState().setIllustrationSuggestions(suggestions);
      useUIStore.getState().setSelectedSuggestions([]);
    };

    (window as any).__setWpm = (newWpm: number) => {
      setWpm(newWpm);
    };

    // Lets specs pin timing-sensitive values (e.g. a chapter interlude long
    // enough to assert on) instead of racing the defaults.
    (window as any).__setRsvpSettings = (partial: Record<string, number>) => {
      setRsvpSettings(partial as any);
    };

    (window as any).__setMockSettings = () => {
      MOCK_STORAGE.updateSettings();
    };

    (window as any).__setLibrary = (mockBooks: BookRecord[]) => {
      isMockModeRef.current = true;
      const provider = { ...MOCK_STORAGE } as any;
      provider._setMockBooks(mockBooks);
      setUser(MOCK_USER as any);
      setStorageProvider(provider);
      setLibrary(mockBooks);
      setIsLoading(false);
      setCurrentBookId(null);
    };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);


  // Initialize Player
  useEffect(() => {
    if (storageProvider) {
      audioPlayerRef.current = new AudioBookPlayer(storageProvider, geminiApiKey);
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [storageProvider]);

  // Update API Keys
  useEffect(() => {
    if (audioPlayerRef.current) {
      audioPlayerRef.current.updateGeminiApiKey(geminiApiKey);
    }
  }, [geminiApiKey]);


  // --- Load Data ---
  useEffect(() => {
    if (!storageProvider) {
      setSettingsLoaded(false);
      return;
    }

    let cancelled = false;
    setSettingsLoaded(false);

    const init = async () => {
      // Keep loading true while fetching initial data
      try {
        const s = await storageProvider.getSettings();
        if (cancelled) return;
        if (s) {
          if (s.syncApiKey !== undefined) setSyncApiKey(s.syncApiKey);

          // Only load API key from Firestore if syncing is enabled
          if (s.syncApiKey !== false) {
            if (s.geminiApiKey) {
              setGeminiApiKey(s.geminiApiKey);
            }
          }
          if (s.theme) setTheme(s.theme as any);
          if (s.fontFamily) setFontFamily(normalizeFontFamily(s.fontFamily));
          if (s.ttsSpeed) setTtsSpeed(s.ttsSpeed);
          if (s.autoLandscape !== undefined) setAutoLandscape(s.autoLandscape);
          if (s.rsvp) {
            const currentRsvp = useSettingsStore.getState().rsvpSettings;
            setRsvpSettings(normalizeRsvpSettings({ ...currentRsvp, ...s.rsvp }));
          }
          if (s.readingMode) setReadingMode(s.readingMode);
          if (s.pacerUnit) setPacerUnit(s.pacerUnit);
          if (s.progressUnit) setProgressUnit(s.progressUnit);
          if (s.lastBookId !== undefined) setLastBookId(s.lastBookId);
          if (s.apiSyncToken) setApiSyncToken(s.apiSyncToken);

          if (s.onboardingCompleted) {
            setOnboardingCompleted(true);
          } else if (!useSettingsStore.getState().onboardingCompleted) {
            // Show onboarding if not completed and no API key set
            if (!s.geminiApiKey) {
              useUIStore.getState().setIsOnboardingOpen(true);
            }
          }
        } else if (!useSettingsStore.getState().onboardingCompleted) {
          // New user (no settings doc yet) and not marked as completed locally
          useUIStore.getState().setIsOnboardingOpen(true);
        }
        setSettingsLoaded(true);
      } catch (err) {
        console.error('Failed to load settings', err);
        // Leave settingsLoaded false so we never overwrite cloud settings with defaults.
      }
      if (!cancelled) setIsLoading(false);
    };
    init();
    return () => { cancelled = true; };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [storageProvider]);



  const onFileInputClick = (e: React.MouseEvent<HTMLInputElement>) => { (e.target as HTMLInputElement).value = ''; };

  const handleCloseBook = useCallback(async () => {
    console.log("[App] handleCloseBook called");
    audioPlayerRef.current?.stop();
    handleSetIsPlaying(false);

    const reader = useReaderStore.getState();
    const bookIdToSave = reader.currentBookId;
    const indexToSave = reader.currentIndex;

    // Reset UI state immediately (and revoke embedded EPUB blob URLs)
    reader.resetReader();
    lastLoadedBookIdRef.current = null;
    syncedBookWpmRef.current = null;
    syncedBookVanityRef.current = null;
    setLastBookId(null);

    // Persist progress in the background
    if (bookIdToSave && storageProvider && flushProgressRef.current) {
      flushProgressRef.current(bookIdToSave, indexToSave)
        .then(async () => {
          setLibrary(await storageProvider.getAllBooks());
        })
        .catch(err => console.error("[App] Failed to update progress during close:", err));
    }

    if (document.fullscreenElement) {
      document.exitFullscreen().catch(() => { });
    }
    if ((screen.orientation as any)?.unlock) {
      (screen.orientation as any).unlock();
    }
  }, [handleSetIsPlaying, setLastBookId, storageProvider, setLibrary]);

  const handleProcessBook = useCallback(async (bookRecord: BookRecord) => {
    if (!storageProvider) return;
    const t0 = performance.now();
    try {
      // Load illustrations in the background so they never block opening a book.
      storageProvider.getIllustrations(bookRecord.id)
        .then(illusts => {
          if (currentBookIdRef.current === bookRecord.id) {
            useUIStore.getState().setIllustrations(illusts);
          }
        })
        .catch(err => console.error("[App] Failed to load illustrations:", err));

      // Parse the book locally without blocking on Firestore network calls.
      const result = await processBook(bookRecord, storageProvider);

      const recorded = {
        wordIndex: result.wordIndex,
        reachedAt: bookRecord.progress.lastReadAt || 0,
        furthestWordIndex: bookRecord.progress.furthestWordIndex ?? bookRecord.progress.wordIndex ?? 0,
      };
      const local = readLocalProgress(bookRecord.id);
      const { position: initialStart, source: initialSource } = mergeProgress(local, recorded);
      // Persist the restored position with its *original* reachedAt BEFORE
      // arming useProgressSync (loadedBookIdRef). Otherwise useProgressSync
      // sees saved.wordIndex !== currentIndex, mistakes the restored cache
      // position for fresh reading, stamps it with Date.now(), and overwrites
      // a newer position from another device when resolveStartPosition lands.
      writeLocalProgress(bookRecord.id, {
        ...initialStart,
        pendingSync: initialSource === 'local' && (local?.pendingSync ?? false),
      });
      const initialWpm = result.wpm;
      const targetVanityRatio = bookRecord.settings.vanityWpmRatio ?? DEFAULT_RSVP_SETTINGS.vanityWpmRatio;

      let targetWpm = Math.round(initialWpm);
      // Sanity check to recover from corrupted data
      if (targetWpm > 1200 || targetWpm < 100) {
        targetWpm = 300;
      }
      if (targetWpm !== initialWpm) {
        storageProvider.updateBookWpm(bookRecord.id, targetWpm).catch(e => console.error("Failed to recover WPM:", e));
      }

      // Revoke any previous book's embedded image blob URLs on direct switch.
      revokeWordBlobUrls(useReaderStore.getState().words);

      // Record hydrated per-book values before updating stores so the persist
      // effects don't echo cached values over newer remote settings.
      syncedBookWpmRef.current = { bookId: bookRecord.id, value: targetWpm };
      syncedBookVanityRef.current = { bookId: bookRecord.id, value: targetVanityRatio };

      lastLoadedBookIdRef.current = bookRecord.id;
      setBookTitle(result.title);
      setWords(result.words);
      setSections(result.sections);
      setCurrentIndex(initialStart.wordIndex);
      setWpm(targetWpm);
      setRsvpSettings({ vanityWpmRatio: targetVanityRatio });
      setRealEndIndex(result.realEndIndex);
      setFurthestIndex(initialStart.furthestWordIndex);

      const openMs = Math.round(performance.now() - t0);
      console.log(`[Startup] handleProcessBook("${result.title}"): ${openMs}ms (${result.words.length} words)`);
      storageProvider.recordStartupTiming?.({
        event: 'handleProcessBook',
        durationMs: openMs,
        meta: {
          bookId: bookRecord.id,
          bookTitle: result.title,
          wordCount: result.words.length,
        },
      });

      // Reconcile latest cloud progress and book settings in the background so
      // LTE/VPN latency never stalls opening the book.
      const tRemoteStart = performance.now();
      void resolveStartPosition(storageProvider, bookRecord.id, recorded)
        .then(remoteStart => {
          const remoteMs = Math.round(performance.now() - tRemoteStart);
          let caughtUp = false;
          if (currentBookIdRef.current === bookRecord.id) {
            const liveState = useReaderStore.getState();
            if (liveState.furthestIndex === null || remoteStart.furthestWordIndex > liveState.furthestIndex) {
              setFurthestIndex(remoteStart.furthestWordIndex);
            }
            if (!liveState.isPlaying && remoteStart.reachedAt > initialStart.reachedAt && remoteStart.wordIndex !== liveState.currentIndex) {
              caughtUp = true;
              console.log(`[Startup] Caught up to newer remote position: ${liveState.currentIndex} -> ${remoteStart.wordIndex}`);
              setCurrentIndex(remoteStart.wordIndex);
            }
          }
          storageProvider.recordStartupTiming?.({
            event: 'resolveStartPosition',
            durationMs: remoteMs,
            meta: {
              bookId: bookRecord.id,
              caughtUp,
              fromIndex: initialStart.wordIndex,
              toIndex: remoteStart.wordIndex,
              furthest: remoteStart.furthestWordIndex,
            },
          });
        })
        .catch(err => console.warn("[App] Background progress sync failed:", err));

      void storageProvider.getBookSettings(bookRecord.id)
        .then(freshSettings => {
          if (currentBookIdRef.current !== bookRecord.id || !freshSettings) return;
          if (freshSettings.wpm && freshSettings.wpm >= 100 && freshSettings.wpm <= 1200) {
            const nextWpm = Math.round(freshSettings.wpm);
            const liveWpm = useSettingsStore.getState().wpm;
            if (syncedBookWpmRef.current?.bookId === bookRecord.id && liveWpm === syncedBookWpmRef.current.value) {
              syncedBookWpmRef.current = { bookId: bookRecord.id, value: nextWpm };
              setWpm(nextWpm);
            }
          }
          if (freshSettings.vanityWpmRatio !== undefined) {
            const nextVanity = freshSettings.vanityWpmRatio;
            const liveVanity = useSettingsStore.getState().rsvpSettings.vanityWpmRatio;
            if (syncedBookVanityRef.current?.bookId === bookRecord.id && liveVanity === syncedBookVanityRef.current.value) {
              syncedBookVanityRef.current = { bookId: bookRecord.id, value: nextVanity };
              setRsvpSettings({ vanityWpmRatio: nextVanity });
            }
          }
        })
        .catch(err => console.warn("[App] Background book settings sync failed:", err));

      if (result.realEndQuote) {
        setLibrary(prev => prev.map(b => b.id === bookRecord.id ? { ...b, analysis: { ...b.analysis, realEndQuote: result.realEndQuote } } : b));
      }

      // Background AI analysis if real end is unknown
      if (result.realEndIndex === null && geminiApiKey) {
        analyzeRealEndOfBook(
          bookRecord.id,
          result.sections.map(s => s.label),
          result.words,
          storageProvider
        ).then(newIndex => {
          if (newIndex !== null && currentBookIdRef.current === bookRecord.id) {
            setRealEndIndex(newIndex);
            setLibrary(prev => prev.map(b => b.id === bookRecord.id ? {
              ...b,
              analysis: { ...b.analysis, realEndIndex: newIndex }
            } : b));
          }
        }).catch((err: any) => {
          console.error("[App] Background real end detection failed:", err);
        });
      }
      setIsLoading(false);
    } catch (e: any) {
      console.error("Book processing failed", e);
      setCurrentBookId(null);
      setIsLoading(false);
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [storageProvider, geminiApiKey]);

  useEffect(() => {
    if (currentBookId && currentBookId !== 'mock-book-id' && storageProvider) {
      if (currentBookId === lastLoadedBookIdRef.current) {
        // Book already loaded, don't re-process to avoid resetting currentIndex
        return;
      }
      setIsLoading(true);
      const record = library.find(b => b.id === currentBookId);
      if (record) handleProcessBook(record).then(() => setIsLoading(false));
      else storageProvider.getBook(currentBookId).then((f: any) => {
        if (f) handleProcessBook(f).then(() => setIsLoading(false));
        else { setCurrentBookId(null); setIsLoading(false); }
      }).catch((err: any) => {
        console.error("Failed to fetch book", err);
        setCurrentBookId(null);
        setIsLoading(false);
      });
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentBookId, handleProcessBook, storageProvider]);




  if (user === undefined || (storageProvider && (isLoading || isLoadingLibrary))) {
    return (
      <div className={`flex flex-col items-center justify-center min-h-dvh ${theme === 'bedtime' ? 'bg-black text-stone-400' : 'bg-white dark:bg-zinc-900 text-zinc-900 dark:text-zinc-100'}`}>
        <div className="animate-pulse flex flex-col items-center">
          <BookOpen size={48} className="mb-4 opacity-20" />
          <p className="text-sm font-light opacity-50 tracking-widest uppercase">Loading</p>
        </div>
      </div>
    );
  }

  if (user === null || !storageProvider) {
    return (
      <div className={`min-h-dvh flex flex-col ${theme === 'bedtime' ? 'bg-black text-stone-400' : 'bg-white dark:bg-zinc-900 text-zinc-900 dark:text-zinc-100'}`}>
        <div className="flex flex-col items-center justify-center pt-24 pb-12 px-6">
          <h1 className="text-5xl font-light mb-8">Speed Reader</h1>
          <p className="mb-12 opacity-70 text-lg">Please sign in to access your library.</p>
          <div className="flex flex-col gap-4 w-full max-w-sm">
            <button
              onClick={handleSignIn}
              className="flex items-center justify-center gap-3 px-8 py-4 text-base font-medium bg-zinc-900 dark:bg-zinc-100 text-white dark:text-zinc-900 rounded-xl hover:opacity-90 transition-opacity shadow-lg"
            >
              <LogIn size={24} />
              Sign In with Google
            </button>
          </div>
        </div>

        <div className="border-t border-zinc-100 dark:border-zinc-800 pt-24">
          <AboutContent onSignIn={handleSignIn} />
        </div>
      </div>
    );
  }

  if (showAbout) {
    return <AboutView onBack={() => setShowAbout(false)} theme={theme} />;
  }

  return (
    <>
      <ReaderEffects
        storageProvider={storageProvider}
        loadedBookIdRef={lastLoadedBookIdRef}
        flushProgressRef={flushProgressRef}
        audioPlayerRef={audioPlayerRef}
      />

      <AppModals
        user={user}
        handleSignIn={handleSignIn}
        handleSignOut={handleSignOut}
        storageProvider={storageProvider}
        handleAskAi={handleAskAi}
        isAiLoading={isAiLoading}
        isIllustrationLoading={isIllustrationLoading}
        handleGenerateIllustration={handleGenerateIllustration}
        isSuggesting={isSuggesting}
        handleSuggestIllustrations={handleSuggestIllustrations}
        handleGenerateMainCharacters={handleGenerateMainCharacters}
        isFindingCharacters={isFindingCharacters}
        handleGenerateMultipleIllustrations={handleGenerateMultipleIllustrations}
        handleRetryPendingIllustration={handleRetryPendingIllustration}
        handleUpdateBookFinishedDate={handleUpdateBookFinishedDate}
        handleUpdateBookTitle={handleUpdateBookTitle}
        handleRecomputeRealEnd={handleRecomputeRealEnd}
        isRecomputingEnd={isRecomputingEnd}
        onClearFutureSessions={handleClearFutureSessions}
        onClearRecentSessions={handleClearRecentSessions}
      />

      <AuthenticatedApp
        fileInputRef={fileInputRef}
        onFileInputClick={onFileInputClick}
        handleSelectBook={handleSelectBook}
        handleToggleArchive={handleToggleArchive}
        handleDeleteBook={handleDeleteBook}
        handleFileUpload={handleFileUpload}
        handleLoadDemoBook={handleLoadDemoBook}
        handleCloseBook={handleCloseBook}
        navigate={navigate}
        setShowAbout={setShowAbout}
        storageProvider={storageProvider}
        audioPlayerRef={audioPlayerRef}
        handleSetIsPlaying={handleSetIsPlaying}
      />

      {import.meta.env.DEV && TtsDebug && isTtsDebugOpen && (
        <Suspense fallback={null}>
          <TtsDebug
            isOpen={isTtsDebugOpen}
            onClose={() => setIsTtsDebugOpen(false)}
            defaultSpeed={ttsSpeed}
          />
        </Suspense>
      )}

      <ConsoleLogger storageProvider={storageProvider} />

      {hasOpenedRecordings && (
        <Suspense fallback={null}>
          <VideoRecorderModal user={user} storageProvider={storageProvider} />
        </Suspense>
      )}
    </>
  );
}

export default App;
