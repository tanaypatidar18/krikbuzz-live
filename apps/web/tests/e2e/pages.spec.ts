import { expect, test } from '@playwright/test';

test.describe('Core page rendering and UI states', () => {
  test('live match centre renders scoreboard, deliveries, tables, and commentary', async ({
    page,
  }) => {
    await page.goto('/match/demo');

    await expect(
      page.getByRole('heading', { level: 1, name: /Mumbai Mariners vs Bengaluru Strikers/i }),
    ).toBeVisible();
    await expect(page.getByText('154/4', { exact: true })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Recent Deliveries' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Batting' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Bowling' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'AI Commentary' })).toBeVisible();

    await expect(page.getByText(/Disconnected|Connecting|Reconnecting/i).first()).toBeVisible();
    await expect(page.getByText(/Offline Preview Fixture/i)).toBeVisible();
  });

  test('predictions page renders buckets and lock/reset preview', async ({ page }) => {
    await page.goto('/predictions');

    await expect(
      page.getByRole('heading', { level: 1, name: /Call the next over/i }),
    ).toBeVisible();
    await expect(page.getByRole('radio', { name: /0–5 runs/i })).toBeVisible();
    await expect(page.getByRole('radio', { name: /6–10 runs/i })).toBeVisible();
    await expect(page.getByRole('radio', { name: /11\+ runs/i })).toBeVisible();

    await page.getByRole('radio', { name: /11\+ runs/i }).click();
    await page.getByRole('button', { name: /Preview Lock State/i }).click();
    await expect(page.getByText(/Demo pick locked:/i)).toBeVisible();
  });

  test('leaderboard page renders ranked list and state previews', async ({ page }) => {
    await page.goto('/leaderboard');

    await expect(page.getByRole('heading', { level: 1, name: /Live Leaderboard/i })).toBeVisible();
    await expect(page.getByText('Ananya Rao').first()).toBeVisible();

    await page.getByRole('button', { name: 'empty', exact: true }).click();
    await expect(page.getByText(/No rankings yet/i)).toBeVisible();

    await page.getByRole('button', { name: 'ranked', exact: true }).click();
    await expect(page.getByText('Tanay Verma (You)').filter({ visible: true })).toBeVisible();
  });

  test('fan zone page renders chat thread and composer', async ({ page }) => {
    await page.goto('/fan-zone');

    await expect(page.getByRole('heading', { level: 1, name: /Live Match Room/i })).toBeVisible();
    await expect(page.getByText(/284 online \(demo\)/i)).toBeVisible();
    await expect(page.getByLabel(/Write a chat message/i)).toBeVisible();

    await page.getByLabel(/Write a chat message/i).fill('Great final overs ahead!');
    await page.getByRole('button', { name: /^Send$/i }).click();
    await expect(page.getByText('Great final overs ahead!')).toBeVisible();
  });

  test('ask the match page renders prompts, demo answer, and mic placeholder', async ({ page }) => {
    await page.goto('/ask');

    await expect(
      page.getByRole('heading', { level: 1, name: /Match Intelligence Assistant/i }),
    ).toBeVisible();
    await expect(page.getByRole('button', { name: /Voice input placeholder/i })).toBeDisabled();

    await page.getByRole('button', { name: 'Who is the top scorer?' }).click();
    await expect(page.getByText(/Rohan Deshmukh/i)).toBeVisible();
  });

  test('login and signup forms render and validate inputs', async ({ page }) => {
    await page.goto('/login');
    await expect(page.getByRole('heading', { level: 1, name: /Welcome back/i })).toBeVisible();
    await page.getByRole('button', { name: /^Log in$/i }).click();
    await expect(page.getByText('Email address is required.')).toBeVisible();

    await page.goto('/signup');
    await expect(
      page.getByRole('heading', { level: 1, name: /Create your account/i }),
    ).toBeVisible();
    await page.locator('#signup-password').fill('Cricket@2026');
    await expect(page.getByText('Strong', { exact: true })).toBeVisible();
  });
});
