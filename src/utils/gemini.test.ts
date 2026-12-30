import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { askAboutBook, generateIllustration, suggestMainCharacters } from './gemini';

const generateContentMock = vi.fn();
const getGenerativeModelMock = vi.fn().mockReturnValue({
  generateContent: generateContentMock,
});

// Mock the GoogleGenerativeAI class
vi.mock('@google/generative-ai', () => {
  return {
    GoogleGenerativeAI: class {
      constructor() {}
      getGenerativeModel = getGenerativeModelMock
    },
  };
});

describe('gemini utils', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('askAboutBook should return an answer using gemini-helium', async () => {
    generateContentMock.mockResolvedValue({
      response: {
        text: () => 'Mock answer',
        usageMetadata: {
          promptTokenCount: 10,
          candidatesTokenCount: 5,
        },
      },
    });

    // Setup API key
    localStorage.setItem('gemini_api_key', 'test-key');

    const context = 'This is some context from a book.';
    const answer = await askAboutBook('Who is this?', context);

    expect(answer).toBe('Mock answer');
    expect(getGenerativeModelMock).toHaveBeenCalledWith({ model: "gemini-helium" });
  });

  it('askAboutBook should handle missing API key', async () => {
    const answer = await askAboutBook('Who is this?', 'context');
    expect(answer).toContain('API Key not found');
  });

  it('generateIllustration picks the first non-thought inlineData part', async () => {
    localStorage.setItem('gemini_api_key', 'test-key');
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        candidates: [{
          content: {
            parts: [
              { thought: true, text: 'planning composition' },
              { thought: true, inlineData: { mimeType: 'image/png', data: 'THOUGHT_IMG' } },
              { text: 'Here is your illustration.' },
              { inlineData: { mimeType: 'image/png', data: 'FINAL_IMG_B64' } },
            ],
          },
        }],
      }),
    }));

    const result = await generateIllustration('A lighthouse at dusk');
    expect(result).toBe('FINAL_IMG_B64');
  });

  it('generateIllustration includes finishReason when no image part is returned', async () => {
    localStorage.setItem('gemini_api_key', 'test-key');
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        candidates: [{
          finishReason: 'SAFETY',
          content: {
            parts: [{ text: 'Cannot generate this image.' }],
          },
        }],
      }),
    }));

    await expect(generateIllustration('test prompt')).rejects.toThrow('finishReason: SAFETY');
  });

  it('generateIllustration surfaces HTTP status when error body is not JSON', async () => {
    localStorage.setItem('gemini_api_key', 'test-key');
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
      ok: false,
      status: 503,
      json: async () => { throw new Error('Invalid JSON'); },
    }));

    await expect(generateIllustration('test prompt')).rejects.toThrow('HTTP error! status: 503');
  });

  it('suggestMainCharacters scopes to excerpt so far, excludes ephemeral and existing characters', async () => {
    localStorage.setItem('gemini_api_key', 'test-key');
    generateContentMock.mockResolvedValue({
      response: {
        text: () => JSON.stringify([
          'Elena Vance\n\nA tired cartographer wearing a salt-stained wool coat.',
        ]),
        usageMetadata: {
          promptTokenCount: 20,
          candidatesTokenCount: 15,
        },
      },
    });

    const result = await suggestMainCharacters('Elena walked through the fog past a waiter.', ['Marcus Hale']);

    expect(result).toEqual([
      'Elena Vance\n\nA tired cartographer wearing a salt-stained wool coat.',
    ]);
    expect(getGenerativeModelMock).toHaveBeenCalledWith({
      model: "gemini-helium",
      generationConfig: { responseMimeType: "application/json" },
    });
    const promptArg = generateContentMock.mock.calls[0][0] as string;
    expect(promptArg).toContain('ONLY');
    expect(promptArg).toContain('EXCLUDE ephemeral');
    expect(promptArg).toContain('Marcus Hale');
  });
});
