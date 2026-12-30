import { useState, useCallback, useRef, useEffect } from 'react';
import { calculateNavigationTarget, type NavigationType } from '../utils/navigation';
import { getResumeIndex } from '../utils/playback';
import { calculateRsvpInterval } from '../utils/text-processing';
import { buildPhraseChunks, findVisualLineIndex } from '../utils/reading-modes';
import { AudioBookPlayer } from '../utils/AudioBookPlayer';
import { useReaderStore } from '../stores/useReaderStore';
import { useSettingsStore } from '../stores/useSettingsStore';
import { isTelemetryRecording, recordPlaybackTick } from '../utils/recording-telemetry';

const EMPTY_LINES: { start: number; end: number }[] = [];

// Shared across usePlaybackControls (in App) and usePlayback (in ReaderEffects)
// so stopping playback always releases the same sentinel and pending requests
// that settle after stop are released immediately.
let activeWakeLock: WakeLockSentinel | null = null;
let wakeLockGeneration = 0;

function releaseWakeLock() {
    wakeLockGeneration++;
    if (activeWakeLock) {
        activeWakeLock.release().catch(() => { /* ignore */ });
        activeWakeLock = null;
    }
}

export function usePlaybackControls(audioPlayerRef: React.MutableRefObject<AudioBookPlayer | null>) {
    const handleSetIsPlaying = useCallback((playing: boolean) => {
        const reader = useReaderStore.getState();
        const settings = useSettingsStore.getState();

        if (playing && !reader.isPlaying) {
            // A word the reader picked by hand is where they want to start, so
            // it is exempt from the rewind-for-context that a resume gets.
            // Spotlight mode keeps the full page visible, so starting in place
            // avoids a jarring jump back to the previous page.
            const nextIndex = reader.pickedIndex === reader.currentIndex || settings.readingMode === 'spotlight'
                ? reader.currentIndex
                : getResumeIndex(reader.currentIndex, reader.words, reader.sections, reader.isChapterBreak);
            reader.setPickedIndex(null);
            if (reader.isChapterBreak) reader.setIsChapterBreak(false);

            reader.setCurrentIndex(nextIndex);

            if (reader.isReadingAloud && audioPlayerRef.current) {
                audioPlayerRef.current.stop();
                reader.setIsReadingAloud(false);
            }

            // Attempt immediate trigger for Wake Lock and Fullscreen
            if ('wakeLock' in navigator) {
                const gen = ++wakeLockGeneration;
                navigator.wakeLock.request('screen').then(lock => {
                    if (gen !== wakeLockGeneration || !useReaderStore.getState().isPlaying) {
                        lock.release().catch(() => { /* ignore */ });
                        return;
                    }
                    activeWakeLock = lock;
                    console.log('Wake Lock acquired via gesture');
                }).catch(e => console.warn('Wake Lock failed via gesture', e));
            }
            const shouldLockLandscape = settings.autoLandscape && settings.readingMode !== 'spotlight';
            if (!document.fullscreenElement) {
                document.documentElement.requestFullscreen().then(() => {
                    if (shouldLockLandscape && (screen.orientation as any)?.lock) {
                        (screen.orientation as any).lock('landscape').catch((e: any) => console.warn('Orientation lock failed', e));
                    }
                }).catch(e => console.warn('Fullscreen failed via gesture', e));
            } else {
                if (shouldLockLandscape && (screen.orientation as any)?.lock) {
                    (screen.orientation as any).lock('landscape').catch((e: any) => console.warn('Orientation lock failed', e));
                }
            }
        } else if (!playing && reader.isPlaying) {
            reader.setIsHoldPaused(false);
            releaseWakeLock();
        }
        reader.setIsPlaying(playing);
    }, [audioPlayerRef]);

    const navigate = useCallback((type: NavigationType) => {
        const reader = useReaderStore.getState();
        reader.setIsChapterBreak(false);
        reader.setCurrentIndex(calculateNavigationTarget(reader.currentIndex, reader.words, reader.sections, type));
    }, []);

    return { handleSetIsPlaying, navigate };
}

