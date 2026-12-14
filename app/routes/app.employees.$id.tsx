import { randomUUID } from 'node:crypto';
import { useEffect } from 'react';
import type { ActionFunctionArgs, LoaderFunctionArgs } from 'react-router';
import { data, Form, useActionData, useLoaderData, useNavigation } from 'react-router';
import { dateTime, money, period, personName } from '../lib/format';
import { parseEntryForm, type FieldErrors } from '../lib/forms';
import { showToast } from '../lib/toast';
import {
  addManualEntry,
  LEDGER_KIND_LABEL,
  needsSettling,
  resolveUnknownStoreCredit,
} from '../services/allowances.server';
import { periodKeyLabel } from '../../shared/periods';
import { requireAdmin } from '../services/context.server';
import { getEmployee, removeAccess } from '../services/employees.server';

export const loader = async ({ request, params }: LoaderFunctionArgs) => {
  const { shop, demo } = await requireAdmin(request);
  const found = await getEmployee(shop, params.id ?? '');
  if (!found) throw new Response('Employee not found', { status: 404 });
  const { employee, ledger, balance } = found;
  const summary = balance?.summary;
  return {
    currency: shop.currency,
    demo,
    // A fresh key per page load: submitting the same form twice records one entry.
    idempotencyKey: randomUUID(),
    employee: {
      id: employee.id,
      name: personName(employee),
      email: employee.email,
      customerId: employee.customerId,
      customerNumber: employee.customerId?.split('/').pop() ?? null,
      tags: employee.tags,
      status: employee.status,
      group: employee.group && {
        id: employee.group.id,
        name: employee.group.name,
        hasAllowance: employee.group.allowanceCents !== null,
        storeCredit: employee.group.issueStoreCredit,
      },
    },
    balance: summary && {
      period: employee.group ? period(balance.periodKey, employee.group.period) : balance.periodKey,
      renews: dateTime(balance.window.end, shop.timezone),
      allowance: summary.allowanceCents === null ? null : money(summary.allowanceCents, shop.currency),
      topUps: money(summary.topUpsCents + summary.adjustmentsCents, shop.currency),
      spent: money(summary.spentCents - summary.refundsCents, shop.currency),
      remaining: summary.remainingCents === null ? null : money(summary.remainingCents, shop.currency),
      overspent: summary.overspent,
    },
    ledger: ledger.map((entry) => ({
      id: entry.id,
      when: dateTime(entry.createdAt, shop.timezone),
      kind: LEDGER_KIND_LABEL[entry.kind],
      amount: money(entry.amountCents, entry.currency),
      period: periodKeyLabel(entry.periodKey),
      order: entry.orderName,
      note: entry.note,
      storeCredit: entry.storeCreditStatus,
      settle: needsSettling(entry),
    })),
  };
};

type Result = { errors: FieldErrors } | { toast: string; isError?: boolean };

export const action = async ({ request, params }: ActionFunctionArgs) => {
  const { shop, admin, actor, redirect } = await requireAdmin(request);
  const id = params.id ?? '';
  const form = await request.formData();
  const intent = form.get('intent');

  if (intent === 'remove-access') {
    await removeAccess(shop, admin, actor, id);
    return redirect(`/app/employees/${id}?toast=access-removed`);
  }

  if (intent === 'resolve') {
    const outcome = form.get('outcome') === 'ISSUED' ? 'ISSUED' : 'FAILED';
    const value = form.get('entryId');
    const entryId = typeof value === 'string' ? value : '';
    const done = await resolveUnknownStoreCredit(shop, admin, actor, entryId, outcome);
    return data<Result>({ toast: done ? 'Store credit entry updated' : 'That entry was already settled' });
  }

  const parsed = parseEntryForm(form, shop.currency);
  if (!parsed.ok) return data<Result>({ errors: parsed.errors }, { status: 400 });
  const result = await addManualEntry(shop, admin, actor, { employeeId: id, ...parsed.data });
  if (!result.ok) return data<Result>({ errors: { amountCents: result.message } }, { status: 400 });
  if (result.storeCredit && result.storeCredit !== 'ISSUED') {
    return data<Result>({
      toast:
        result.storeCredit === 'FAILED'
          ? `Saved, but Shopify refused the store credit: ${result.message ?? ''}`
          : 'Saved. Shopify did not confirm the store credit; check it below.',
      isError: true,
    });
  }
  return data<Result>({ toast: result.duplicate ? 'Already saved' : 'Saved' });
};

