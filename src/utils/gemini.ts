import { GoogleGenerativeAI } from "@google/generative-ai";
import { calculateCost } from "./pricing";

const API_KEY_STORAGE_KEY = 'gemini_api_key';

/** Gemini Helium, used for all text generation (summaries, Q&A, illustration prompts). */
export const TEXT_MODEL = "gemini-helium";
/** Flash Lite model used for image generation (Nano Banana 2 Lite). */
export const IMAGE_MODEL = "gemini-3.1-flash-lite-image";

export function getGeminiApiKey(): string | null {
  return localStorage.getItem(API_KEY_STORAGE_KEY);
}

export function setGeminiApiKey(key: string) {
  localStorage.setItem(API_KEY_STORAGE_KEY, key);
}

export async function findRealEndOfBook(chapters: string[], fullText: string): Promise<string | null> {
  const apiKey = getGeminiApiKey();
  if (!apiKey) return null;

  const genAI = new GoogleGenerativeAI(apiKey);
  const model = genAI.getGenerativeModel({
    model: TEXT_MODEL,
    generationConfig: { responseMimeType: "application/json" }
  });

  const CHUNK_SIZE = 50000;
  const TOC = chapters.join('\n');
  
  // Start from the middle of the book
  let startPos = Math.floor(fullText.length / 2);
  console.log(`[Gemini] Starting real end detection from character ${startPos} (Total length: ${fullText.length})`);
  
  let chunkCount = 0;
  while (startPos < fullText.length) {
    chunkCount++;
    const endPos = Math.min(startPos + CHUNK_SIZE, fullText.length);
    const chunk = fullText.slice(startPos, endPos);
    
    console.log(`[Gemini] Processing chunk #${chunkCount} (${startPos} to ${endPos})...`);
    
    const prompt = `Given the Table of Contents and a slice of text from a book, determine if the "real" end of the main story (including epilogue, but excluding appendix, notes, references, bibliography, etc.) is contained within this slice.
    
    If the slice is still clearly part of the main story, return {"found_end": false}.
    If the slice is already in the backmatter (appendix, notes, etc.) and the real end was in a PREVIOUS slice, return {"past_end": true}.
    If the real end of the story is in THIS slice, return {"end_detected": "QUOTE_LAST_10_WORDS"} where QUOTE_LAST_10_WORDS is the last 10 words of the main story without punctuation.

    Table of Contents:
    ${TOC}

    Text Slice (starting at character ${startPos}):
    ${chunk}
    
    JSON response:`;

    try {
      const result = await model.generateContent(prompt);
      const response = await result.response;
      
      if (response.usageMetadata) {
          const cost = calculateCost(TEXT_MODEL, 
              response.usageMetadata.promptTokenCount, 
              response.usageMetadata.candidatesTokenCount);
          console.log(`Gemini Cost (End Detection Chunk at ${startPos}): $${cost.toFixed(6)}`);
      }

      const jsonResponse = JSON.parse(response.text());
      console.log(`[Gemini] Chunk at ${startPos}:`, jsonResponse);

      if (jsonResponse.end_detected) {
        return jsonResponse.end_detected.toLowerCase().replace(/[^\w\s]/g, '');
      }
      
      if (jsonResponse.past_end) {
        // If we are past the end, we might need to go back, but for now let's just log it.
        // The current implementation moves forward, so being past the end suggests we started too late or missed it.
        console.warn("[Gemini] Past end of story detected. Adjusting search backward.");
        startPos = Math.max(0, startPos - CHUNK_SIZE);
        if (startPos === 0) break; // Avoid infinite loop
        continue;
      }

      // Move to next chunk
      startPos += CHUNK_SIZE;
    } catch (error) {
      console.error("Error finding real end of book in chunk:", error);
      break;
    }
  }
  
  return null;
}

