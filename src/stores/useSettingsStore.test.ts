import { describe, it, expect } from 'vitest';
import { normalizeFontFamily, useSettingsStore, type FontFamily } from './useSettingsStore';

describe('normalizeFontFamily', () => {
  it('migrates legacy serif to merriweather', () => {
    expect(normalizeFontFamily('serif')).toBe('merriweather');
  });

  it('preserves all valid FontFamily values', () => {
    const valid: FontFamily[] = ['system', 'inter', 'roboto', 'merriweather', 'mono'];
    for (const family of valid) {
      expect(normalizeFontFamily(family)).toBe(family);
    }
  });

  it('falls back to system for unknown, removed, empty, or missing values', () => {
    expect(normalizeFontFamily('dyslexic')).toBe('system');
    expect(normalizeFontFamily('atkinson')).toBe('system');
    expect(normalizeFontFamily('')).toBe('system');
    expect(normalizeFontFamily(undefined)).toBe('system');
  });
});

describe('toggleTheme', () => {
  it('cycles through light, dark, bedtime, system, and back to light', () => {
    const store = useSettingsStore.getState();
    store.setTheme('light');
    store.toggleTheme();
    expect(useSettingsStore.getState().theme).toBe('dark');
    store.toggleTheme();
    expect(useSettingsStore.getState().theme).toBe('bedtime');
    store.toggleTheme();
    expect(useSettingsStore.getState().theme).toBe('system');
    store.toggleTheme();
    expect(useSettingsStore.getState().theme).toBe('light');
  });
});
