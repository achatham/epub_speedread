import { test, expect } from '@playwright/test';

const SAMPLE_SVG =
  'data:image/svg+xml;utf8,' +
  encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" width="320" height="200" viewBox="0 0 320 200">' +
      '<rect width="320" height="200" fill="#27272a"/>' +
      '<circle cx="160" cy="100" r="60" fill="#ef4444"/>' +
    '</svg>'
  );

const word = (text: string, extra: Record<string, unknown> = {}) => ({
  text,
  isParagraphStart: false,
  isSentenceStart: false,
  ...extra,
});

const paragraph = (text: string, extra: Record<string, unknown> = {}) =>
  text.split(' ').map((t, i) =>
    word(t, i === 0 ? { isParagraphStart: true, isSentenceStart: true, ...extra } : extra)
  );

const MOCK_WORDS = [
  ...paragraph('Opening sentence before the illustration.'),
  {
    text: '[Image: Red circle]',
    isParagraphStart: true,
    isSentenceStart: true,
    isImage: true,
    imageSrc: SAMPLE_SVG,
    imageAlt: 'Red circle',
    imageCaption: 'Figure 1: A bold red circle on a dark canvas.',
    imageWidth: 320,
    imageHeight: 200,
  },
  ...paragraph('Closing sentence after the illustration.'),
];

const MOCK_SECTIONS = [{ label: 'Chapter One', startIndex: 0 }];

test('renders image with caption in paged mode and shows interstitial during RSVP', async ({ page }) => {
  await page.goto('/');
  await page.waitForFunction(() => typeof (window as any).__loadMockWords === 'function');
  await page.evaluate(({ words, sections }: any) => {
    (window as any).__loadMockWords(words, sections);
  }, { words: MOCK_WORDS, sections: MOCK_SECTIONS });

  const readingArea = page.locator('[data-testid="paginated-reading-area"]');
  await expect(readingArea).toBeVisible();
  await expect(readingArea).toHaveAttribute('data-is-measuring', 'false');

  // Paged mode: figure, img, and figcaption are rendered
  const figure = readingArea.locator('figure[data-word-idx]');
  await expect(figure).toBeVisible();
  const img = figure.locator('img');
  await expect(img).toBeVisible();
  await expect(img).toHaveAttribute('alt', 'Red circle');
  await expect(figure.locator('figcaption')).toHaveText('Figure 1: A bold red circle on a dark canvas.');

  // Long-press the figure (word index 6) to start RSVP right on the image
  const imgIdx = MOCK_WORDS.findIndex(w => (w as any).isImage);
  const figBox = (await figure.boundingBox())!;
  await page.mouse.move(figBox.x + figBox.width / 2, figBox.y + figBox.height / 2);
  await page.mouse.down();
  await page.waitForTimeout(550);
  await page.mouse.up();

  // Tap reading area to start RSVP
  await readingArea.click();

  // RSVP interstitial should be visible with image and caption
  const interstitial = page.locator('[data-testid="rsvp-image-interstitial"]');
  await expect(interstitial).toBeVisible();
  await expect(interstitial).toHaveAttribute('data-word-index', String(imgIdx));
  await expect(interstitial.locator('img')).toBeVisible();
  await expect(interstitial).toContainText('Figure 1: A bold red circle on a dark canvas.');

  // After the interstitial delay, RSVP advances to the next word ("Closing")
  await expect(page.locator('[data-testid="rsvp-word"]')).toBeVisible({ timeout: 8000 });
});
