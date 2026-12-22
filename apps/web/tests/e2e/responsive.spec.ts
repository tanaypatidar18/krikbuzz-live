import { expect, test } from '@playwright/test';

const ROUTES = [
  '/',
  '/match/demo',
  '/predictions',
  '/leaderboard',
  '/fan-zone',
  '/ask',
  '/login',
  '/signup',
] as const;

test.describe('Responsive mobile layout', () => {
  test('has no horizontal overflow at 390x844 and 360x740 across all routes', async ({ page }) => {
    for (const viewport of [
      { width: 390, height: 844 },
      { width: 360, height: 740 },
    ]) {
      await page.setViewportSize(viewport);
      for (const route of ROUTES) {
        await page.goto(route);
        const overflow = await page.evaluate(
          () => document.documentElement.scrollWidth - window.innerWidth,
        );
        expect(
          overflow,
          `Horizontal overflow on ${route} at ${viewport.width}x${viewport.height}`,
        ).toBeLessThanOrEqual(0);
      }
    }
  });
});
