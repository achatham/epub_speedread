import { useEffect, useRef } from 'react';
import type { FirestoreStorage, UserSettings } from '../utils/storage';
import { useSettingsStore } from '../stores/useSettingsStore';

export function useSettingsSync(
    storageProvider: FirestoreStorage | null,
    onboardingCompleted: boolean,
    settingsLoaded: boolean
) {
    const ttsSpeed = useSettingsStore(s => s.ttsSpeed);
    const autoLandscape = useSettingsStore(s => s.autoLandscape);
    const theme = useSettingsStore(s => s.theme);
    const fontFamily = useSettingsStore(s => s.fontFamily);
    const syncApiKey = useSettingsStore(s => s.syncApiKey);
    const geminiApiKey = useSettingsStore(s => s.geminiApiKey);
    const rsvpSettings = useSettingsStore(s => s.rsvpSettings);
    const readingMode = useSettingsStore(s => s.readingMode);
    const pacerUnit = useSettingsStore(s => s.pacerUnit);
    const progressUnit = useSettingsStore(s => s.progressUnit);
    const lastBookId = useSettingsStore(s => s.lastBookId);

    const skipNextSyncRef = useRef(true);

    // Apply theme class to document
    useEffect(() => {
        const mediaQuery =
            theme === 'system' && typeof window !== 'undefined' && window.matchMedia
                ? window.matchMedia('(prefers-color-scheme: dark)')
                : null;

        const applyTheme = () => {
            const dark = theme === 'dark' || theme === 'bedtime' || (theme === 'system' && !!mediaQuery?.matches);
            document.documentElement.classList.toggle('dark', dark);
            // Keep the PWA status bar (Android colors it from theme-color) in
            // sync with the active theme; e-ink devices use pure black/white.
            const eink = document.documentElement.classList.contains('eink');
            const color = !dark ? '#ffffff'
                : (theme === 'bedtime' || eink) ? '#000000'
                : '#18181b';
            document.querySelector('meta[name="theme-color"]')?.setAttribute('content', color);
        };

        applyTheme();
        if (!mediaQuery) return;
        mediaQuery.addEventListener('change', applyTheme);
        return () => mediaQuery.removeEventListener('change', applyTheme);
    }, [theme]);

    // Reset skip guard whenever storageProvider changes or hydration isn't complete
    useEffect(() => {
        if (!storageProvider || !settingsLoaded) {
            skipNextSyncRef.current = true;
        }
    }, [storageProvider, settingsLoaded]);

    // Auto-save Settings to Firestore
    useEffect(() => {
        if (!storageProvider || !settingsLoaded) return;
        if (skipNextSyncRef.current) {
            skipNextSyncRef.current = false;
            return;
        }
        const timer = setTimeout(() => {
            const payload: Partial<UserSettings> = {
                ttsSpeed,
                autoLandscape,
                theme,
                fontFamily,
                syncApiKey,
                geminiApiKey: syncApiKey ? geminiApiKey : '',
                rsvp: rsvpSettings,
                onboardingCompleted,
                readingMode,
                pacerUnit,
                progressUnit,
                ...(lastBookId !== undefined ? { lastBookId } : {}),
            };
            storageProvider.updateSettings(payload);
        }, 1000);
        return () => clearTimeout(timer);
    }, [ttsSpeed, autoLandscape, theme, fontFamily, syncApiKey, geminiApiKey, rsvpSettings, storageProvider, settingsLoaded, onboardingCompleted, readingMode, pacerUnit, lastBookId, progressUnit]);
}
