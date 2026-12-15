// The public demo is open to anyone, so one visitor must not be able to fill the server's memory. Request bodies
// are already capped (CSV files at 1 MB, forms in readFormWithin); these caps stop the number of rows from
// growing without end between two hourly resets. Each is far above what trying the app needs.

import prisma from '../db.server';
import { isPublicDemo } from './demo-mode.server';

export const PUBLIC_DEMO_LIMITS = {
  groups: 20,
  rules: 30,
  employees: 500,
  /** Rows in one CSV import. */
  importRows: 200,
} as const;

const RESET_HINT = 'Delete one first, or reset the sample data in Settings.';

/** Why a new group or rule cannot be added in the public demo, or null when it can (and always outside it). */
export async function publicDemoCreateLimit(kind: 'group' | 'rule', shopDomain: string): Promise<string | null> {
  if (!isPublicDemo()) return null;
  if (kind === 'group') {
    const count = await prisma.group.count({ where: { shopDomain } });
    return count >= PUBLIC_DEMO_LIMITS.groups
      ? `This shop keeps at most ${PUBLIC_DEMO_LIMITS.groups} groups. ${RESET_HINT}`
      : null;
  }
  const count = await prisma.accessRule.count({ where: { shopDomain } });
  return count >= PUBLIC_DEMO_LIMITS.rules
    ? `This shop keeps at most ${PUBLIC_DEMO_LIMITS.rules} access rules. ${RESET_HINT}`
    : null;
}

/**
 * Why a file of `lineCount` rows, of which `rows` are ready to import, cannot be imported in the public demo, or null
 * when it can (and always outside it).
 */
export async function publicDemoImportLimit(
  shopDomain: string,
  lineCount: number,
  rows: readonly { email: string }[],
): Promise<string | null> {
  if (!isPublicDemo()) return null;
  if (lineCount > PUBLIC_DEMO_LIMITS.importRows) {
    return `This shop imports at most ${PUBLIC_DEMO_LIMITS.importRows} rows at a time; this file has ${lineCount}.`;
  }
  const emails = [...new Set(rows.map((row) => row.email))];
  const known = await prisma.employee.count({ where: { shopDomain, email: { in: emails } } });
  const total = await prisma.employee.count({ where: { shopDomain } });
  if (total + emails.length - known > PUBLIC_DEMO_LIMITS.employees) {
    return (
      `This shop keeps at most ${PUBLIC_DEMO_LIMITS.employees} employees and has ${total}. ` +
      'Import fewer people, or reset the sample data in Settings.'
    );
  }
  return null;
}