export async function askAboutBook(
  question: string,
  context: string,
  history: { question: string; answer: string }[] = []
): Promise<string> {
  const apiKey = getGeminiApiKey();
  if (!apiKey) return "API Key not found. Please set it in settings.";

  const genAI = new GoogleGenerativeAI(apiKey);
  const model = genAI.getGenerativeModel({ model: TEXT_MODEL });

  const historyBlock = history.length
    ? `\nEarlier questions and answers in this conversation (the new question may refer back to these):\n${history.map(h => `User Question: ${h.question}\nAnswer: ${h.answer}`).join('\n\n')}\n`
    : '';

  const prompt = `The following is the text of a book read so far. Please answer the user's question based on this context.
Do not provide spoilers for anything that might happen later in the book if you happen to know the book.
If the information is not in the provided context, say you don't know based on what has been read so far.
Please format your response in Markdown. Don't include any leading or closing text, just answer the question.

Context:
${context}
${historyBlock}
User Question: ${question}`;

  try {
    const result = await model.generateContent(prompt);
    const response = await result.response;
    
    if (response.usageMetadata) {
        const cost = calculateCost(TEXT_MODEL, 
            response.usageMetadata.promptTokenCount, 
            response.usageMetadata.candidatesTokenCount);
        console.log(`Gemini Cost (Q&A): $${cost.toFixed(6)}`);
    }

    return response.text();
  } catch (error: unknown) {
    console.error("Error asking Gemini:", error);
    return `Error: ${error instanceof Error ? error.message : "Unknown error occurred"}`;
  }
}

export async function generateIllustrationPrompt(description: string, context: string): Promise<string> {
  const apiKey = getGeminiApiKey();
  if (!apiKey) return "API Key not found.";

  const genAI = new GoogleGenerativeAI(apiKey);
  const model = genAI.getGenerativeModel({ model: TEXT_MODEL });

  const prompt = `The following is an excerpt from a book read so far.
The user wants to generate an illustration of: ${description}

Based on the character descriptions, setting details, and atmosphere in the context, please write a highly detailed, descriptive image generation prompt.
Focus on visual details: appearance, clothing, lighting, art style (appropriate for the book's mood), and composition.
Do not include any quality buzzwords like "photorealistic" or "4k". Just describe the scene.

The first line of your response should be a short name or title for the thing being illustrated.
Then, include a blank line.
Then, include the detailed image generation prompt (about 1-2 paragraphs).

Return ONLY the name, blank line, and prompt text, no other conversation.

Context:
${context}`;

  try {
    const result = await model.generateContent(prompt);
    const response = await result.response;

    if (response.usageMetadata) {
      const cost = calculateCost(TEXT_MODEL,
        response.usageMetadata.promptTokenCount,
        response.usageMetadata.candidatesTokenCount);
      console.log(`Gemini Cost (Illustration Prompt): $${cost.toFixed(6)}`);
    }

    return response.text();
  } catch (error: unknown) {
    console.error("Error generating illustration prompt:", error);
    throw error;
  }
}

export async function suggestIllustrations(context: string, existingPrompts: string[] = []): Promise<string[]> {
  const apiKey = getGeminiApiKey();
  if (!apiKey) throw new Error("API Key not found.");

  const genAI = new GoogleGenerativeAI(apiKey);
  const model = genAI.getGenerativeModel({
    model: TEXT_MODEL,
    generationConfig: { responseMimeType: "application/json" }
  });

  const prompt = `Based on the following book excerpt, suggest 10-12 distinct and visually interesting scenes, characters, or objects that would be worth illustrating.
Focus on things that have been described in detail or are important to the current atmosphere.
Do NOT suggest things that are already covered by these existing illustration descriptions:
${existingPrompts.map(p => `- ${p}`).join('\n')}

Return the suggestions as a JSON array of strings.
Each string in the array must follow this format:
Name of the thing being illustrated, followed by two newlines, then a brief description (1 sentence).

Context:
${context}

JSON response (array of strings):`;

  try {
    const result = await model.generateContent(prompt);
    const response = await result.response;

    if (response.usageMetadata) {
      const cost = calculateCost(TEXT_MODEL,
        response.usageMetadata.promptTokenCount,
        response.usageMetadata.candidatesTokenCount);
      console.log(`Gemini Cost (Suggest Illustrations): $${cost.toFixed(6)}`);
    }

    const suggestions = JSON.parse(response.text());
    return Array.isArray(suggestions) ? suggestions : [];
  } catch (error: unknown) {
    console.error("Error suggesting illustrations:", error);
    throw error;
  }
}

