import { expect, test } from '@playwright/test';
import { seedSession } from './helpers/auth.ts';

test('seeded session shows authenticated shell and protected endpoint page', async ({
  page,
  context,
  baseURL,
}) => {
  const session = await seedSession();
  const url = new URL(baseURL ?? 'http://127.0.0.1:8080');

  await context.addCookies([
    {
      name: session.cookieName,
      value: session.token,
      domain: url.hostname,
      path: '/',
      httpOnly: true,
      sameSite: 'Lax',
    },
  ]);

  await page.goto('/');

  await expect(page.getByRole('button', { name: session.user.username })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Login with Lichess' })).toHaveCount(0);
  await expect(
    page.locator('main').getByRole('heading', { name: `Welcome back, ${session.user.username}` }),
  ).toBeVisible();

  await page.getByRole('link', { name: 'Training room' }).first().click();
  await expect(page.getByRole('heading', { name: 'Training room' })).toBeVisible();
  const woodpeckerLink = page.getByRole('link', { name: 'Woodpecker training' }).first();
  await expect(woodpeckerLink).toBeVisible();
  await woodpeckerLink.click();

  await expect(page.getByRole('heading', { name: 'Woodpecker training' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Your sets' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Create a set', exact: true })).toBeVisible();
});
