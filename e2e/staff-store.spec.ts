import { button, checkbox, expect, field, polarisReady, select, test } from './fixtures';

test.describe('setting up a staff store from an empty shop', () => {
  test.beforeEach(async ({ demo }) => {
    await demo.reset('empty');
  });

  test('create a group, add an access rule, import employees, then find it all in the audit log', async ({ page }) => {
    await page.goto('/app');
    await polarisReady(page);
    await expect(page.getByText('Set up your staff store')).toBeVisible();

    // 1. A group with an allowance and order limits.
    await page.goto('/app/groups/new');
    await polarisReady(page);
    await field(page, 'name').fill('Warehouse team');
    await field(page, 'customerTag').fill('warehouse');
    await select(page, 'period').selectOption('MONTH');
    await field(page, 'allowance').fill('250');
    await field(page, 'maxQuantityPerProduct').fill('2');
    await field(page, 'maxOrderValue').fill('400.00');
    await button(page, 'Create group').click();
    await expect(page).toHaveURL(/\/app\/groups$/);
    const row = page.locator('s-table-row', { hasText: 'Warehouse team' });
    await expect(row).toContainText('$250.00 / month');
    await expect(row).toContainText('2 per product, $400.00 per order');

    // 2. An access rule keeping a collection for that tag.
    await page.goto('/app/rules/new');
    await polarisReady(page);
    await field(page, 'name').fill('Uniforms for the warehouse');
    await checkbox(page, 'Staff Uniforms').check();
    await expect(field(page, 'allowedTags')).toHaveValue('warehouse');
    await field(page, 'message').fill('Uniforms are for the warehouse team. Sign in to buy {product}.');
    await button(page, 'Create rule').click();
    await expect(page).toHaveURL(/\/app\/rules$/);
    await expect(page.locator('s-table-row', { hasText: 'Uniforms for the warehouse' })).toContainText(
      'Staff Uniforms',
    );

    // 3. Employees from a CSV file: two existing Shopify customers and one new one.
    await page.goto('/app/employees/import');
    await polarisReady(page);
    await page.locator('input[type="file"][name="file"]').setInputFiles({
      name: 'warehouse.csv',
      mimeType: 'text/csv',
      buffer: Buffer.from(
        [
          'email,first_name,last_name,group',
          'ben.okafor@fernhill.example,Ben,Okafor,Warehouse team',
          'chloe.martin@fernhill.example,Chloe,Martin,warehouse',
          'sam.lee@fernhill.example,Sam,Lee,Warehouse team',
        ].join('\n'),
      ),
    });
    await button(page, 'Check the file').click();
    await expect(page.getByText('3 employees ready to import')).toBeVisible();
    await checkbox(page, 'Create Shopify customers for emails that have no account yet').check();
    await button(page, 'Import 3 employees').click();
    await expect(page.getByText('Imported: 3 new, 0 updated, 0 unchanged')).toBeVisible();
    await expect(page.getByText('2 linked to existing Shopify customers, 1 Shopify customer created')).toBeVisible();

    await page.goto('/app/employees');
    await polarisReady(page);
    await expect(page.locator('s-table-row')).toHaveCount(3);
    await expect(page.locator('s-table-row', { hasText: 'Sam Lee' })).toContainText('$250.00');

    // 4. The audit log has every step, newest first.
    await page.goto('/app/audit');
    await polarisReady(page);
    const entries = page.locator('s-table-row');
    await expect(entries.nth(0)).toContainText('Imported 3 rows: 3 new, 0 updated, 1 Shopify customer created');
    await expect(entries.nth(1)).toContainText(
      'Created access rule Uniforms for the warehouse: Staff Uniforms only for warehouse',
    );
    await expect(entries.nth(2)).toContainText(
      'Created group Warehouse team for customers tagged "warehouse" ($250.00 per month)',
    );
  });

  test('a CSV with problems shows them per line and imports nothing', async ({ page }) => {
    // A tag no demo customer carries yet, so the group starts without employees.
    await page.goto('/app/groups/new');
    await polarisReady(page);
    await field(page, 'name').fill('Bar team');
    await field(page, 'customerTag').fill('bar');
    await button(page, 'Create group').click();
    await expect(page).toHaveURL(/\/app\/groups$/);

    await page.goto('/app/employees/import');
    await polarisReady(page);
    await field(page, 'csv').fill(
      'email,group\nnot-an-email,Bar team\nana.silva@fernhill.example,Kitchen\nben.okafor@fernhill.example,bar',
    );
    await button(page, 'Check the file').click();
    await expect(page.getByText('2 problems to fix first')).toBeVisible();
    await expect(page.getByText('Line 2, email: "not-an-email" is not an email address')).toBeVisible();
    await expect(page.getByText('Line 3, group: No group is called "Kitchen"')).toBeVisible();
    await expect(button(page, 'Import 1 employee')).toHaveAttribute('disabled', /.*/);

    await page.goto('/app/employees');
    await polarisReady(page);
    await expect(page.getByText('No employees yet')).toBeVisible();
  });

  test('form problems are shown on the field', async ({ page }) => {
    await page.goto('/app/groups/new');
    await polarisReady(page);
    await field(page, 'name').fill('Staff');
    await field(page, 'customerTag').fill('#staff');
    await field(page, 'allowance').fill('12.345');
    await button(page, 'Create group').click();
    await expect(page.locator('s-text-field[name="customerTag"]')).toHaveAttribute('error', /letters, numbers/);
    await expect(page.locator('s-text-field[name="allowance"]')).toHaveAttribute(
      'error',
      'The allowance must be an amount like 500.00',
    );
  });
});

