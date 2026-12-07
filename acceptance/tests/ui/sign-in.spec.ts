import { expect, test } from '../support/fixtures';

test.describe('signing in', () => {
  test('Sign in goes through GitHub OAuth and back to the workspace @smoke', async ({ page, context, env }) => {
    // "Signed in to GitHub" as acc-admin: the fake reads this cookie on its own origin.
    await context.addCookies([{ name: 'fake_github_login', value: 'acc-admin', url: env.github_url }]);
    await page.goto('/');
    await page.locator('a.nav-signin').click();
    await expect(page).toHaveURL(/\/workspace\/fixes$/);
    // First sign-in without the OASIS stars: the star prompt appears. Dismiss it.
    await expect(page.getByRole('heading', { name: 'Help OASIS grow with a star' })).toBeVisible();
    await page.getByRole('button', { name: 'Not now' }).click();
    const account = page.getByRole('button', { name: 'Account @acc-admin' });
    await expect(account).toBeVisible();
    await account.click();
    await expect(page.getByRole('menuitem', { name: 'User access' })).toBeVisible();
    await page.getByRole('menuitem', { name: 'Sign out' }).click();
    await expect(page.locator('a.nav-signin')).toBeVisible();
  });

  test('admins see the user access page; members are sent home', async ({ page, signIn, context, browser, env }) => {
    await signIn('admin', context);
    await page.goto('/admin');
    await expect(page.getByRole('heading', { level: 1, name: 'User access' })).toBeVisible();

    const memberContext = await browser.newContext({ baseURL: env.base_url });
    await signIn('member', memberContext);
    const memberPage = await memberContext.newPage();
    await memberPage.goto('/admin');
    await expect(memberPage).toHaveURL(/\/$/);
    await memberContext.close();
  });

  test('signed-in users can open their preferences', async ({ page, signIn }) => {
    await signIn('member');
    await page.goto('/workspace/preferences');
    await expect(page.getByRole('heading', { level: 1, name: 'Preferences' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Make this Workspace yours' })).toHaveCount(0);
  });
});
