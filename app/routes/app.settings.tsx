import { useEffect } from 'react';
import type { ActionFunctionArgs, LoaderFunctionArgs } from 'react-router';
import { data, Form, useActionData, useLoaderData, useNavigation } from 'react-router';
import { DownloadButton } from '../components/DownloadButton';
import prisma from '../db.server';
import { dateTime, plural } from '../lib/format';
import { showToast } from '../lib/toast';
import { AdminApiError } from '../services/admin-client.server';
import { pushAllowanceSnapshots } from '../services/allowances.server';
import { requireAdmin } from '../services/context.server';
import { disableCheckoutRules, enableCheckoutRules, pushFunctionConfig } from '../services/sync.server';

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { shop, demo } = await requireAdmin(request);
  const requests = await prisma.dataRequest.findMany({
    where: { shopDomain: shop.domain },
    orderBy: { createdAt: 'desc' },
    take: 20,
  });
  return {
    demo,
    shop: {
      domain: shop.domain,
      currency: shop.currency,
      timezone: shop.timezone,
      validationEnabled: shop.validationEnabled,
      hasValidation: shop.validationId !== null,
      syncedAt: shop.configSyncedAt ? dateTime(shop.configSyncedAt, shop.timezone) : null,
      snapshotsFailed: shop.snapshotsFailedAt !== null,
      configVersion: shop.configVersion,
    },
    requests: requests.map((item) => ({
      id: item.id,
      requestId: item.requestId,
      when: dateTime(item.createdAt, shop.timezone),
      found: (item.payload as { employee?: unknown }).employee !== null,
    })),
  };
};

export const action = async ({ request }: ActionFunctionArgs) => {
  const { shop, admin, actor } = await requireAdmin(request);
  const intent = (await request.formData()).get('intent');
  try {
    if (intent === 'enable') {
      await enableCheckoutRules(shop, admin, actor);
      return data({ toast: 'Checkout rules are on', isError: false });
    }
    if (intent === 'disable') {
      await disableCheckoutRules(shop, admin, actor);
      return data({ toast: 'Checkout rules are off', isError: false });
    }
    if (intent === 'sync') {
      const startedAt = new Date();
      await pushFunctionConfig(shop, admin);
      const count = await pushAllowanceSnapshots(shop, admin);
      // Clears the warning unless another balance failed while this sync ran.
      await prisma.shop.updateMany({
        where: { domain: shop.domain, snapshotsFailedAt: { lt: startedAt } },
        data: { snapshotsFailedAt: null },
      });
      return data({
        toast: `Rules and ${plural(count, 'allowance balance')} sent to Shopify`,
        isError: false,
      });
    }
  } catch (error) {
    // The usual cause: the Function is not deployed yet (shopify app deploy), or the store's plan
    // does not allow custom apps with Functions.
    const message = error instanceof AdminApiError ? error.message : 'Shopify did not accept the change';
    return data({ toast: message, isError: true }, { status: 502 });
  }
  return data({ toast: 'Nothing to do', isError: false }, { status: 400 });
};

