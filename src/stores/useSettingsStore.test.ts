import { describe, it, expect } from 'vitest';
import { normalizeFontFamily, type FontFamily } from './useSettingsStore';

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
