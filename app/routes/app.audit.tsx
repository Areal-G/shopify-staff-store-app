import type { LoaderFunctionArgs } from 'react-router';
import { Form, useLoaderData } from 'react-router';
import { actorLabel, dateTime } from '../lib/format';
import { listAuditEvents } from '../services/audit.server';
import { requireAdmin } from '../services/context.server';

const SUBJECTS = [
  { value: '', label: 'Everything' },
  { value: 'group', label: 'Groups' },
  { value: 'rule', label: 'Access rules' },
  { value: 'employee', label: 'Employees and orders' },
  { value: 'order', label: 'Skipped orders' },
  { value: 'shop', label: 'Checkout rules' },
  { value: 'privacy', label: 'Privacy requests' },
];

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { shop } = await requireAdmin(request);
  const url = new URL(request.url);
  const subject = url.searchParams.get('subject') ?? '';
  const before = url.searchParams.get('before');
  const { events, nextCursor } = await listAuditEvents(shop.domain, { subjectType: subject || null, before });
  return {
    subject,
    paged: Boolean(before),
    nextCursor,
    events: events.map((event) => ({
      id: event.id,
      when: dateTime(event.createdAt, shop.timezone),
      who: actorLabel(event.actor),
      fromShopify: event.actor.startsWith('webhook:'),
      action: event.action,
      summary: event.summary,
      subjectType: event.subjectType,
      subjectId: event.subjectId,
    })),
  };
};

function subjectHref(type: string, id: string | null): string | null {
  if (!id) return null;
  if (type === 'group') return `/app/groups/${id}`;
  if (type === 'rule') return `/app/rules/${id}`;
  if (type === 'employee') return `/app/employees/${id}`;
  return null;
}

export default function AuditLog() {
  const data = useLoaderData<typeof loader>();
  const query = (cursor: string) => {
    const params = new URLSearchParams({ before: cursor });
    if (data.subject) params.set('subject', data.subject);
    return `/app/audit?${params.toString()}`;
  };

  return (
    <s-page heading="Audit log">
      <s-section padding="none">
        <s-box padding="base">
          <Form method="get">
            <s-stack direction="inline" gap="base" alignItems="end">
              <s-box inlineSize="260px">
                <s-select label="Show" name="subject" value={data.subject}>
                  {SUBJECTS.map((subject) => (
                    <s-option key={subject.value} value={subject.value}>
                      {subject.label}
                    </s-option>
                  ))}
                </s-select>
              </s-box>
              <s-button type="submit">Apply</s-button>
            </s-stack>
          </Form>
        </s-box>
        {data.events.length === 0 ? (
          <s-box padding="large">
            <s-paragraph color="subdued">{data.subject ? 'No entries of this kind.' : 'No entries yet.'}</s-paragraph>
          </s-box>
        ) : (
          <s-table>
            <s-table-header-row>
              <s-table-header listSlot="primary">What happened</s-table-header>
              <s-table-header>When</s-table-header>
            </s-table-header-row>
            <s-table-body>
              {data.events.map((event) => {
                const href = subjectHref(event.subjectType, event.subjectId);
                return (
                  <s-table-row key={event.id}>
                    <s-table-cell>
                      <s-stack gap="small-500">
                        {href ? <s-link href={href}>{event.summary}</s-link> : <s-text>{event.summary}</s-text>}
                        <s-text color="subdued">{event.who}</s-text>
                      </s-stack>
                    </s-table-cell>
                    <s-table-cell>
                      <s-text color="subdued">{event.when}</s-text>
                    </s-table-cell>
                  </s-table-row>
                );
              })}
            </s-table-body>
          </s-table>
        )}
        <s-box padding="base">
          <s-stack direction="inline" gap="small">
            {data.paged && (
              <s-button href={data.subject ? `/app/audit?subject=${data.subject}` : '/app/audit'}>Newest</s-button>
            )}
            {data.nextCursor && <s-button href={query(data.nextCursor)}>Older</s-button>}
          </s-stack>
        </s-box>
      </s-section>
      <s-section heading="What is recorded">
        <s-paragraph>
          Every change to groups, rules, employees and allowances, with who made it; every order and cancellation
          counted against an allowance; tag changes made in Shopify; privacy requests. Entries cannot be edited. When a
          customer asks to be forgotten, the entries about them keep the amounts and lose the details.
        </s-paragraph>
      </s-section>
    </s-page>
  );
}
