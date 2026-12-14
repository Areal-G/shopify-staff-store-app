// Writes the README screenshots to docs/img and the portfolio slides to docs/portfolio. Run with
// `npm run screenshots`. Slide 3 states how many tests each suite has, so this file runs the Vitest suites
// and lists the browser tests to count them.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { Page } from '@playwright/test';
import { coverSlide, featuresSlide, previewSlide, type TestCounts } from './slides';
import { open, test } from './fixtures';
import { HANA, serveShop, SHOP } from './storefront';

const ROOT = path.join(import.meta.dirname, '..');
const IMG = path.join(ROOT, 'docs', 'img');
const PORTFOLIO = path.join(ROOT, 'docs', 'portfolio');
const DESKTOP = { width: 1440, height: 1080 };
const PHONE = { width: 390, height: 844 };

async function shot(page: Page, name: string, fullPage = true): Promise<Buffer> {
  await page.evaluate(() => document.fonts.ready);
  return page.screenshot({ path: path.join(IMG, `${name}.png`), fullPage });
}

function npx(args: string[]): string {
  return execFileSync('npx', args, { cwd: ROOT, encoding: 'utf8', shell: true, stdio: ['ignore', 'pipe', 'pipe'] });
}

function vitestCount(project: string): number {
  const file = path.join(mkdtempSync(path.join(tmpdir(), 'counts-')), 'report.json');
  npx(['vitest', 'run', '--project', project, '--reporter=json', `--outputFile=${file}`]);
  const report = JSON.parse(readFileSync(file, 'utf8')) as { numTotalTests: number };
  return report.numTotalTests;
}

function browserCount(): number {
  const total = /Total: (\d+) tests?/.exec(npx(['playwright', 'test', '--list', '--project', 'e2e']));
  if (!total?.[1]) throw new Error('Playwright did not print how many browser tests there are');
  return Number(total[1]);
}

test.describe.configure({ mode: 'serial' });

test('admin screenshots and the first two slides', async ({ page, demo }) => {
  await page.setViewportSize(DESKTOP);
  await demo.reset('fresh');
  await open(page, '/app');
  await shot(page, 'setup-guide');

  await demo.reset('seeded');
  await open(page, '/app');
  const overview = await shot(page, 'overview', false);

  await open(page, '/app/groups');
  await shot(page, 'groups');
  await page.getByRole('link', { name: 'Staff', exact: true }).click();
  await page.waitForURL(/\/app\/groups\/.+/);
  // As on the board: an edit waiting to be saved, so the Unsaved changes bar shows.
  await page.getByLabel('Amount per person').fill('550.00');
  await page.getByRole('region', { name: 'Unsaved changes' }).waitFor();
  await shot(page, 'group-edit');

  await open(page, '/app/rules');
  await shot(page, 'access-rules');

  await open(page, '/app/employees');
  await page
    .getByRole('checkbox', { name: /^Select (?!everyone)/ })
    .nth(0)
    .check();
  await page
    .getByRole('checkbox', { name: /^Select (?!everyone)/ })
    .nth(1)
    .check();
  await page.getByRole('form', { name: 'Bulk actions' }).waitFor();
  await shot(page, 'employees');
  await open(page, '/app/employees?q=hana');
  await page.getByRole('link', { name: 'Hana Kim' }).click();
  await page.waitForURL(/\/app\/employees\/.+/);
  await page.getByLabel('Amount', { exact: true }).fill('50.00');
  await page.getByLabel('Reason', { exact: true }).fill('Replacement apron');
  await shot(page, 'employee');

  await open(page, '/app/employees/import');
  await page
    .getByLabel('Or paste the rows')
    .fill(
      [
        'email,first_name,last_name,group',
        'kofi.mensah@fernhill.example,Kofi,Mensah,Staff',
        'lucia.fernandez@fernhill.example,Lucia,Fernandez,staff',
        'quinn.doyle@mail.example,Quinn,Doyle,Staff',
        'sam.lee@fernhill.example,Sam,Lee,Managers',
        'omar.haddad@fernhill.example,Omar,Haddad,Managers',
        'not-an-email,Pat,Jones,Staff',
      ].join('\n'),
    );
  await page.getByRole('button', { name: 'Check', exact: true }).click();
  await page.getByText('Fix this').first().waitFor();
  await shot(page, 'import-preview');

  await page.setViewportSize({ width: DESKTOP.width, height: 840 });
  await open(page, '/app/preview');
  await page.getByRole('heading', { name: 'Checkout would stop this cart' }).waitFor();
  const preview = await shot(page, 'checkout-preview', false);
  await page.setViewportSize(DESKTOP);

  await open(page, '/app/audit');
  await shot(page, 'audit-log');

  await open(page, '/app/settings');
  await shot(page, 'settings');

  await page.setViewportSize(PHONE);
  await open(page, '/app');
  await shot(page, 'mobile', false);

  await page.setViewportSize({ width: 1600, height: 1000 });
  await page.setContent(coverSlide(overview), { waitUntil: 'networkidle' });
  await page.screenshot({ path: path.join(PORTFOLIO, 'slide-1-cover.png') });
  await page.setContent(previewSlide(preview), { waitUntil: 'networkidle' });
  await page.screenshot({ path: path.join(PORTFOLIO, 'slide-2-checkout.png') });
});

test('the theme blocks in a stand-in storefront', async ({ page, demo, baseURL }) => {
  await demo.reset('seeded');
  await page.setViewportSize({ width: 1280, height: 860 });
  await serveShop(page, baseURL ?? '', HANA);
  await page.goto(`${SHOP}/account`);
  await page.locator('[data-staff-bag] .ssa-bar').waitFor();
  await shot(page, 'theme-blocks', false);
});

test('slide 3 with the test counts', async ({ page }) => {
  test.setTimeout(600_000);
  const counts: TestCounts = {
    unit: vitestCount('unit'),
    function: vitestCount('function'),
    integration: vitestCount('integration'),
    browser: browserCount(),
  };
  await page.setViewportSize({ width: 1600, height: 1000 });
  await page.setContent(featuresSlide(counts), { waitUntil: 'networkidle' });
  await page.screenshot({ path: path.join(PORTFOLIO, 'slide-3-features.png') });
});