const STORE_CREDIT_BADGE = {
  ISSUED: <s-badge tone="success">Store credit sent</s-badge>,
  PENDING: <s-badge tone="warning">Store credit pending</s-badge>,
  UNKNOWN: <s-badge tone="warning">Check in Shopify</s-badge>,
  FAILED: <s-badge tone="critical">Store credit failed</s-badge>,
} as const;

export default function EmployeePage() {
  const { employee, balance, ledger, currency, idempotencyKey, demo } = useLoaderData<typeof loader>();
  const result = useActionData<typeof action>();
  const busy = useNavigation().state !== 'idle';
  const errors: FieldErrors = result && 'errors' in result ? result.errors : {};

  useEffect(() => {
    if (result && 'toast' in result) showToast(result.toast, { isError: result.isError ?? false });
  }, [result]);

  return (
    <s-page heading={employee.name}>
      <s-link slot="breadcrumb-actions" href="/app/employees">
        Employees
      </s-link>
      <s-query-container>
        <s-grid gridTemplateColumns="@container (inline-size <= 720px) 1fr, 2fr 1fr" gap="base">
          <s-stack gap="base">
            <s-section heading={balance ? `Allowance, ${balance.period}` : 'Allowance'}>
              {!employee.group ? (
                <s-paragraph>Not in a group, so no allowance or limits apply.</s-paragraph>
              ) : !balance?.allowance ? (
                <s-paragraph>{employee.group.name} has no spending cap. Orders are still recorded.</s-paragraph>
              ) : (
                <s-query-container>
                  <s-grid gridTemplateColumns="@container (inline-size <= 480px) 1fr 1fr, 1fr 1fr 1fr 1fr" gap="base">
                    <s-stack gap="small-500">
                      <s-text color="subdued">Allowance</s-text>
                      <s-text type="strong">{balance.allowance}</s-text>
                    </s-stack>
                    <s-stack gap="small-500">
                      <s-text color="subdued">Top-ups and corrections</s-text>
                      <s-text type="strong">{balance.topUps}</s-text>
                    </s-stack>
                    <s-stack gap="small-500">
                      <s-text color="subdued">Spent</s-text>
                      <s-text type="strong">{balance.spent}</s-text>
                    </s-stack>
                    <s-stack gap="small-500">
                      <s-text color="subdued">Remaining</s-text>
                      <s-text type="strong" tone={balance.overspent ? 'critical' : undefined}>
                        {balance.remaining}
                      </s-text>
                    </s-stack>
                  </s-grid>
                </s-query-container>
              )}
              {balance?.allowance && (
                <s-box paddingBlockStart="base">
                  <s-text color="subdued">Renews {balance.renews}.</s-text>
                </s-box>
              )}
            </s-section>

            <s-section heading="History" padding="none">
              {ledger.length === 0 ? (
                <s-box padding="base">
                  <s-paragraph color="subdued">No orders or top-ups yet.</s-paragraph>
                </s-box>
              ) : (
                <s-table>
                  <s-table-header-row>
                    <s-table-header listSlot="primary">What</s-table-header>
                    <s-table-header>When</s-table-header>
                    <s-table-header>Period</s-table-header>
                    <s-table-header format="currency">Amount</s-table-header>
                  </s-table-header-row>
                  <s-table-body>
                    {ledger.map((entry) => (
                      <s-table-row key={entry.id}>
                        <s-table-cell>
                          <s-stack gap="small-500">
                            <s-text>
                              {entry.kind}
                              {entry.order ? ` ${entry.order}` : ''}
                            </s-text>
                            {entry.note && <s-text color="subdued">{entry.note}</s-text>}
                            {entry.storeCredit && STORE_CREDIT_BADGE[entry.storeCredit]}
                            {entry.settle && (
                              <s-stack direction="inline" gap="small-200">
                                {(['ISSUED', 'FAILED'] as const).map((outcome) => (
                                  <Form method="post" key={outcome}>
                                    <input type="hidden" name="intent" value="resolve" />
                                    <input type="hidden" name="entryId" value={entry.id} />
                                    <input type="hidden" name="outcome" value={outcome} />
                                    <s-button type="submit" variant="tertiary">
                                      {outcome === 'ISSUED' ? 'It is in Shopify' : 'It is not'}
                                    </s-button>
                                  </Form>
                                ))}
                              </s-stack>
                            )}
                          </s-stack>
                        </s-table-cell>
                        <s-table-cell>{entry.when}</s-table-cell>
                        <s-table-cell>{entry.period}</s-table-cell>
                        <s-table-cell>{entry.amount}</s-table-cell>
                      </s-table-row>
                    ))}
                  </s-table-body>
                </s-table>
              )}
            </s-section>
          </s-stack>

          <s-stack gap="base">
            <s-section heading="Details">
              <s-stack gap="small">
                <s-text>{employee.email ?? 'No email'}</s-text>
                <s-text>Group: {employee.group?.name ?? 'none'}</s-text>
                <s-stack direction="inline" gap="small-200">
                  {employee.tags.map((tag) => (
                    <s-badge key={tag}>{tag}</s-badge>
                  ))}
                </s-stack>
                {employee.customerNumber && demo ? (
                  <s-text color="subdued">Shopify customer {employee.customerNumber} (in the fake shop)</s-text>
                ) : employee.customerNumber ? (
                  <s-link href={`shopify://admin/customers/${employee.customerNumber}`} target="_blank">
                    Open the customer in Shopify
                  </s-link>
                ) : (
                  <s-text color="subdued">
                    No Shopify customer yet. They are linked when they create an account with this email.
                  </s-text>
                )}
                {employee.status === 'ACTIVE' ? (
                  <s-badge tone="success">Has access</s-badge>
                ) : (
                  <s-badge>No access</s-badge>
                )}
              </s-stack>
            </s-section>

            {employee.status === 'ACTIVE' && employee.group?.hasAllowance && (
              <s-section heading="Top up or adjust">
                <Form method="post" key={idempotencyKey}>
                  <input type="hidden" name="intent" value="entry" />
                  <input type="hidden" name="idempotencyKey" value={idempotencyKey} />
                  <s-stack gap="base">
                    <s-select label="What to do" name="direction" value="TOP_UP" error={errors.direction}>
                      <s-option value="TOP_UP">Top up</s-option>
                      <s-option value="ADD">Correct: add</s-option>
                      <s-option value="REMOVE">Correct: take away</s-option>
                    </s-select>
                    <s-text-field label={`Amount (${currency})`} name="amount" error={errors.amountCents} required />
                    <s-text-field label="Note" name="note" error={errors.note} placeholder="Why, for the audit log" />
                    {employee.group.storeCredit && (
                      <s-paragraph color="subdued">The same amount is credited or debited as store credit.</s-paragraph>
                    )}
                    <s-button type="submit" variant="primary" loading={busy || undefined}>
                      Save
                    </s-button>
                  </s-stack>
                </Form>
              </s-section>
            )}

            {employee.status === 'ACTIVE' && employee.group && (
              <s-section heading="Offboarding">
                <Form
                  method="post"
                  onSubmit={(event) => {
                    if (!window.confirm(`Remove ${employee.name}'s access? Their history is kept.`))
                      event.preventDefault();
                  }}
                >
                  <input type="hidden" name="intent" value="remove-access" />
                  <s-stack gap="small">
                    <s-paragraph>
                      Takes the {employee.group.name} tag off the customer in Shopify. Their history stays here.
                    </s-paragraph>
                    <s-button type="submit" tone="critical">
                      Remove access
                    </s-button>
                  </s-stack>
                </Form>
              </s-section>
            )}
          </s-stack>
        </s-grid>
      </s-query-container>
    </s-page>
  );
}
