import { expect, test } from '@playwright/test';

test.describe('Landing page and navigation', () => {
  test('landing page loads with key sections and brand heading', async ({ page }) => {
    await page.goto('/');

    await expect(page).toHaveTitle(/Krikbuzz Live/i);
    await expect(
      page.getByRole('heading', { level: 1, name: /Real-time cricket scores/i }),
    ).toBeVisible();
    await expect(page.getByText(/always-live demo match/i)).toBeVisible();
    await expect(page.getByRole('link', { name: /Open Match Centre/i })).toBeVisible();
    await expect(page.getByText(/PROVIDER SETUP REQUIRED/i)).toHaveCount(0);
    await expect(page.getByText(/REAL MATCHES ONLY/i)).toHaveCount(0);
    await expect(page.getByRole('tab', { name: /Upcoming/i })).toHaveCount(0);
    await expect(page.getByRole('tab', { name: /Recent Results/i })).toHaveCount(0);
  });

  test('navigation links route to all core pages', async ({ page, isMobile }) => {
    await page.goto('/');

    const destinations = [
      {
        label: 'Live Match',
        url: /\/match\/demo$/,
        heading: /Mumbai Mariners vs Bengaluru Strikers/i,
      },
      { label: 'Predictions', url: /\/predictions$/, heading: /Call the next over/i },
      { label: 'Leaderboard', url: /\/leaderboard$/, heading: /Live Leaderboard/i },
      { label: 'Fan Zone', url: /\/fan-zone$/, heading: /Live Match Room/i },
      { label: 'Ask the Match', url: /\/ask$/, heading: /Match Intelligence Assistant/i },
    ];

    for (const dest of destinations) {
      if (isMobile) {
        await page.getByRole('button', { name: /Open navigation menu/i }).click();
        await page.locator('#mobile-nav-panel').getByRole('link', { name: dest.label }).click();
      } else {
        await page
          .getByRole('navigation', { name: 'Primary navigation' })
          .getByRole('link', { name: dest.label })
          .click();
      }

      await expect(page).toHaveURL(dest.url);
      await expect(page.getByRole('heading', { level: 1, name: dest.heading })).toBeVisible();
    }
  });
});