export async function suggestMainCharacters(context: string, existingPrompts: string[] = []): Promise<string[]> {
  const apiKey = getGeminiApiKey();
  if (!apiKey) throw new Error("API Key not found.");

  const genAI = new GoogleGenerativeAI(apiKey);
  const model = genAI.getGenerativeModel({
    model: TEXT_MODEL,
    generationConfig: { responseMimeType: "application/json" }
  });

  const existingBlock = existingPrompts.length
    ? `\nDo NOT include characters that are already covered by these existing illustrations:\n${existingPrompts.map(p => `- ${p}`).join('\n')}\n`
    : '';

  const prompt = `Based ONLY on the following excerpt of the book read so far, identify the main characters who are worth illustrating.

Rules:
- Use ONLY the provided excerpt. Do NOT include characters who appear later in the book even if you recognize the book, and do NOT include spoilers.
- Include only central, recurring, or clearly important characters who play a meaningful role in the excerpt so far.
- Strictly EXCLUDE ephemeral or minor characters: leave out unnamed extras, crowd members, passersby, one-scene figures (like a waiter, guard, or driver), and anyone only mentioned briefly in passing.
- If there are no new qualifying main characters, return [].
${existingBlock}
Return the characters as a JSON array of strings.
Each string in the array must follow this format:
Character Name, followed by two newlines, then a brief visual description (1 sentence, based only on the excerpt so far).

Excerpt so far:
${context}

JSON response (array of strings):`;

  try {
    const result = await model.generateContent(prompt);
    const response = await result.response;

    if (response.usageMetadata) {
      const cost = calculateCost(TEXT_MODEL,
        response.usageMetadata.promptTokenCount,
        response.usageMetadata.candidatesTokenCount);
      console.log(`Gemini Cost (Main Characters): $${cost.toFixed(6)}`);
    }

    const characters = JSON.parse(response.text());
    return Array.isArray(characters) ? characters : [];
  } catch (error: unknown) {
    console.error("Error identifying main characters:", error);
    throw error;
  }
}

export async function generateIllustration(prompt: string): Promise<string> {
  const apiKey = getGeminiApiKey();
  if (!apiKey) throw new Error("API Key not found.");

  // Using fetch directly rather than the SDK: @google/generative-ai doesn't expose
  // responseModalities, so we follow the REST example and pull the base64 out ourselves.
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${IMAGE_MODEL}:generateContent?key=${apiKey}`;

  const body = {
    contents: [{
      parts: [{ text: prompt }]
    }],
    generationConfig: {
      responseModalities: ["IMAGE"]
    }
  };

  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    });

    if (!response.ok) {
      const errorData = await response.json().catch(() => null);
      throw new Error(errorData?.error?.message || `HTTP error! status: ${response.status}`);
    }

    const data = await response.json();
    const parts: { thought?: boolean; text?: string; inlineData?: { data?: string; mimeType?: string } }[] =
      data.candidates?.[0]?.content?.parts ?? [];
    const imagePart = parts.find(p => !p.thought && p.inlineData?.data);

    if (imagePart?.inlineData?.data) {
      return imagePart.inlineData.data; // This is the base64 string
    }

    const blockReason = data.promptFeedback?.blockReason;
    const finishReason = data.candidates?.[0]?.finishReason;
    const detail = blockReason
      ? ` (blocked: ${blockReason})`
      : finishReason
        ? ` (finishReason: ${finishReason})`
        : '';
    throw new Error(`No image data returned from Gemini.${detail}`);
  } catch (error: unknown) {
    console.error("Error generating illustration:", error);
    throw error;
  }
}
