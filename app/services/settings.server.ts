// The settings page: what checkout does, periods, emails and the wording of checkout messages. Also the
// first-run setup guide, whose steps tick themselves off from the store's data.

import type { EnforcementMode, Shop } from '@prisma/client';
import prisma from '../db.server';
import { DEFAULT_MESSAGES, MESSAGE_KEYS, type MessageKey } from '../../shared/messages';
import { storedMessages } from '../lib/function-config-builder';
import type { FieldErrors, SettingsInput } from '../lib/forms';
import { periodWindowAt } from '../lib/time-zones';
import type { AdminClient } from './admin-client.server';
import { pushSnapshotsQuietly } from './allowances.server';
import { audit } from './audit.server';
import { bumpConfigVersion, pushFunctionConfigQuietly, setEnforcementMode } from './sync.server';

export type SettingsResult = { ok: true; shop: Shop } | { ok: false; errors: FieldErrors };

const MONTHS = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];

export async function saveSettings(
  shop: Shop,
  admin: AdminClient,
  actor: string,
  input: SettingsInput,
): Promise<SettingsResult> {
  if (input.quarterStartMonth !== shop.quarterStartMonth) {
    // Moving the quarter would split this quarter's spending across two period keys.
    const groups = await prisma.group.findMany({ where: { shopDomain: shop.domain, period: 'QUARTER' } });
    for (const group of groups) {
      const key = periodWindowAt(new Date(), shop.timezone, 'QUARTER', shop.quarterStartMonth).key;
      const used = await prisma.ledgerEntry.count({
        where: { shopDomain: shop.domain, periodKey: key, employee: { groupId: group.id } },
      });
      if (used > 0) {
        return {
          ok: false,
          errors: {
            quarterStartMonth: `${group.name} already has orders or top-ups this quarter. Change it when the quarter ends.`,
          },
        };
      }
    }
  }

  // Only wording that differs from the default is kept, so improved defaults reach stores that never changed them.
  const before = storedMessages(shop.checkoutMessages);
  const messages: Partial<Record<MessageKey, string>> = {};
  for (const key of MESSAGE_KEYS) {
    const text = input.messages[key] ?? before[key];
    if (text !== undefined && text !== DEFAULT_MESSAGES[key]) messages[key] = text;
  }
  const changed: string[] = [];
  if (input.quarterStartMonth !== shop.quarterStartMonth) {
    changed.push(`quarters start in ${MONTHS[input.quarterStartMonth - 1] ?? ''}`);
  }
  if (input.countRefunds !== shop.countRefunds) {
    changed.push(input.countRefunds ? 'refunds give money back' : 'refunds no longer give money back');
  }
  if (input.lowBalanceEmail !== shop.lowBalanceEmail)
    changed.push(`low-balance email ${input.lowBalanceEmail ? 'on' : 'off'}`);
  if (input.accountBlockEnabled !== shop.accountBlockEnabled) {
    changed.push(`balance on the account page ${input.accountBlockEnabled ? 'on' : 'off'}`);
  }
  const reworded = MESSAGE_KEYS.filter((key) => (before[key] ?? '') !== (messages[key] ?? ''));
  if (reworded.length)
    changed.push(`reworded ${String(reworded.length)} checkout ${reworded.length === 1 ? 'message' : 'messages'}`);

  let updated = await prisma.$transaction(async (tx) => {
    const saved = await tx.shop.update({
      where: { domain: shop.domain },
      data: {
        quarterStartMonth: input.quarterStartMonth,
        countRefunds: input.countRefunds,
        lowBalanceEmail: input.lowBalanceEmail,
        accountBlockEnabled: input.accountBlockEnabled,
        checkoutMessages: messages,
      },
    });
    if (changed.length) {
      await audit(tx, shop.domain, {
        actor,
        action: 'settings.updated',
        subjectType: 'shop',
        summary: `Changed settings: ${changed.join(', ')}`,
      });
      await bumpConfigVersion(shop.domain, tx);
    }
    return saved;
  });

  if (input.enforcementMode !== currentMode(shop)) {
    updated = await setEnforcementMode(updated, admin, actor, input.enforcementMode);
  } else if (changed.length) {
    await pushFunctionConfigQuietly(updated, admin);
  }
  if (input.countRefunds !== shop.countRefunds || input.quarterStartMonth !== shop.quarterStartMonth) {
    await pushSnapshotsQuietly(updated, admin, {});
  }
  return { ok: true, shop: updated };
}

/**
 * What checkout does right now. The stored mode only counts while the validation runs in the store, so a
 * shop whose validation was switched off reads as Off and choosing Block turns it back on.
 */
export function currentMode(shop: Pick<Shop, 'enforcementMode' | 'validationEnabled'>): EnforcementMode {
  return shop.validationEnabled ? shop.enforcementMode : 'OFF';
}

export interface SetupStep {
  key: 'group' | 'rule' | 'employees' | 'preview' | 'checkout';
  done: boolean;
}

/** The setup guide's five steps, each ticked off by real data. */
export async function setupSteps(shop: Shop): Promise<SetupStep[]> {
  const [groups, rules, employees] = await Promise.all([
    prisma.group.count({ where: { shopDomain: shop.domain } }),
    prisma.accessRule.count({ where: { shopDomain: shop.domain } }),
    prisma.employee.count({ where: { shopDomain: shop.domain, status: { not: 'REDACTED' } } }),
  ]);
  return [
    { key: 'group', done: groups > 0 },
    { key: 'rule', done: rules > 0 },
    { key: 'employees', done: employees > 0 },
    { key: 'preview', done: shop.previewTriedAt !== null },
    { key: 'checkout', done: currentMode(shop) !== 'OFF' },
  ];
}

/**
 * The guide shows until it is skipped or every step is done. Finishing it is recorded, so turning checkout
 * rules off later, or deleting the last rule, does not bring a set-up store back to the guide.
 * It runs in the Overview's loader, so the write happens once at most and never overwrites a skip.
 */
export async function showSetupGuide(shop: Shop): Promise<{ show: boolean; steps: SetupStep[] }> {
  const steps = await setupSteps(shop);
  if (shop.setupDismissedAt !== null) return { show: false, steps };
  if (steps.some((step) => !step.done)) return { show: true, steps };
  await prisma.shop.updateMany({
    where: { domain: shop.domain, setupDismissedAt: null },
    data: { setupDismissedAt: new Date() },
  });
  return { show: false, steps };
}

export async function dismissSetupGuide(shop: Shop, actor: string): Promise<void> {
  await prisma.shop.update({ where: { domain: shop.domain }, data: { setupDismissedAt: new Date() } });
  await audit(prisma, shop.domain, {
    actor,
    action: 'settings.guide_skipped',
    subjectType: 'shop',
    summary: 'Skipped the setup guide',
  });
}

/** Ticks the guide's preview step. The preview's loader calls it; it writes once, the first time only. */
export async function markPreviewTried(shop: Shop): Promise<void> {
  if (shop.previewTriedAt) return;
  await prisma.shop.updateMany({
    where: { domain: shop.domain, previewTriedAt: null },
    data: { previewTriedAt: new Date() },
  });
}
