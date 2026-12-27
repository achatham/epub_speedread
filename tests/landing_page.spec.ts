import { test, expect } from '@playwright/test';

test('verify landing page shows about content below login', async ({ page }) => {
  await page.goto('http://localhost:5173/');

  // 1. Verify "Speed Reader" title
  await expect(page.locator('h1', { hasText: 'Speed Reader' }).first()).toBeVisible();

  // 2. Verify "Sign In with Google" button
  await expect(page.getByRole('button', { name: 'Sign In with Google' }).first()).toBeVisible();

  // 3. Verify About Content is visible (e.g., RSVP section)
  await expect(page.locator('text=Speed Reading with RSVP')).toBeVisible();
  
  // 4. Verify AI section
  await expect(page.locator('text=AI Assistant, No Spoilers')).toBeVisible();

  // 5. Verify GitHub link
  const githubLink = page.getByRole('link', { name: 'View on GitHub' });
  await expect(githubLink).toBeVisible();
  await expect(githubLink).toHaveAttribute('href', 'https://github.com/achatham/epub_speedread');

  // 6. Take screenshot (mask dynamic build ID so commit hashes/timestamps don't churn the baseline)
  await expect(page).toHaveScreenshot(['screenshots', 'landing-page.png'], {
    fullPage: true,
    mask: [page.locator('footer p')],
  });
});
