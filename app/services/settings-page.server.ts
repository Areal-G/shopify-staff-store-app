// What the settings page shows and what its buttons do. The rules for saving live in settings.server.

import type { EnforcementMode, Shop } from '@prisma/client';
import prisma from '../db.server';
import { DEFAULT_MESSAGES, MESSAGE_KEYS, MESSAGE_LABELS, type MessageKey } from '../../shared/messages';
import { dateTime, plural } from '../lib/format';
import { parseSettingsForm, type FieldErrors } from '../lib/forms';
import { storedMessages } from '../lib/function-config-builder';
import { AdminApiError, type AdminClient } from './admin-client.server';
import { accountBlockInTheme } from './admin-operations.server';
import { pushAllowanceSnapshots } from './allowances.server';
import { currentMode, saveSettings } from './settings.server';
import { pushFunctionConfig } from './sync.server';

export interface SettingsView {
  demo: boolean;
  mode: EnforcementMode;
  timezone: string;
  quarterStartMonth: number;
  countRefunds: boolean;
  lowBalanceEmail: boolean;
  newPeriodEmail: boolean;
  accountBlockEnabled: boolean;
  /** True when the live theme has the block, false when it does not, null when the theme could not be read. */
  accountBlockInTheme: boolean | null;
  messages: { key: MessageKey; label: string; value: string; placeholder: string }[];
  sync: { hasValidation: boolean; syncedAt: string | null; rulesNotSent: boolean; balancesNotSent: boolean };
  requests: { id: string; requestId: string; when: string; found: boolean }[];
}

export async function settingsView(shop: Shop, admin: AdminClient, demo: boolean): Promise<SettingsView> {
  const [requests, inTheme] = await Promise.all([
    prisma.dataRequest.findMany({ where: { shopDomain: shop.domain }, orderBy: { createdAt: 'desc' }, take: 20 }),
    themeHasAccountBlock(admin),
  ]);
  const stored = storedMessages(shop.checkoutMessages);
  return {
    demo,
    mode: currentMode(shop),
    timezone: shop.timezone,
    quarterStartMonth: shop.quarterStartMonth,
    countRefunds: shop.countRefunds,
    lowBalanceEmail: shop.lowBalanceEmail,
    newPeriodEmail: shop.newPeriodEmail,
    accountBlockEnabled: shop.accountBlockEnabled,
    accountBlockInTheme: inTheme,
    messages: MESSAGE_KEYS.map((key) => ({
      key,
      label: MESSAGE_LABELS[key],
      value: stored[key] ?? DEFAULT_MESSAGES[key],
      placeholder: DEFAULT_MESSAGES[key],
    })),
    sync: {
      hasValidation: shop.validationId !== null,
      syncedAt: shop.configSyncedAt ? dateTime(shop.configSyncedAt, shop.timezone) : null,
      rulesNotSent: shop.validationEnabled && shop.configSyncedAt === null,
      balancesNotSent: shop.validationEnabled && shop.snapshotsFailedAt !== null,
    },
    requests: requests.map((item) => ({
      id: item.id,
      requestId: item.requestId,
      when: dateTime(item.createdAt, shop.timezone),
      found: hasEmployee(item.payload),
    })),
  };
}

/** The theme check is a nicety: a store that has not granted theme access still gets its settings page. */
async function themeHasAccountBlock(admin: AdminClient): Promise<boolean | null> {
  try {
    return await accountBlockInTheme(admin);
  } catch (error) {
    if (error instanceof AdminApiError) return null;
    throw error;
  }
}

function hasEmployee(payload: unknown): boolean {
  return typeof payload === 'object' && payload !== null && 'employee' in payload && payload.employee !== null;
}

/** Sends the rules and every balance again, and clears the warning unless another balance failed meanwhile. */
export async function syncNow(shop: Shop, admin: AdminClient): Promise<number> {
  const startedAt = new Date();
  await pushFunctionConfig(shop, admin);
  const count = await pushAllowanceSnapshots(shop, admin);
  await prisma.shop.updateMany({
    where: { domain: shop.domain, snapshotsFailedAt: { lt: startedAt } },
    data: { snapshotsFailedAt: null },
  });
  return count;
}

export type SettingsActionResult =
  { ok: true; toast: string } | { ok: false; toast: string; errors: FieldErrors; status: 400 | 502 };

export async function runSettingsAction(
  shop: Shop,
  admin: AdminClient,
  actor: string,
  form: FormData,
): Promise<SettingsActionResult> {
  const intent = form.get('intent');
  try {
    if (intent === 'sync') {
      const count = await syncNow(shop, admin);
      return { ok: true, toast: `Rules and ${plural(count, 'allowance balance')} sent to your store` };
    }
    if (intent === 'save') {
      const parsed = parseSettingsForm(form);
      if (!parsed.ok) return { ok: false, toast: 'Check the highlighted fields', errors: parsed.errors, status: 400 };
      const saved = await saveSettings(shop, admin, actor, parsed.data);
      if (!saved.ok) return { ok: false, toast: 'Check the highlighted fields', errors: saved.errors, status: 400 };
      return { ok: true, toast: 'Settings saved' };
    }
  } catch (error) {
    if (!(error instanceof AdminApiError)) throw error;
    // Usually the Function is not deployed yet, or the store's plan does not run Functions from custom apps.
    return { ok: false, toast: error.message, errors: {}, status: 502 };
  }
  return { ok: false, toast: 'That button is not on this page', errors: {}, status: 400 };
}
