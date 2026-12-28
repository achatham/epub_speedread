import { describe, it, expect } from 'vitest';
import { computeScaledDimensions, shouldCompressVideo } from './video-compress';

describe('video-compress helpers', () => {
  it('scales portrait tablet resolution down to even dimensions preserving aspect ratio', () => {
    const result = computeScaledDimensions(1600, 2560, 960);
    expect(result).toEqual({ width: 600, height: 960 });
    expect(result.width % 2).toBe(0);
    expect(result.height % 2).toBe(0);
  });

  it('scales landscape resolution down to even dimensions', () => {
    const result = computeScaledDimensions(1920, 1080, 960);
    expect(result).toEqual({ width: 960, height: 540 });
  });

  it('does not upscale videos smaller than maxLongEdge', () => {
    expect(computeScaledDimensions(640, 480, 960)).toEqual({ width: 640, height: 480 });
  });

  it('rounds odd dimensions down to even integers', () => {
    expect(computeScaledDimensions(641, 479, 960)).toEqual({ width: 640, height: 478 });
  });

  it('handles zero or negative dimensions safely', () => {
    expect(computeScaledDimensions(0, 0)).toEqual({ width: 2, height: 2 });
  });

  it('checks compression threshold correctly', () => {
    expect(shouldCompressVideo(1 * 1024 * 1024)).toBe(false);
    expect(shouldCompressVideo(3 * 1024 * 1024)).toBe(false);
    expect(shouldCompressVideo(24 * 1024 * 1024)).toBe(true);
  });
});