export default function Settings() {
  const { shop, requests, demo } = useLoaderData<typeof loader>();
  const result = useActionData<typeof action>();
  const busy = useNavigation().state !== 'idle';

  useEffect(() => {
    if (result) showToast(result.toast, { isError: result.isError });
  }, [result]);

  return (
    <s-page heading="Settings" inlineSize="base">
      <s-section heading="Checkout rules">
        <s-stack gap="base">
          <s-stack direction="inline" gap="small" alignItems="center">
            <s-text type="strong">Status</s-text>
            {shop.validationEnabled ? <s-badge tone="success">On</s-badge> : <s-badge tone="warning">Off</s-badge>}
          </s-stack>
          <s-paragraph>
            When on, Shopify runs the app&apos;s cart and checkout validation Function on every checkout: access rules,
            order limits and allowances are enforced, and customers see why a cart cannot go through. The app sends its
            rules to Shopify after every change{shop.syncedAt ? `; last sent ${shop.syncedAt}` : ''}.
          </s-paragraph>
          <s-stack direction="inline" gap="base">
            <Form
              method="post"
              onSubmit={(event) => {
                const question =
                  'Turn checkout rules off? Until you turn them back on, anyone can buy restricted products, with no limits or allowances.';
                if (shop.validationEnabled && !window.confirm(question)) event.preventDefault();
              }}
            >
              <input type="hidden" name="intent" value={shop.validationEnabled ? 'disable' : 'enable'} />
              <s-button
                type="submit"
                variant={shop.validationEnabled ? 'secondary' : 'primary'}
                loading={busy || undefined}
              >
                {shop.validationEnabled ? 'Turn checkout rules off' : 'Turn checkout rules on'}
              </s-button>
            </Form>
            {shop.hasValidation && (
              <Form method="post">
                <input type="hidden" name="intent" value="sync" />
                <s-button type="submit">Sync now</s-button>
              </Form>
            )}
          </s-stack>
          {shop.validationEnabled && !shop.syncedAt && (
            <s-banner tone="critical" heading="The latest rules did not reach Shopify">
              <s-paragraph>Checkout is still using the previous rules. Press Sync now to send them again.</s-paragraph>
            </s-banner>
          )}
          {shop.validationEnabled && shop.snapshotsFailed && (
            <s-banner tone="warning" heading="Some allowance balances did not reach Shopify">
              <s-paragraph>Sync now sends every employee&apos;s balance again.</s-paragraph>
            </s-banner>
          )}
          <s-banner tone="info">
            <s-paragraph>
              Shopify runs Functions from custom apps only on Shopify Plus stores (development stores work for testing).
              Apps from the Shopify App Store can use them on any plan.
            </s-paragraph>
          </s-banner>
        </s-stack>
      </s-section>

      <s-section heading="Store">
        <s-stack gap="small">
          <s-text>Shop: {shop.domain}</s-text>
          <s-text>Currency: {shop.currency}. Allowances and limits are in this currency.</s-text>
          <s-text>Time zone: {shop.timezone}. Periods start at midnight here.</s-text>
          <s-paragraph color="subdued">
            Both come from the store&apos;s settings in Shopify and follow them when they change.
          </s-paragraph>
        </s-stack>
      </s-section>

      <s-section heading="Privacy requests" padding={requests.length ? 'none' : undefined}>
        {requests.length === 0 ? (
          <s-paragraph color="subdued">
            When a customer asks the store for their data, Shopify tells the app and a copy of what the app holds
            appears here for you to send them.
          </s-paragraph>
        ) : (
          <s-table>
            <s-table-header-row>
              <s-table-header listSlot="primary">Request</s-table-header>
              <s-table-header>Received</s-table-header>
              <s-table-header>Data</s-table-header>
            </s-table-header-row>
            <s-table-body>
              {requests.map((item) => (
                <s-table-row key={item.id}>
                  <s-table-cell>{item.requestId}</s-table-cell>
                  <s-table-cell>{item.when}</s-table-cell>
                  <s-table-cell>
                    {item.found ? (
                      <DownloadButton href={`/app/privacy/${item.id}`} filename={`data-request-${item.requestId}.json`}>
                        Download JSON
                      </DownloadButton>
                    ) : (
                      'The app held nothing'
                    )}
                  </s-table-cell>
                </s-table-row>
              ))}
            </s-table-body>
          </s-table>
        )}
      </s-section>

      {demo && (
        <s-section heading="Demo data">
          <s-stack gap="base">
            <s-paragraph>
              The demo shop lives in memory and starts from the same data each time the server starts.
            </s-paragraph>
            <s-stack direction="inline" gap="base">
              <Form method="post" action="/app/demo/reset">
                <input type="hidden" name="mode" value="seeded" />
                <s-button type="submit">Reset the demo data</s-button>
              </Form>
              <Form method="post" action="/app/demo/reset">
                <input type="hidden" name="mode" value="empty" />
                <s-button type="submit" tone="critical">
                  Start with an empty shop
                </s-button>
              </Form>
            </s-stack>
          </s-stack>
        </s-section>
      )}
    </s-page>
  );
}
