import { test, expect } from '@playwright/test';

const MOCK_WORDS = Array.from({ length: 2000 }, (_, i) => ({
  text: `word${i}`,
  isParagraphStart: i % 20 === 0,
  isSentenceStart: i % 5 === 0,
}));

const MOCK_SECTIONS = [
  { label: 'Chapter One', startIndex: 0 },
  { label: 'Chapter Two', startIndex: 250 },
];

test('paginated reader controls, bounds, font size, navigation, and small-viewport layout', async ({ page }) => {
  await page.goto('/');
  await page.waitForFunction(() => typeof (window as any).__loadMockWords === 'function');
  await page.evaluate(({ words, sections }: any) => {
    (window as any).__loadMockWords(words, sections);
  }, { words: MOCK_WORDS, sections: MOCK_SECTIONS });

  const reader = page.locator('[data-testid="paginated-reader"]');
  await expect(reader).toBeVisible();
  const readingArea = page.locator('[data-testid="paginated-reading-area"]');
  await expect(readingArea).toBeVisible();
  await expect(readingArea).toHaveAttribute('data-is-measuring', 'false');

  const nextBtn = page.locator('button[aria-label="Next page"]');
  const prevBtn = page.locator('button[aria-label="Previous page"]');
  await expect(nextBtn).toBeVisible();
  await expect(prevBtn).toBeDisabled();

  // Reading area must stay strictly above footer controls
  const areaBox = (await readingArea.boundingBox())!;
  const nextBox = (await nextBtn.boundingBox())!;
  expect(areaBox.y + areaBox.height).toBeLessThanOrEqual(nextBox.y + 2);

  // Button navigation forward & back
  const firstPageText = await readingArea.innerText();
  await nextBtn.click();
  await expect(readingArea).toHaveAttribute('data-is-measuring', 'false');
  await expect.poll(() => readingArea.innerText()).not.toBe(firstPageText);
  expect(await readingArea.innerText()).not.toContain('word0 ');

  await prevBtn.click();
  await expect(readingArea).toHaveAttribute('data-is-measuring', 'false');
  await expect.poll(() => readingArea.innerText()).toBe(firstPageText);

  // Keyboard navigation forward & back
  await page.keyboard.press('ArrowRight');
  await expect(readingArea).toHaveAttribute('data-is-measuring', 'false');
  await expect.poll(() => readingArea.innerText()).not.toBe(firstPageText);

  await page.keyboard.press('ArrowLeft');
  await expect(readingArea).toHaveAttribute('data-is-measuring', 'false');
  await expect.poll(() => readingArea.innerText()).toBe(firstPageText);

  // Font size controls update computed size
  const getFontSize = () => readingArea.evaluate((el) => {
    const inner = el.querySelector('div') as HTMLElement;
    return inner ? parseFloat(window.getComputedStyle(inner).fontSize) : 0;
  });
  const initialSize = await getFontSize();
  await page.locator('button[title="Increase font size"]').click();
  await expect.poll(getFontSize).toBeGreaterThan(initialSize);

  // Constrained small viewport fits a strict subset of words without overflowing
  await page.setViewportSize({ width: 400, height: 400 });
  await expect(readingArea).toHaveAttribute('data-is-measuring', 'false');
  const visibleWords = (await readingArea.innerText()).split(/\s+/).filter(Boolean);
  expect(visibleWords.length).toBeGreaterThan(0);
  expect(visibleWords.length).toBeLessThan(200);
});

test('paginated mode screenshot', async ({ page }) => {
  await page.goto('/');
  await page.waitForFunction(() => typeof (window as any).__loadMockWords === 'function');

  const storyWords = (
    'It was a bright cold day in April and the clocks were striking thirteen. ' +
    'Winston Smith his chin nuzzled into his breast in an effort to escape the ' +
    'vile wind slipped quickly through the glass doors of Victory Mansions though ' +
    'not quickly enough to prevent a swirl of gritty dust from entering along with him. ' +
    'The hallway smelt of boiled cabbage and old rag mats. At one end of it a coloured ' +
    'poster too large for indoor display had been tacked to the wall. It depicted simply ' +
    'an enormous face more than a metre wide the face of a man of about forty five with ' +
    'a heavy black moustache and ruggedly handsome features. Winston made for the stairs. ' +
    'It was no use trying the lift even at the best of times it was seldom working and at ' +
    'present the electric current was cut off during daylight hours. It was part of the ' +
    'economy drive in preparation for Hate Week. The flat was seven flights up and Winston ' +
    'who was thirty nine and had a varicose ulcer above his right ankle went slowly resting ' +
    'several times on the way.'
  ).split(/\s+/);

  const storyWordObjs = storyWords.map((text, i) => ({
    text,
    isParagraphStart: i === 0 || i === 40 || i === 80 || i === 130,
    isSentenceStart: i % 12 === 0,
  }));

  await page.evaluate((words: any[]) => {
    (window as any).__loadMockWords(words, [{ label: 'Chapter One', startIndex: 0 }]);
  }, storyWordObjs);

  await expect(page.locator('[data-testid="paginated-reader"]')).toBeVisible();
  await expect(page.locator('[data-testid="paginated-reading-area"]')).toHaveAttribute('data-is-measuring', 'false');

  await expect(page).toHaveScreenshot('paginated-reader.png', { fullPage: false });
});

test('RSVP paused view has bounded reading area', async ({ page }) => {
  await page.goto('/');
  await page.waitForFunction(() => typeof (window as any).__loadMockWords === 'function');

  const words = Array.from({ length: 200 }, (_, i) => ({
    text: `word${i}`,
    isParagraphStart: i % 15 === 0,
    isSentenceStart: i % 5 === 0,
  }));

  await page.evaluate((w: any[]) => {
    (window as any).__loadMockWords(w, [{ label: 'Chapter 1', startIndex: 0 }]);
  }, words);

  const menuFab = page.locator('button[title="Open Menu"]');
  await expect(menuFab).toBeVisible();
  await expect(page.locator('[data-testid="paginated-reading-area"]')).toHaveAttribute('data-is-measuring', 'false');
  expect(await menuFab.boundingBox()).not.toBeNull();

  await expect(page).toHaveScreenshot('rsvp-paused-bounded.png');
});
