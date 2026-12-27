import { test, expect } from '@playwright/test';

const SUGGESTIONS = [
  'The lighthouse\n\nA weathered tower above a black sea.',
  'Captain Ash\n\nA tall figure in a salt-stained coat.',
  'The harbour at dawn\n\nFishing boats under a pink sky.',
];

test('Illustration suggestion picker toggles, selects/clears all, and keeps unpicked items after batch start', async ({ page }) => {
  await page.goto('/');
  await page.waitForFunction(() => typeof (window as any).__loadMockWords === 'function');

  await page.evaluate(() => {
    (window as any).__loadMockWords([
      { text: 'Chapter', isParagraphStart: true, isSentenceStart: true },
      { text: 'One', isParagraphStart: false, isSentenceStart: false },
    ], [
      { label: 'Chapter 1', startIndex: 0 },
    ]);
    localStorage.setItem('gemini_api_key', 'mock-api-key');
  });

  await page.locator('button[title="Open Menu"]').click();
  await page.locator('button', { hasText: 'Ask AI' }).click();
  await page.locator('button', { hasText: 'Illustrate' }).click();
  await page.evaluate(s => (window as any).__setIllustrationSuggestions(s), SUGGESTIONS);

  const lighthouse = page.getByRole('button', { name: /The lighthouse/ });
  const captain = page.getByRole('button', { name: /Captain Ash/ });

  // Starts unselected with generate disabled
  await expect(page.getByText('0 of 3 selected')).toBeVisible();
  await expect(lighthouse).toHaveAttribute('aria-pressed', 'false');
  await expect(page.getByRole('button', { name: /Tap the ones you want/ })).toBeDisabled();

  // Select all & clear
  await page.getByRole('button', { name: 'Select all' }).click();
  await expect(page.getByText('3 of 3 selected')).toBeVisible();
  await page.getByRole('button', { name: 'Clear' }).click();
  await expect(page.getByText('0 of 3 selected')).toBeVisible();

  // Individual toggle
  await lighthouse.click();
  await captain.click();
  await expect(lighthouse).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByText('2 of 3 selected')).toBeVisible();
  await expect(page.getByRole('button', { name: /Generate 2 Illustrations/ })).toBeEnabled();

  await captain.click();
  await expect(captain).toHaveAttribute('aria-pressed', 'false');
  await expect(page.getByRole('button', { name: /Generate 1 Illustration$/ })).toBeEnabled();

  // Starting a generation batch preserves the remaining unpicked suggestions
  await page.route('**://generativelanguage.googleapis.com/**', () => {});
  await page.getByRole('button', { name: /Generate 1 Illustration/ }).click();

  await expect(page.getByText('0 of 2 selected')).toBeVisible();
  await expect(page.getByRole('button', { name: /Captain Ash/ })).toBeVisible();
  await expect(page.getByRole('button', { name: /The harbour at dawn/ })).toBeVisible();
});
