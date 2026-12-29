import { describe, it, expect, vi, beforeEach } from 'vitest';
import { askAboutBook } from './gemini';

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
});
