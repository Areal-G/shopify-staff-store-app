// The theme blocks in a stand-in storefront (see storefront.ts): what a staff member, a signed-out shopper and
// a shopper outside the group see.
import { expect, test } from './fixtures';
import { HANA, serveShop, SHOP } from './storefront';

test.describe('the theme blocks', () => {
  test.beforeEach(async ({ demo }) => {
    await demo.reset('seeded');
  });

  test('the account block and the bag block show a staff member their allowance', async ({ page, baseURL }) => {
    await serveShop(page, baseURL ?? '', HANA);
    await page.goto(`${SHOP}/account`);
    const account = page.locator('[data-staff-allowance]');
    await expect(account.getByRole('heading', { name: 'My staff allowance' })).toBeVisible();
    await expect(account).toContainText('left to spend this quarter');
    await expect(account).toContainText('Resets Jan 1, 2027');
    await expect(account).toContainText('Up to 3 of each item');
    await expect(account).toContainText('Staff Uniforms unlocked');
    await expect(account.locator('.ssa-history__line').first()).toBeVisible();

    const bag = page.locator('[data-staff-bag]');
    await expect(bag).toContainText('Paid from your allowance');
    await expect(bag).toContainText('$12.00 left after this order');
  });

  test('the compact team store card on the home page shows what is left and links to the staff collection', async ({
    page,
    baseURL,
  }) => {
    await serveShop(page, baseURL ?? '', HANA);
    await page.goto(`${SHOP}/`);
    const card = page.locator('[data-staff-allowance]');
    await expect(card.getByRole('heading', { name: 'Team store' })).toBeVisible();
    await expect(card).toContainText('$177.00');
    await expect(card).toContainText('left to spend this quarter');
    await expect(card.getByRole('link', { name: 'Shop the staff collection' })).toHaveAttribute(
      'href',
      '/collections/staff',
    );
    await expect(card.locator('.ssa-history__line')).toHaveCount(0);
  });

  test('the blocks stay hidden for a signed-out shopper', async ({ page, baseURL }) => {
    await serveShop(page, baseURL ?? '', null);
    await page.goto(`${SHOP}/account`);
    await page.waitForLoadState('networkidle');
    await expect(page.locator('[data-staff-allowance]')).toBeHidden();
    await expect(page.locator('[data-staff-bag]')).toBeHidden();
    await page.goto(`${SHOP}/`);
    await page.waitForLoadState('networkidle');
    await expect(page.locator('[data-staff-allowance]')).toBeHidden();
  });

  test('Add to cart is hidden from shoppers outside the group, with the checkout message', async ({
    page,
    baseURL,
  }) => {
    await serveShop(page, baseURL ?? '', null);
    await page.goto(`${SHOP}/products/chef-jacket`);
    await expect(page.getByText('Sign in with an eligible account to buy Chef jacket.')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Add to cart' })).toBeHidden();
  });

  test('staff keep Add to cart and see what they have left', async ({ page, baseURL }) => {
    await serveShop(page, baseURL ?? '', HANA);
    await page.goto(`${SHOP}/products/chef-jacket`);
    const pill = page.getByRole('link', { name: '$177.00 to spend' });
    await expect(pill).toHaveAttribute('href', '/account');
    // The pill sits on <body>, outside the embed that holds the accent colour, and must still wear it.
    await expect(pill).toHaveCSS('background-color', 'rgb(47, 93, 75)');
    await expect(pill).toHaveCSS('color', 'rgb(255, 255, 255)');
    await expect(page.getByRole('button', { name: 'Add to cart' })).toBeVisible();
  });
});
