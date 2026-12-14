// The mandatory privacy webhooks (customers/data_request, customers/redact, shop/redact).
// Shopify expects a 200 quickly and the work done within 30 days; here it is done at once.

import { Prisma } from '@prisma/client';
import { readImportChanges } from '../lib/import-changes';
import { audit } from './audit.server';
import { redactedCustomerMarker } from './membership.server';
import { customerGid, processOnce, type Delivery, type WebhookOutcome } from './webhooks.server';

export interface CustomerPrivacyPayload {
  shop_domain?: string;
  customer?: { id?: number | string; email?: string | null };
  data_request?: { id?: number | string };
  orders_requested?: (number | string)[];
  orders_to_redact?: (number | string)[];
}

async function findEmployee(tx: Prisma.TransactionClient, shopDomain: string, payload: CustomerPrivacyPayload) {
  const customerId = customerGid(payload.customer?.id);
  const email = payload.customer?.email?.trim().toLowerCase();
  if (customerId) {
    const byId = await tx.employee.findUnique({ where: { shopDomain_customerId: { shopDomain, customerId } } });
    if (byId) return byId;
  }
  return email ? tx.employee.findUnique({ where: { shopDomain_email: { shopDomain, email } } }) : null;
}

/**
 * Keeps a copy of everything held on the customer for the store owner, who downloads it from Settings and
 * passes it on. Nothing is sent back in the webhook response, as Shopify asks.
 */
export async function handleCustomerDataRequest(
  delivery: Delivery,
  payload: CustomerPrivacyPayload,
): Promise<WebhookOutcome> {
  return processOnce(delivery, async (tx) => {
    const shop = await tx.shop.findUnique({ where: { domain: delivery.shop } });
    if (!shop) return 'ignored';
    const employee = await findEmployee(tx, shop.domain, payload);
    const ledger = employee
      ? await tx.ledgerEntry.findMany({ where: { employeeId: employee.id }, orderBy: { createdAt: 'asc' } })
      : [];
    const requestId = String(payload.data_request?.id ?? delivery.id);
    const data = employee
      ? {
          employee: {
            email: employee.email,
            firstName: employee.firstName,
            lastName: employee.lastName,
            customerId: employee.customerId,
            tags: employee.tags,
            status: employee.status,
            createdAt: employee.createdAt.toISOString(),
          },
          allowanceLedger: ledger.map((entry) => ({
            date: entry.createdAt.toISOString(),
            period: entry.periodKey,
            kind: entry.kind,
            amountCents: entry.amountCents,
            currency: entry.currency,
            order: entry.orderName,
            note: entry.note,
          })),
        }
      : { employee: null, note: 'The app holds no data on this customer.' };
    await tx.dataRequest.upsert({
      where: { shopDomain_requestId: { shopDomain: shop.domain, requestId } },
      create: { shopDomain: shop.domain, requestId, customerId: customerGid(payload.customer?.id), payload: data },
      update: { payload: data },
    });
    await audit(tx, shop.domain, {
      actor: 'webhook:customers/data_request',
      action: 'privacy.data_requested',
      subjectType: 'privacy',
      subjectId: requestId,
      summary: employee
        ? 'A customer asked for their data; a copy is ready under Settings > Privacy requests'
        : 'A customer asked for their data; the app holds none',
    });
    return 'processed';
  });
}

/** Drops the person from every stored import, so an undo can never bring their details back. */
async function forgetInImports(tx: Prisma.TransactionClient, shopDomain: string, employeeId: string) {
  const batches = await tx.importBatch.findMany({
    where: { shopDomain, changes: { array_contains: [{ employeeId }] } },
  });
  for (const batch of batches) {
    // A batch that cannot be read cannot be undone either, so nothing of it is worth keeping.
    const changes = readImportChanges(batch.changes) ?? [];
    await tx.importBatch.update({
      where: { id: batch.id },
      data: {
        changes: changes.filter((change) => change.employeeId !== employeeId) as unknown as Prisma.InputJsonValue,
      },
    });
  }
}

/**
 * Removes the customer's personal data: name, email, tags and notes. Amounts stay in the ledger (they are
 * the store's books) but no longer point at a person.
 */
export async function handleCustomerRedact(
  delivery: Delivery,
  payload: CustomerPrivacyPayload,
): Promise<WebhookOutcome> {
  return processOnce(delivery, async (tx) => {
    const shop = await tx.shop.findUnique({ where: { domain: delivery.shop } });
    if (!shop) return 'ignored';
    const payloadCustomerId = customerGid(payload.customer?.id);
    // Copies prepared for earlier data requests go whether or not the customer was an employee.
    const customerIds = [payloadCustomerId].filter((id): id is string => id !== null);
    const employee = await findEmployee(tx, shop.domain, payload);
    if (employee?.customerId) customerIds.push(employee.customerId);
    const removedCopies = await tx.dataRequest.deleteMany({
      where: { shopDomain: shop.domain, customerId: { in: customerIds } },
    });
    if (!employee) return removedCopies.count > 0 ? 'processed' : 'ignored';
    const linkedTo = employee.customerId ?? payloadCustomerId;
    await tx.employee.update({
      where: { id: employee.id },
      data: {
        email: null,
        firstName: null,
        lastName: null,
        // Only a one-way hash stays, so later webhooks for this customer are ignored (see membership.server).
        customerId: linkedTo ? redactedCustomerMarker(linkedTo) : null,
        tags: [],
        groupId: null,
        status: 'REDACTED',
        redactedAt: new Date(),
      },
    });
    await tx.ledgerEntry.updateMany({ where: { employeeId: employee.id }, data: { note: null } });
    // Every event that names a person is filed under them, or carries their id when filed under a rule.
    await tx.auditEvent.updateMany({
      where: {
        shopDomain: shop.domain,
        OR: [
          { subjectType: 'employee', subjectId: employee.id },
          { detail: { path: ['employeeId'], equals: employee.id } },
        ],
      },
      data: { summary: 'Details removed at the customer’s request', detail: Prisma.DbNull },
    });
    await tx.emailMessage.deleteMany({
      where: {
        shopDomain: shop.domain,
        OR: [{ employeeId: employee.id }, ...(employee.email ? [{ to: employee.email }] : [])],
      },
    });
    await forgetInImports(tx, shop.domain, employee.id);
    await audit(tx, shop.domain, {
      actor: 'webhook:customers/redact',
      action: 'privacy.customer_redacted',
      subjectType: 'privacy',
      subjectId: employee.id,
      summary: 'Removed a customer’s personal data at their request',
    });
    return 'processed';
  });
}

/**
 * 48 hours after uninstall: everything stored for the shop goes. A shop that is installed (no app/uninstalled
 * since its last install) is never deleted, whatever the request says.
 */
export async function handleShopRedact(delivery: Delivery): Promise<WebhookOutcome> {
  return processOnce(delivery, async (tx) => {
    const shop = await tx.shop.findUnique({ where: { domain: delivery.shop } });
    if (shop && !shop.uninstalledAt) {
      console.warn(`[privacy] shop/redact for ${delivery.shop}, which is installed; nothing was deleted`);
      return 'ignored';
    }
    await tx.session.deleteMany({ where: { shop: delivery.shop } });
    const deleted = await tx.shop.deleteMany({ where: { domain: delivery.shop } });
    // The delivery log is the last trace of the shop; keep only this delivery's row, which makes a retry a no-op.
    await tx.webhookDelivery.deleteMany({ where: { shopDomain: delivery.shop, id: { not: delivery.id } } });
    return deleted.count > 0 ? 'processed' : 'ignored';
  });
}
