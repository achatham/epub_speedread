import { useEffect, type MutableRefObject } from 'react';
import type { FirestoreStorage } from '../utils/storage';
import type { AudioBookPlayer } from '../utils/AudioBookPlayer';
import { useReadingSession } from '../hooks/useReadingSession';
import { useProgressSync } from '../hooks/useProgressSync';
import { usePlayback } from '../hooks/usePlayback';
import { useDeviceLogic } from '../hooks/useDeviceLogic';
import { useReaderStore } from '../stores/useReaderStore';

interface ReaderEffectsProps {
  storageProvider: FirestoreStorage | null;
  loadedBookIdRef: MutableRefObject<string | null>;
  flushProgressRef: MutableRefObject<((bookId: string, index: number) => Promise<void>) | null>;
  audioPlayerRef: MutableRefObject<AudioBookPlayer | null>;
}

/**
 * Zero-UI leaf component that hosts all per-word reactive effects (playback
 * timer, reading-session accounting, progress syncing, and PWA update guard)
 * so advancing currentIndex never re-renders App, AppModals, AuthenticatedApp,
 * or VideoRecorderModal.
 */
export function ReaderEffects({
  storageProvider,
  loadedBookIdRef,
  flushProgressRef,
  audioPlayerRef,
}: ReaderEffectsProps) {
  useReadingSession(storageProvider);
  const { flushProgress } = useProgressSync(storageProvider, loadedBookIdRef);
  usePlayback(audioPlayerRef);

  const isPlaying = useReaderStore(s => s.isPlaying);
  const isReadingAloud = useReaderStore(s => s.isReadingAloud);
  const isSynthesizing = useReaderStore(s => s.isSynthesizing);
  useDeviceLogic({ isPlaying, isReadingAloud, isSynthesizing });

  useEffect(() => {
    flushProgressRef.current = flushProgress;
    return () => {
      flushProgressRef.current = null;
    };
  }, [flushProgress, flushProgressRef]);

  return null;
}