test.describe('the demo store', () => {
  test.beforeEach(async ({ demo }) => {
    await demo.reset('seeded');
  });

  test('the checkout preview shows what a shopper would be told', async ({ page }) => {
    await page.goto('/app/preview');
    await polarisReady(page);
    await button(page, 'Check this cart').click();
    const result = page.locator('s-banner', { hasText: 'Checkout is blocked' });
    await expect(result).toContainText('Coffee beans 5 kg is sold to trade accounts only.');
    await expect(result).toContainText('You can buy at most 3 of Chef jacket per order (you have 4).');
    await expect(result).toContainText('Staff orders are limited to $300.00. This cart is $330.00.');

    await select(page, 'customer').selectOption({ label: 'Marco Bianchi (Trade gold)' });
    await field(page, 'quantity0').fill('1');
    await field(page, 'title0').fill('Apron');
    await select(page, 'collection0').selectOption({ label: 'Winter Collection' });
    await button(page, 'Check this cart').click();
    await expect(page.locator('s-banner', { hasText: 'Checkout goes through' })).toBeVisible();
  });

  test('a top-up shows on the employee page and in the audit log', async ({ page }) => {
    await page.goto('/app/employees?q=elena');
    await polarisReady(page);
    await page.locator('s-link', { hasText: 'Elena Rossi' }).click();
    await expect(page.locator('s-page[heading="Elena Rossi"]')).toBeVisible();
    await field(page, 'amount').fill('40');
    await field(page, 'note').fill('Winter boots');
    await button(page, /^Save$/).click();
    await expect(page.locator('s-table-row').first()).toContainText('Top-up');
    await expect(page.locator('s-table-row').first()).toContainText('Winter boots');
    await expect(page.locator('s-table-row').first()).toContainText('$40.00');

    await page.goto('/app/audit?subject=employee');
    await polarisReady(page);
    await expect(page.locator('s-table-row').first()).toContainText('Topped up elena.rossi@fernhill.example by $40.00');
  });

  test('turning checkout rules off is shown on the overview', async ({ page }) => {
    await page.goto('/app/settings');
    await polarisReady(page);
    page.once('dialog', (dialog) => void dialog.accept());
    await button(page, 'Turn checkout rules off').click();
    await expect(button(page, 'Turn checkout rules on')).toBeVisible();
    await page.goto('/app');
    await polarisReady(page);
    await expect(page.locator('s-banner[heading="Checkout rules are off"]')).toBeVisible();
  });
});
