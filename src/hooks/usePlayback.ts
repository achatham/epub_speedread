import { useState, useCallback, useRef, useEffect } from 'react';
import { calculateNavigationTarget, type NavigationType } from '../utils/navigation';
import { getResumeIndex } from '../utils/playback';
import { calculateRsvpInterval } from '../utils/text-processing';
import { buildPhraseChunks, findVisualLineIndex } from '../utils/reading-modes';
import { AudioBookPlayer } from '../utils/AudioBookPlayer';
import { useReaderStore } from '../stores/useReaderStore';
import { useSettingsStore } from '../stores/useSettingsStore';
import { isTelemetryRecording, recordPlaybackTick } from '../utils/recording-telemetry';

export function usePlayback(audioPlayerRef: React.MutableRefObject<AudioBookPlayer | null>) {
    const { 
        words, sections, currentIndex, setCurrentIndex, 
        isPlaying, setIsPlaying, 
        isHoldPaused, setIsHoldPaused, 
        isChapterBreak, setIsChapterBreak,
        isReadingAloud, setIsReadingAloud,
        pickedIndex, setPickedIndex,
        pageLines
    } = useReaderStore();
    
    const { wpm, rsvpSettings, autoLandscape, readingMode, pacerUnit } = useSettingsStore();

    const [playbackStartTime, setPlaybackStartTime] = useState<number | null>(null);

    const rotationTriggerRef = useRef(0);
    const lastRotationTimeRef = useRef(0);
    const wakeLockRef = useRef<WakeLockSentinel | null>(null);
    const timerRef = useRef<number | null>(null);

    // Expose these as simple state equivalents to components above to allow
    // rotation/hold pause handling in App
    const setRotationTrigger = useCallback((val: number) => { rotationTriggerRef.current = val; }, []);
    const setLastRotationTime = useCallback((val: number) => { lastRotationTimeRef.current = val; }, []);

    const handleSetIsPlaying = useCallback((playing: boolean) => {
        if (playing && !isPlaying) {
            setPlaybackStartTime(Date.now());

            // A word the reader picked by hand is where they want to start, so
            // it is exempt from the rewind-for-context that a resume gets.
            // Spotlight mode keeps the full page visible, so starting in place
            // avoids a jarring jump back to the previous page.
            const nextIndex = pickedIndex === currentIndex || readingMode === 'spotlight'
                ? currentIndex
                : getResumeIndex(currentIndex, words, sections, isChapterBreak);
            setPickedIndex(null);
            if (isChapterBreak) setIsChapterBreak(false);

            setCurrentIndex(nextIndex);

            if (isReadingAloud && audioPlayerRef.current) {
                audioPlayerRef.current.stop();
                setIsReadingAloud(false);
            }

            // Attempt immediate trigger for Wake Lock and Fullscreen
            if ('wakeLock' in navigator) {
                navigator.wakeLock.request('screen').then(lock => {
                    wakeLockRef.current = lock;
                    console.log('Wake Lock acquired via gesture');
                }).catch(e => console.warn('Wake Lock failed via gesture', e));
            }
            const shouldLockLandscape = autoLandscape && readingMode !== 'spotlight';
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
        } else if (!playing && isPlaying) {
            setPlaybackStartTime(null);
            setIsHoldPaused(false);
            if (wakeLockRef.current) {
                wakeLockRef.current.release();
                wakeLockRef.current = null;
            }
        }
        setIsPlaying(playing);
    }, [isPlaying, currentIndex, words, sections, isChapterBreak, isReadingAloud, autoLandscape, readingMode, pickedIndex, setPickedIndex, setIsReadingAloud, setCurrentIndex, audioPlayerRef, setIsChapterBreak, setIsHoldPaused, setIsPlaying]);

    const navigate = useCallback((type: NavigationType) => {
        setIsChapterBreak(false);
        setCurrentIndex(calculateNavigationTarget(currentIndex, words, sections, type));
    }, [currentIndex, words, sections, setCurrentIndex, setIsChapterBreak]);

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
        if (isPlaying && !isHoldPaused && playbackStartTime && words.length > 0) {
            const timeSinceRotation = Date.now() - lastRotationTimeRef.current;
            if (timeSinceRotation < rsvpSettings.orientationDelay) {
                return;
            }

            let interval: number;
            let callback: () => void;
            let effectiveWpmForTick = wpm * rsvpSettings.vanityWpmRatio;

            if (isChapterBreak) {
                interval = rsvpSettings.chapterBreakDelay;
                callback = () => setIsChapterBreak(false);
            } else {
                let effectiveWpm = wpm * rsvpSettings.vanityWpmRatio;

                if (playbackStartTime && rsvpSettings.wpmRampDuration > 0) {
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
                    const isParagraphEnd = idx < words.length - 1
                        && words[idx + 1]?.isParagraphStart === true;
                    return calculateRsvpInterval(item?.text || '', effectiveWpm, rsvpSettings, isParagraphEnd);
                };

                const stepUnits = readingMode === 'spotlight' && pageLines.length > 0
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
                    // of its remaining words so the reader's eyes sweep naturally across it.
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

            timerRef.current = window.setTimeout(callback, interval);
        }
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

