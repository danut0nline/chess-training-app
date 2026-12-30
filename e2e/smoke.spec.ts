import { expect, test } from '@playwright/test';

test('home page renders navigation and sign-in call to action', async ({ page }) => {
  await page.goto('/');

  await expect(page.getByRole('banner').getByRole('link', { name: 'Chess training' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Login with Lichess' }).first()).toBeVisible();

  const main = page.locator('main');
  await expect(main.getByRole('heading', { name: 'Make every puzzle count' })).toBeVisible();
  await expect(main.getByRole('heading', { name: 'Start training' })).toBeVisible();
});
