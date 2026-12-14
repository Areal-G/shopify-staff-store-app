// Writes the README screenshots to docs/img. Run with `npm run screenshots`.
import path from 'node:path';
import type { Page } from '@playwright/test';
import { button, field, polarisReady, test } from './fixtures';

const OUT = path.join(import.meta.dirname, '..', 'docs', 'img');

async function shot(page: Page, name: string) {
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: path.join(OUT, `${name}.png`), fullPage: true });
}

test('screenshots', async ({ page, demo }) => {
  await demo.reset('seeded');

  await page.goto('/app');
  await polarisReady(page);
  await shot(page, 'overview');

  await page.goto('/app/groups');
  await polarisReady(page);
  await shot(page, 'groups');

  await page.locator('s-link', { hasText: 'Staff' }).first().click();
  await page.waitForURL(/\/app\/groups\/.+/);
  await polarisReady(page);
  await shot(page, 'group-edit');

  await page.goto('/app/rules');
  await polarisReady(page);
  await shot(page, 'access-rules');

  await page.goto('/app/employees');
  await polarisReady(page);
  await shot(page, 'employees');

  await page.goto('/app/employees?q=hana');
  await polarisReady(page);
  await page.locator('s-link', { hasText: 'Hana Kim' }).click();
  await page.waitForURL(/\/app\/employees\/.+/);
  await polarisReady(page);
  await shot(page, 'employee');

  await page.goto('/app/employees/import');
  await polarisReady(page);
  await field(page, 'csv').fill(
    [
      'email,first_name,last_name,group',
      'kofi.mensah@fernhill.example,Kofi,Mensah,Staff',
      'lucia.fernandez@fernhill.example,Lucia,Fernandez,staff',
      'quinn.doyle@mail.example,Quinn,Doyle,Staff',
      'sam.lee@fernhill.example,Sam,Lee,Managers',
      'not-an-email,Pat,Jones,Staff',
    ].join('\n'),
  );
  await button(page, 'Check the file').click();
  await page.getByText('rows without problems').waitFor();
  await shot(page, 'import-preview');

  await page.goto('/app/preview');
  await polarisReady(page);
  await button(page, 'Check this cart').click();
  await page.locator('s-banner', { hasText: 'Checkout is blocked' }).waitFor();
  await shot(page, 'checkout-preview');

  await page.goto('/app/audit');
  await polarisReady(page);
  await shot(page, 'audit-log');

  await page.goto('/app/settings');
  await polarisReady(page);
  await shot(page, 'settings');
});
