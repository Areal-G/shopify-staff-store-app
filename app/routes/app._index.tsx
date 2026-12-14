import type { HeadersFunction, LoaderFunctionArgs } from 'react-router';
import { useLoaderData } from 'react-router';
import { boundary } from '@shopify/shopify-app-react-router/server';
import prisma from '../db.server';
import { actorLabel, allowanceLabel, dateTime, money, period, plural } from '../lib/format';
import { currentWindow } from '../services/allowances.server';
import { requireAdmin } from '../services/context.server';

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { shop, demo } = await requireAdmin(request);
  const [groups, employees, rules, attention, recent] = await Promise.all([
    prisma.group.findMany({
      where: { shopDomain: shop.domain },
      orderBy: [{ priority: 'asc' }, { name: 'asc' }],
      include: { _count: { select: { employees: { where: { status: 'ACTIVE' } } } } },
    }),
    prisma.employee.count({ where: { shopDomain: shop.domain, status: 'ACTIVE' } }),
    prisma.accessRule.count({ where: { shopDomain: shop.domain, enabled: true } }),
    prisma.ledgerEntry.count({ where: { shopDomain: shop.domain, storeCreditStatus: { in: ['UNKNOWN', 'PENDING'] } } }),
    prisma.auditEvent.findMany({ where: { shopDomain: shop.domain }, orderBy: { createdAt: 'desc' }, take: 6 }),
  ]);

  const usage = await Promise.all(
    groups.map(async (group) => {
      const window = currentWindow(shop, group);
      const spent = await prisma.ledgerEntry.aggregate({
        where: {
          shopDomain: shop.domain,
          periodKey: window.key,
          kind: { in: ['SPEND', 'REFUND'] },
          employee: { groupId: group.id },
        },
        _sum: { amountCents: true },
      });
      return {
        id: group.id,
        name: group.name,
        tag: group.customerTag,
        allowance: allowanceLabel(group.allowanceCents, group.period, shop.currency),
        members: group._count.employees,
        period: period(window.key, group.period),
        spentCents: -(spent._sum.amountCents ?? 0),
      };
    }),
  );

  return {
    demo,
    currency: shop.currency,
    timezone: shop.timezone,
    checkout: {
      enabled: shop.validationEnabled,
      synced: shop.configSyncedAt !== null,
      balancesFailed: shop.snapshotsFailedAt !== null,
    },
    counts: { groups: groups.length, employees, rules },
    attention,
    usage,
    recent: recent.map((event) => ({
      id: event.id,
      when: dateTime(event.createdAt, shop.timezone),
      who: actorLabel(event.actor),
      summary: event.summary,
    })),
  };
};

function Stat({ label, value, href, link }: { label: string; value: string; href: string; link: string }) {
  return (
    <s-box padding="base" background="base" borderRadius="base" border="base">
      <s-stack gap="small-200">
        <s-text color="subdued">{label}</s-text>
        <s-heading>{value}</s-heading>
        <s-link href={href}>{link}</s-link>
      </s-stack>
    </s-box>
  );
}

export default function Overview() {
  const data = useLoaderData<typeof loader>();
  const empty = data.counts.groups === 0;

  return (
    <s-page heading="Staff store overview">
      {!data.checkout.enabled && (
        <s-banner tone="warning" heading="Checkout rules are off">
          <s-paragraph>
            Groups, limits and access rules are saved but not enforced at checkout yet. Turn them on in{' '}
            <s-link href="/app/settings">Settings</s-link>.
          </s-paragraph>
        </s-banner>
      )}
      {data.checkout.enabled && !data.checkout.synced && (
        <s-banner tone="critical" heading="The latest rules did not reach Shopify">
          <s-paragraph>
            Checkout is still using the previous rules. Open <s-link href="/app/settings">Settings</s-link> and press
            Sync now.
          </s-paragraph>
        </s-banner>
      )}
      {data.checkout.enabled && data.checkout.balancesFailed && (
        <s-banner tone="warning" heading="Some allowance balances did not reach Shopify">
          <s-paragraph>
            Checkout may be using an older balance for some employees. Open{' '}
            <s-link href="/app/settings">Settings</s-link> and press Sync now to send every balance again.
          </s-paragraph>
        </s-banner>
      )}
      {data.attention > 0 && (
        <s-banner tone="warning" heading="Store credit needs a look">
          <s-paragraph>
            {plural(data.attention, 'store credit entry', 'store credit entries')} could not be confirmed with Shopify.
            Check the customer in Shopify, then mark the entry on the employee&apos;s page.
          </s-paragraph>
        </s-banner>
      )}

      {empty ? (
        <s-section heading="Set up your staff store">
          <s-stack gap="base">
            <s-paragraph>Three steps, then turn on checkout rules in Settings.</s-paragraph>
            <s-ordered-list>
              <s-list-item>
                <s-link href="/app/groups/new">Create a group</s-link> for a customer tag, such as staff, with an
                allowance and order limits.
              </s-list-item>
              <s-list-item>
                <s-link href="/app/rules/new">Add an access rule</s-link> so only that group can buy a collection.
              </s-list-item>
              <s-list-item>
                <s-link href="/app/employees/import">Import employees</s-link> from a CSV file. They get the
                group&apos;s tag in Shopify.
              </s-list-item>
            </s-ordered-list>
          </s-stack>
        </s-section>
      ) : (
        <>
          <s-query-container>
            <s-grid gridTemplateColumns="@container (inline-size <= 560px) 1fr, 1fr 1fr 1fr" gap="base">
              <Stat
                label="Active employees"
                value={data.counts.employees.toLocaleString('en-US')}
                href="/app/employees"
                link="See employees"
              />
              <Stat label="Groups" value={String(data.counts.groups)} href="/app/groups" link="See groups" />
              <Stat
                label="Access rules on"
                value={String(data.counts.rules)}
                href="/app/rules"
                link="See access rules"
              />
            </s-grid>
          </s-query-container>

          <s-section heading="This period">
            <s-table>
              <s-table-header-row>
                <s-table-header listSlot="primary">Group</s-table-header>
                <s-table-header>Allowance</s-table-header>
                <s-table-header format="numeric">Employees</s-table-header>
                <s-table-header>Period</s-table-header>
                <s-table-header format="currency">Spent</s-table-header>
              </s-table-header-row>
              <s-table-body>
                {data.usage.map((group) => (
                  <s-table-row key={group.id}>
                    <s-table-cell>
                      <s-link href={`/app/groups/${group.id}`}>{group.name}</s-link>
                    </s-table-cell>
                    <s-table-cell>{group.allowance}</s-table-cell>
                    <s-table-cell>{group.members}</s-table-cell>
                    <s-table-cell>{group.period}</s-table-cell>
                    <s-table-cell>{money(group.spentCents, data.currency)}</s-table-cell>
                  </s-table-row>
                ))}
              </s-table-body>
            </s-table>
          </s-section>
        </>
      )}

      <s-section heading="Recent activity">
        {data.recent.length === 0 ? (
          <s-paragraph color="subdued">Nothing yet. Changes and orders show up here.</s-paragraph>
        ) : (
          <s-stack gap="small">
            {data.recent.map((event) => (
              <s-paragraph key={event.id}>
                <s-text color="subdued">{event.when}</s-text> {event.summary}{' '}
                <s-text color="subdued">· {event.who}</s-text>
              </s-paragraph>
            ))}
            <s-link href="/app/audit">Open the audit log</s-link>
          </s-stack>
        )}
      </s-section>
    </s-page>
  );
}

export const headers: HeadersFunction = (headersArgs) => {
  return boundary.headers(headersArgs);
};
