import { expect, test } from '../support/fixtures';

const pages: [string, string][] = [
  ['/', 'Team OASIS fixes it.'],
  ['/about', 'About OASIS'],
  ['/overview', 'How OASIS Works'],
  ['/workspace/fixes', 'Candidate fixes'],
  ['/workspace/projects', 'Projects'],
  ['/workspace/validators', 'Validators'],
  ['/workspace/maintainers', 'Maintainers'],
  ['/workspace/teams', 'Teams'],
  ['/workspace/fix-automation', 'Fix automation'],
  ['/workspace/sync', 'Sync status'],
  ['/news', 'News & Events'],
];

test.describe('public pages @smoke', () => {
  for (const [path, heading] of pages) {
    test(`${path} renders`, async ({ page }) => {
      const errors: string[] = [];
      page.on('pageerror', error => errors.push(error.message));
      await page.goto(path);
      await expect(page.getByRole('heading', { level: 1 }).filter({ hasText: heading })).toBeVisible();
      expect(errors).toEqual([]);
    });
  }

  test('candidate fixes list the synced PRs', async ({ page, request }) => {
    const pr = (await (await request.get('/api/workspace/prs')).json()).find((p: { state: string }) => p.state === 'open');
    await page.goto('/workspace/fixes');
    await expect(page.getByText(pr.title).first()).toBeVisible();
  });

  test('unknown pages redirect home', async ({ page }) => {
    await page.goto('/definitely-not-a-page');
    await expect(page).toHaveURL(/\/$/);
  });
});
