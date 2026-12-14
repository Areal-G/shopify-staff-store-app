import { expect, open, test } from './fixtures';

test.describe('setting up a staff store from an empty shop', () => {
  test.beforeEach(async ({ demo }) => {
    await demo.reset('empty');
  });

  test('create a group and a rule, import employees, then find it all in the audit log', async ({ page }) => {
    await open(page, '/app');
    await expect(page.getByRole('heading', { name: 'Welcome to Staff Store' })).toBeVisible();

    // 1. A group with an allowance and order limits.
    await open(page, '/app/groups/new');
    await page.getByLabel('Group name').fill('Warehouse team');
    await page.getByLabel('Customer tag').fill('warehouse');
    await page.getByLabel('Amount per person').fill('250');
    await page.getByRole('radio', { name: 'Month' }).check();
    await page.getByLabel('Most of one product').fill('2');
    await page.getByLabel('Largest order').fill('400');
    await page.getByRole('button', { name: 'Create group' }).click();
    await expect(page.getByRole('link', { name: 'Warehouse team' })).toBeVisible();

    // 2. An access rule that keeps a collection for that group.
    await open(page, '/app/rules/new');
    await page.locator('summary', { hasText: 'Groups:' }).click();
    await page.getByRole('checkbox', { name: /Warehouse team/ }).check();
    await page.locator('summary', { hasText: 'Collections:' }).click();
    await page.getByRole('checkbox', { name: /Staff Uniforms/ }).check();
    await page.getByRole('button', { name: 'Save rule' }).click();
    await expect(page).toHaveURL(/\/app\/rules$/);
    await expect(page.getByText('Only Warehouse team can buy from')).toBeVisible();

    // 3. Employees pasted as CSV rows: two existing customers and one new one.
    await open(page, '/app/employees/import');
    await page
      .getByLabel('Or paste the rows')
      .fill(
        [
          'email,first_name,last_name,group',
          'ben.okafor@fernhill.example,Ben,Okafor,Warehouse team',
          'chloe.martin@fernhill.example,Chloe,Martin,warehouse',
          'sam.lee@fernhill.example,Sam,Lee,Warehouse team',
        ].join('\n'),
      );
    await page.getByRole('button', { name: 'Check', exact: true }).click();
    await page.getByRole('button', { name: 'Import 3 people' }).click();
    await expect(page.getByRole('heading', { name: 'Imported pasted rows: 3 new, 0 updates' })).toBeVisible();

    await open(page, '/app/employees');
    await expect(page.getByRole('link', { name: 'Sam Lee' })).toBeVisible();

    // 4. The audit log has every step.
    await open(page, '/app/audit');
    await expect(page.getByText(/Imported pasted rows: 3 new/)).toBeVisible();
    await expect(page.getByText(/Created access rule/)).toBeVisible();
    await expect(page.getByText(/Created group Warehouse team/)).toBeVisible();
  });

  test('form problems are shown on the field', async ({ page }) => {
    await open(page, '/app/groups/new');
    await page.getByLabel('Group name').fill('Staff');
    await page.getByLabel('Customer tag').fill('#staff');
    await page.getByLabel('Amount per person').fill('12.345');
    await page.getByRole('button', { name: 'Create group' }).click();
    await expect(page.getByText(/letters, numbers/)).toBeVisible();
    await expect(page.getByText('The allowance must be an amount like 500.00')).toBeVisible();
  });
});

test.describe('the demo store', () => {
  test.beforeEach(async ({ demo }) => {
    await demo.reset('seeded');
  });

  test('an import row with a problem is fixed in place, then imported', async ({ page }) => {
    await open(page, '/app/employees/import');
    await page.getByLabel('Or paste the rows').fill('email,group\nquinn.doyle@mail,Staff\nsam.lee@mail.example,Staff');
    await page.getByRole('button', { name: 'Check', exact: true }).click();
    await expect(page.getByText('Fix this')).toBeVisible();
    await page.getByLabel('Email on line 2').fill('quinn.doyle@mail.example');
    await page.getByRole('button', { name: 'Check again' }).click();
    await page.getByRole('button', { name: 'Import 2 people' }).click();
    await expect(page.getByRole('heading', { name: 'Imported pasted rows: 2 new, 0 updates' })).toBeVisible();

    page.once('dialog', (dialog) => void dialog.accept());
    await page.getByRole('button', { name: 'Undo import' }).click();
    await expect(page.getByText('Import undone: 2 people back as before')).toBeVisible();
    await open(page, '/app/employees?q=sam.lee');
    await expect(page.getByText('sam.lee@mail.example')).toHaveCount(0);
  });

  test('the checkout preview shows what a shopper would be told', async ({ page }) => {
    await open(page, '/app/preview');
    await expect(page.getByRole('heading', { name: 'Checkout would stop this cart' })).toBeVisible();
    await expect(page.getByText('Coffee beans 5 kg is only available to trade customers.')).toBeVisible();
  });

  test('a top-up shows on the employee page, can be undone, and is in the audit log', async ({ page }) => {
    await open(page, '/app/employees?q=elena');
    await page.getByRole('link', { name: 'Elena Rossi' }).click();
    await expect(page.getByRole('heading', { name: 'Elena Rossi' })).toBeVisible();
    await page.getByLabel('Amount').fill('40');
    await page.getByLabel('Reason').fill('Winter boots');
    await page.getByRole('button', { name: 'Add $40.00' }).click();
    await expect(page.getByText('Winter boots').first()).toBeVisible();

    await open(page, '/app/audit');
    const topUp = page.locator('.row').filter({ hasText: /Topped up Elena Rossi by \$40\.00/ });
    await expect(topUp).toBeVisible();
    await topUp.getByRole('button', { name: 'Undo' }).click();
    await expect(page.getByText('Undone', { exact: true })).toBeVisible();
    await expect(page.getByText('Undid the $40.00 top-up for Elena Rossi')).toBeVisible();
    await expect(topUp.getByRole('button', { name: 'Undo' })).toHaveCount(0);
  });

  test('switching checkout off in Settings shows on the overview', async ({ page }) => {
    await open(page, '/app/settings');
    await page.getByRole('radio', { name: /^Off/ }).check();
    page.once('dialog', (dialog) => void dialog.accept());
    await page.getByRole('button', { name: 'Save' }).click();
    await expect(page.getByText('Settings saved')).toBeVisible();
    await open(page, '/app');
    await expect(
      page.getByText('Checkout rules are off: limits and access rules are saved but not checked'),
    ).toBeVisible();
  });
});
