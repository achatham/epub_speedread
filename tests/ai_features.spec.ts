import { test, expect } from '@playwright/test';

test.describe('AI Features, Themes, and Conversation State', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/');
    await page.waitForFunction(() => typeof (window as any).__loadMockWords === 'function');

    await page.evaluate(() => {
      (window as any).__loadMockWords([
        { text: 'Chapter', isParagraphStart: true, isSentenceStart: true },
        { text: 'One', isParagraphStart: false, isSentenceStart: false },
        { text: 'content.', isParagraphStart: false, isSentenceStart: false },
        { text: 'Chapter', isParagraphStart: true, isSentenceStart: true },
        { text: 'Two', isParagraphStart: false, isSentenceStart: false },
        { text: 'content.', isParagraphStart: false, isSentenceStart: false },
      ], [
        { label: 'Chapter 1', startIndex: 0 },
        { label: 'Chapter 2', startIndex: 3 },
      ]);
      localStorage.setItem('gemini_api_key', 'mock-api-key');
    });
  });

  test('AI modal respects dark/bedtime themes, canned questions, tab inputs, and context toggle', async ({ page }) => {
    // Switch to dark theme and verify modal styling
    await page.locator('button[title="Open Menu"]').click();
    const themeButton = page.locator('button', { hasText: 'Theme' });
    await themeButton.click(); // to dark
    await expect(page.locator('html')).toHaveClass(/dark/);

    await page.locator('button', { hasText: 'Ask AI' }).click();
    const modalContent = page.locator('.fixed.inset-0 .bg-white, .fixed.inset-0 .dark\\:bg-zinc-900').first();
    await expect(modalContent).toBeVisible();
    const darkBg = await modalContent.evaluate((el) => window.getComputedStyle(el).backgroundColor);
    expect(darkBg).not.toBe('rgb(255, 255, 255)');
    expect(darkBg).not.toBe('oklch(1 0 0)');

    // Canned questions
    await expect(page.getByText('What just happened?')).toBeVisible();
    await expect(page.getByText('Remind me what happened recently')).toBeVisible();
    await expect(page.getByText('Remind me what happened in this chapter so far')).not.toBeVisible();
    await expect(page.getByText('Give me the dramatis personae so far')).not.toBeVisible();

    // Context toggle
    const recentBtn = page.getByRole('button', { name: 'Recent Chapters' });
    const fullBtn = page.getByRole('button', { name: 'Full Book' });
    await expect(recentBtn).toHaveClass(/bg-white|dark:bg-zinc-700/);
    await fullBtn.click();
    await expect(fullBtn).toHaveClass(/bg-white|dark:bg-zinc-700/);
    await expect(recentBtn).not.toHaveClass(/bg-white|dark:bg-zinc-700/);

    // Independent Ask AI vs Illustrate input state
    const askInput = page.locator('input[placeholder*="How does the protagonist"]');
    await askInput.fill('Question for AI');
    await page.locator('button', { hasText: 'Illustrate' }).click();
    const illustrateInput = page.locator('input[placeholder*="Describe a scene"]');
    await expect(illustrateInput).toHaveValue('');
    await illustrateInput.fill('Scene for AI');
    await page.locator('button', { hasText: 'Ask AI' }).click();
    await expect(askInput).toHaveValue('Question for AI');

    // Close modal, switch to bedtime theme, and re-verify dark surface
    await page.getByRole('button', { name: 'Back to book' }).click();
    await page.locator('button[title="Open Menu"]').click();
    await page.locator('button', { hasText: 'Theme' }).click(); // to bedtime
    await expect(page.locator('html')).toHaveClass(/dark/);
    await page.locator('button', { hasText: 'Ask AI' }).click();
    await expect(modalContent).toBeVisible();
    const bedtimeBg = await modalContent.evaluate((el) => window.getComputedStyle(el).backgroundColor);
    expect(bedtimeBg).not.toBe('rgb(255, 255, 255)');
    expect(bedtimeBg).not.toBe('oklch(1 0 0)');
  });

  test('Follow-up questions feed prior exchanges back to the model', async ({ page }) => {
    await page.locator('button[title="Open Menu"]').click();
    await page.locator('button', { hasText: 'Ask AI' }).click();

    const requestBodies: string[] = [];
    let answerCount = 0;
    await page.route('**://generativelanguage.googleapis.com/**', async route => {
      requestBodies.push(route.request().postData() || '');
      answerCount++;
      await route.fulfill({
        json: {
          candidates: [{
            content: { parts: [{ text: `Mock answer ${answerCount}` }], role: 'model' },
            finishReason: 'STOP',
            index: 0,
          }],
        },
      });
    });

    const askInput = page.locator('input[placeholder*="How does the protagonist"]');
    await askInput.fill('Who is Bob?');
    await askInput.press('Enter');
    await expect(page.getByText('Mock answer 1')).toBeVisible();

    const followUpInput = page.locator('input[placeholder*="follow-up"]');
    await expect(followUpInput).toHaveValue('');
    await followUpInput.fill('What about Alice?');
    await followUpInput.press('Enter');
    await expect(page.getByText('Mock answer 2')).toBeVisible();

    await expect(page.getByText('Who is Bob?')).toBeVisible();
    await expect(page.getByText('Mock answer 1')).toBeVisible();
    await expect(page.getByText('What about Alice?')).toBeVisible();

    expect(requestBodies.length).toBe(2);
    expect(requestBodies[1]).toContain('Who is Bob?');
    expect(requestBodies[1]).toContain('Mock answer 1');
    expect(requestBodies[0]).not.toContain('Earlier questions');

    await page.getByRole('button', { name: 'New question' }).click();
    await expect(page.getByText('Mock answer 2')).not.toBeVisible();
    await expect(page.getByText('What just happened?')).toBeVisible();
  });

  test('Long AI answer starts at the top and shows a scroll indicator', async ({ page }) => {
    await page.locator('button[title="Open Menu"]').click();
    await page.locator('button', { hasText: 'Ask AI' }).click();

    const longAnswer = Array.from({ length: 40 }, (_, i) => `- **Character ${i + 1}**: A notable person in the story.`).join('\n');
    await page.route('**://generativelanguage.googleapis.com/**', async route => {
      await route.fulfill({
        json: {
          candidates: [{
            content: { parts: [{ text: longAnswer }], role: 'model' },
            finishReason: 'STOP',
            index: 0,
          }],
        },
      });
    });

    const askInput = page.locator('input[placeholder*="How does the protagonist"]');
    await askInput.fill('Give me the dramatis personae so far');
    await askInput.press('Enter');

    await expect(page.getByText('Character 1', { exact: true })).toBeVisible();
    await expect(page.getByTestId('ai-scroll-indicator')).toBeVisible();

    const scrollContainer = page.locator('.fixed.inset-0 .overflow-y-auto').first();
    const initialScrollTop = await scrollContainer.evaluate(el => el.scrollTop);
    expect(initialScrollTop).toBe(0);

    const thumb = page.getByTestId('ai-scroll-thumb');
    const initialTransform = await thumb.evaluate(el => getComputedStyle(el).transform);

    await scrollContainer.evaluate(el => { el.scrollTop = el.scrollHeight; });
    await expect.poll(() => thumb.evaluate(el => getComputedStyle(el).transform)).not.toBe(initialTransform);
  });
});
