import type { LoaderFunctionArgs } from 'react-router';
import { Form, useLoaderData } from 'react-router';
import { money, period, personName, plural } from '../lib/format';
import { requireAdmin } from '../services/context.server';
import { listEmployees } from '../services/employees.server';
import { listGroups } from '../services/groups.server';

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { shop } = await requireAdmin(request);
  const url = new URL(request.url);
  const search = url.searchParams.get('q') ?? '';
  const groupId = url.searchParams.get('group') ?? '';
  const page = Number(url.searchParams.get('page') ?? '1') || 1;
  const [result, groups] = await Promise.all([
    listEmployees(shop, { search, groupId: groupId || null, page }),
    listGroups(shop.domain),
  ]);
  return {
    search,
    groupId,
    page: result.page,
    pages: result.pages,
    total: result.total,
    groups: groups.map((group) => ({ id: group.id, name: group.name })),
    employees: result.employees.map((employee) => {
      const summary = employee.balance?.summary;
      return {
        id: employee.id,
        name: personName(employee),
        email: employee.email,
        linked: employee.customerId !== null,
        group: employee.group?.name ?? null,
        status: employee.status,
        period: employee.balance && employee.group ? period(employee.balance.periodKey, employee.group.period) : null,
        spent: summary ? money(summary.spentCents - summary.refundsCents, shop.currency) : null,
        remaining:
          summary?.remainingCents === null || summary === undefined
            ? null
            : money(summary.remainingCents, shop.currency),
        overspent: summary?.overspent ?? false,
      };
    }),
  };
};

function pageHref(params: { q: string; group: string; page: number }): string {
  const search = new URLSearchParams();
  if (params.q) search.set('q', params.q);
  if (params.group) search.set('group', params.group);
  if (params.page > 1) search.set('page', String(params.page));
  const query = search.toString();
  return `/app/employees${query ? `?${query}` : ''}`;
}

export default function Employees() {
  const data = useLoaderData<typeof loader>();
  return (
    <s-page heading="Employees">
      <s-button slot="primary-action" variant="primary" href="/app/employees/import">
        Import employees
      </s-button>
      <s-section padding="none">
        <s-box padding="base">
          <Form method="get">
            <s-stack direction="inline" gap="base" alignItems="end">
              <s-box inlineSize="320px">
                <s-search-field
                  label="Search"
                  labelAccessibilityVisibility="exclusive"
                  name="q"
                  value={data.search}
                  placeholder="Search by name or email"
                />
              </s-box>
              <s-box inlineSize="200px">
                <s-select label="Group" labelAccessibilityVisibility="exclusive" name="group" value={data.groupId}>
                  <s-option value="">All groups</s-option>
                  {data.groups.map((group) => (
                    <s-option key={group.id} value={group.id}>
                      {group.name}
                    </s-option>
                  ))}
                </s-select>
              </s-box>
              <s-button type="submit">Filter</s-button>
            </s-stack>
          </Form>
        </s-box>
        {data.employees.length === 0 ? (
          <s-box padding="large">
            <s-stack gap="base" alignItems="center">
              <s-heading>{data.search || data.groupId ? 'No employees match' : 'No employees yet'}</s-heading>
              <s-paragraph>
                Import a CSV file, or tag customers in Shopify with a group&apos;s tag and they appear here.
              </s-paragraph>
            </s-stack>
          </s-box>
        ) : (
          <s-table>
            <s-table-header-row>
              <s-table-header listSlot="primary">Employee</s-table-header>
              <s-table-header>Group</s-table-header>
              <s-table-header>Status</s-table-header>
              <s-table-header>Period</s-table-header>
              <s-table-header format="currency">Spent</s-table-header>
              <s-table-header format="currency">Remaining</s-table-header>
            </s-table-header-row>
            <s-table-body>
              {data.employees.map((employee) => (
                <s-table-row key={employee.id}>
                  <s-table-cell>
                    <s-stack gap="small-500">
                      <s-link href={`/app/employees/${employee.id}`}>{employee.name}</s-link>
                      {employee.email && employee.email !== employee.name && (
                        <s-text color="subdued">{employee.email}</s-text>
                      )}
                    </s-stack>
                  </s-table-cell>
                  <s-table-cell>{employee.group ?? '—'}</s-table-cell>
                  <s-table-cell>
                    {employee.status === 'ACTIVE' ? (
                      employee.linked ? (
                        <s-badge tone="success">Active</s-badge>
                      ) : (
                        <s-badge tone="warning">No Shopify account</s-badge>
                      )
                    ) : (
                      <s-badge>No access</s-badge>
                    )}
                  </s-table-cell>
                  <s-table-cell>{employee.period ?? '—'}</s-table-cell>
                  <s-table-cell>{employee.spent ?? '—'}</s-table-cell>
                  <s-table-cell>
                    {employee.remaining === null ? (
                      'No cap'
                    ) : employee.overspent ? (
                      <s-text tone="critical">{employee.remaining}</s-text>
                    ) : (
                      employee.remaining
                    )}
                  </s-table-cell>
                </s-table-row>
              ))}
            </s-table-body>
          </s-table>
        )}
        <s-box padding="base">
          <s-stack direction="inline" gap="base" alignItems="center" justifyContent="space-between">
            <s-text color="subdued">
              {plural(data.total, 'employee')} · page {data.page} of {data.pages}
            </s-text>
            <s-stack direction="inline" gap="small">
              {data.page > 1 && (
                <s-button href={pageHref({ q: data.search, group: data.groupId, page: data.page - 1 })}>
                  Previous
                </s-button>
              )}
              {data.page < data.pages && (
                <s-button href={pageHref({ q: data.search, group: data.groupId, page: data.page + 1 })}>Next</s-button>
              )}
            </s-stack>
          </s-stack>
        </s-box>
      </s-section>
    </s-page>
  );
}