export function usePlayback(audioPlayerRef: React.MutableRefObject<AudioBookPlayer | null>) {
    const words = useReaderStore(s => s.words);
    const sections = useReaderStore(s => s.sections);
    const currentIndex = useReaderStore(s => s.isPlaying ? s.currentIndex : -1);
    const isPlaying = useReaderStore(s => s.isPlaying);
    const isHoldPaused = useReaderStore(s => s.isHoldPaused);
    const isChapterBreak = useReaderStore(s => s.isChapterBreak);
    const setCurrentIndex = useReaderStore(s => s.setCurrentIndex);
    const setIsChapterBreak = useReaderStore(s => s.setIsChapterBreak);
    const setIsPlaying = useReaderStore(s => s.setIsPlaying);

    const wpm = useSettingsStore(s => s.wpm);
    const rsvpSettings = useSettingsStore(s => s.rsvpSettings);
    const readingMode = useSettingsStore(s => s.readingMode);
    const pacerUnit = useSettingsStore(s => s.pacerUnit);

    const pageLines = useReaderStore(s =>
        s.isPlaying && readingMode === 'spotlight' && pacerUnit !== 'word'
            ? s.pageLines
            : EMPTY_LINES
    );

    const [playbackStartTime, setPlaybackStartTime] = useState<number | null>(null);

    const rotationTriggerRef = useRef(0);
    const lastRotationTimeRef = useRef(0);
    const wakeLockRef = useRef<WakeLockSentinel | null>(null);
    const timerRef = useRef<number | null>(null);
    const unitTimerRef = useRef<{
        index: number;
        isChapterBreak: boolean;
        wpm: number;
        readingMode: string;
        pacerUnit: string;
        startedAt: number;
    } | null>(null);

    const setRotationTrigger = useCallback((val: number) => { rotationTriggerRef.current = val; }, []);
    const setLastRotationTime = useCallback((val: number) => { lastRotationTimeRef.current = val; }, []);

    const { handleSetIsPlaying: baseHandleSetIsPlaying, navigate } = usePlaybackControls(audioPlayerRef);

    const handleSetIsPlaying = useCallback((playing: boolean) => {
        const wasPlaying = useReaderStore.getState().isPlaying;
        if (playing && !wasPlaying) {
            setPlaybackStartTime(Date.now());
        } else if (!playing && wasPlaying) {
            setPlaybackStartTime(null);
            wakeLockRef.current = null;
        }
        baseHandleSetIsPlaying(playing);
    }, [baseHandleSetIsPlaying]);

    useEffect(() => {
        if (!isPlaying) {
            setPlaybackStartTime(null);
            releaseWakeLock();
        }
    }, [isPlaying]);

    useEffect(() => () => {
        releaseWakeLock();
    }, []);

    const nextWord = useCallback(() => {
        setCurrentIndex((prev: number) => {
            if (prev >= words.length - 1) { setIsPlaying(false); return prev; }
            return prev + 1;
        });
    }, [words.length, setCurrentIndex, setIsPlaying]);

    // The WPM-ramp baseline. It is set when playback starts/resumes and cleared
    // only on a full stop (handleSetIsPlaying(false)). A momentary hold-pause
    // must NOT reset it — otherwise the ramp restarts from half-speed every time
    // the reader briefly holds the screen, which reads as "it keeps slowing
    // down" on resume.
    useEffect(() => {
        if (isPlaying && !isHoldPaused && !playbackStartTime) {
            setPlaybackStartTime(Date.now());
        }
    }, [isHoldPaused, isPlaying, playbackStartTime]);

    // Main RSVP / Spotlight Timer loop
    useEffect(() => {
        if (!isPlaying || isHoldPaused || !playbackStartTime || words.length === 0 || currentIndex < 0) {
            unitTimerRef.current = null;
            return;
        }

        const timeSinceRotation = Date.now() - lastRotationTimeRef.current;
        if (timeSinceRotation < rsvpSettings.orientationDelay) {
            return;
        }

        const now = Date.now();
        const prevUnitTimer = unitTimerRef.current;
        const isSameUnit = prevUnitTimer !== null
            && prevUnitTimer.index === currentIndex
            && prevUnitTimer.isChapterBreak === isChapterBreak
            && prevUnitTimer.wpm === wpm
            && prevUnitTimer.readingMode === readingMode
            && prevUnitTimer.pacerUnit === pacerUnit;
        const unitStartedAt = isSameUnit ? prevUnitTimer.startedAt : now;
        if (!isSameUnit) {
            unitTimerRef.current = {
                index: currentIndex,
                isChapterBreak,
                wpm,
                readingMode,
                pacerUnit,
                startedAt: unitStartedAt,
            };
        }

        const isSpotlight = readingMode === 'spotlight';
        let interval: number;
        let callback: () => void;
        let effectiveWpmForTick = isSpotlight ? wpm : wpm * rsvpSettings.vanityWpmRatio;

        if (isChapterBreak) {
            interval = rsvpSettings.chapterBreakDelay;
            callback = () => setIsChapterBreak(false);
        } else {
            let effectiveWpm = isSpotlight ? wpm : wpm * rsvpSettings.vanityWpmRatio;

            if (!isSpotlight && playbackStartTime && rsvpSettings.wpmRampDuration > 0) {
                const elapsed = Date.now() - playbackStartTime;
                if (elapsed < rsvpSettings.wpmRampDuration) {
                    const progress = elapsed / rsvpSettings.wpmRampDuration;
                    effectiveWpm = (wpm * rsvpSettings.vanityWpmRatio) * (0.5 + 0.5 * progress);
                }
            }
            effectiveWpmForTick = effectiveWpm;

            const wordIntervalAt = (idx: number) => {
                const item = words[idx];
                if (item?.isImage) {
                    const captionWords = item.imageCaption
                        ? item.imageCaption.split(/\s+/).filter(Boolean).length
                        : 0;
                    const captionTime = captionWords > 0 ? (captionWords * 60000) / Math.max(60, effectiveWpm) : 0;
                    return Math.max(2000, rsvpSettings.chapterBreakDelay) + captionTime;
                }
                if (isSpotlight) {
                    return 60000 / Math.max(1, effectiveWpm);
                }
                const isParagraphEnd = idx < words.length - 1
                    && words[idx + 1]?.isParagraphStart === true;
                return calculateRsvpInterval(item?.text || '', effectiveWpm, rsvpSettings, isParagraphEnd);
            };

            const stepUnits = isSpotlight && pageLines.length > 0
                ? (pacerUnit === 'line'
                    ? pageLines
                    : pacerUnit === 'phrase'
                        ? buildPhraseChunks(words, pageLines)
                        : [])
                : [];
            const activeUnitIdx = stepUnits.length > 0 ? findVisualLineIndex(stepUnits, currentIndex) : -1;
            const activeUnit = activeUnitIdx >= 0 ? stepUnits[activeUnitIdx] : null;
            const canStepByUnit = activeUnit !== null
                && currentIndex >= activeUnit.start
                && currentIndex <= activeUnit.end;

            if (canStepByUnit && activeUnit) {
                // Hold the active line or 2–3 word phrase for the summed reading time
                // of its remaining words so pacing matches the selected WPM.
                let unitTotal = 0;
                for (let i = currentIndex; i <= activeUnit.end; i++) {
                    unitTotal += wordIntervalAt(i);
                }
                interval = unitTotal;
                const nextIdx = activeUnit.end + 1;
                if (nextIdx >= words.length) {
                    callback = () => setIsPlaying(false);
                } else if (sections.some(s => s.startIndex === nextIdx)) {
                    callback = () => {
                        setCurrentIndex(nextIdx);
                        setIsChapterBreak(true);
                    };
                } else {
                    callback = () => setCurrentIndex(nextIdx);
                }
            } else {
                interval = wordIntervalAt(currentIndex);
                if (sections.some(s => s.startIndex === currentIndex + 1)) {
                    callback = () => {
                        setCurrentIndex((prev: number) => prev + 1);
                        setIsChapterBreak(true);
                    };
                } else {
                    callback = nextWord;
                }
            }
        }

        if (isTelemetryRecording()) {
            const scheduledAt = performance.now();
            const tickWordText = words[currentIndex]?.text || '';
            const scheduledMs = interval;
            const tickIndex = currentIndex;
            const tickChapterBreak = isChapterBreak;
            const originalCallback = callback;
            callback = () => {
                recordPlaybackTick({
                    wordIndex: tickIndex,
                    wordText: tickWordText,
                    readingMode,
                    pacerUnit,
                    scheduledMs,
                    actualMs: performance.now() - scheduledAt,
                    isChapterBreak: tickChapterBreak,
                    wpm,
                    effectiveWpm: effectiveWpmForTick,
                });
                originalCallback();
            };
        }

        const elapsedOnUnit = isSameUnit ? Math.max(0, now - unitStartedAt) : 0;
        const delay = Math.max(0, interval - elapsedOnUnit);
        timerRef.current = window.setTimeout(callback, delay);
        return () => {
            if (timerRef.current) clearTimeout(timerRef.current);
        };
    }, [isPlaying, isHoldPaused, wpm, words, currentIndex, nextWord, sections, isChapterBreak, rsvpSettings, playbackStartTime, readingMode, pacerUnit, pageLines, setCurrentIndex, setIsChapterBreak, setIsPlaying]);

    return {
        handleSetIsPlaying,
        setRotationTrigger,
        setLastRotationTime,
        navigate,
        wakeLockRef
    };
}

