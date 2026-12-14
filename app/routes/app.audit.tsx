import { useEffect } from 'react';
import type { ActionFunctionArgs, LoaderFunctionArgs } from 'react-router';
import { data, Form, Link, useActionData, useLoaderData, useNavigation } from 'react-router';
import { AuditDay } from '../components/audit/AuditDay';
import { DownloadButton } from '../components/DownloadButton';
import { FilterSelect, Icon, PageHeader, TabLinks } from '../components/ui';
import { showToast } from '../lib/toast';
import { undoManualEntry } from '../services/allowances.server';
import { DEFAULT_AUDIT_RANGE, type AuditQuery } from '../lib/audit-query';
import { auditLogView } from '../services/audit-log.server';
import { requireAdmin } from '../services/context.server';

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { shop } = await requireAdmin(request);
  return auditLogView(shop, new URL(request.url).searchParams);
};

export const action = async ({ request }: ActionFunctionArgs) => {
  const { shop, admin, actor } = await requireAdmin(request);
  const form = await request.formData();
  const entryId = form.get('entryId');
  if (form.get('intent') !== 'undo' || typeof entryId !== 'string') {
    return data({ toast: 'Nothing to do', isError: true }, { status: 400 });
  }
  const result = await undoManualEntry(shop, admin, actor, entryId);
  if (!result.ok) return data({ toast: result.message, isError: true });
  return data({ toast: result.duplicate ? 'Already undone' : 'Undone', isError: false });
};

const TABS = [
  ['all', 'All'],
  ['balances', 'Balances'],
  ['setup', 'Groups and rules'],
  ['imports', 'Imports'],
  ['store', 'From your store'],
] as const;

const RANGES = [
  { value: '7', label: 'Last 7 days' },
  { value: '30', label: 'Last 30 days' },
  { value: '90', label: 'Last 90 days' },
  { value: '365', label: 'Last year' },
  { value: 'all', label: 'All time' },
];

function href(query: AuditQuery, change: Partial<AuditQuery> & { before?: string }, path = '/app/audit'): string {
  const next = { ...query, ...change };
  const params = new URLSearchParams();
  if (next.tab !== 'all') params.set('tab', next.tab);
  if (next.who) params.set('who', next.who);
  if (next.range !== DEFAULT_AUDIT_RANGE) params.set('range', next.range);
  if (change.before) params.set('before', change.before);
  const text = params.toString();
  return text ? `${path}?${text}` : path;
}

export default function AuditLog() {
  const view = useLoaderData<typeof loader>();
  const result = useActionData<typeof action>();
  const busy = useNavigation().state !== 'idle';
  const { query } = view;

  useEffect(() => {
    if (result) showToast(result.toast, { isError: result.isError });
  }, [result]);

  return (
    <div className="page">
      <PageHeader
        title="Audit log"
        subtitle="Every change to allowances, groups and rules, with who made it. Kept for 2 years."
        actions={
          <DownloadButton href={href(query, {}, '/app/audit/export')} filename="audit-log.csv">
            <Icon name="download" size={15} />
            Export CSV
          </DownloadButton>
        }
      />
      <section className="card clip">
        <div className="filter-bar">
          <TabLinks
            current={query.tab}
            tabs={TABS.map(([key, label]) => ({ key, label, to: href(query, { tab: key }) }))}
          />
          <Form method="get" className="push inline g6" role="search">
            {query.tab === 'all' ? null : <input type="hidden" name="tab" value={query.tab} />}
            <FilterSelect
              name="who"
              label="Who"
              icon="people"
              value={query.who}
              options={[{ value: '', label: 'Anyone' }, ...view.actors]}
            />
            <FilterSelect name="range" label="When" icon="clock" value={query.range} options={RANGES} />
          </Form>
        </div>
        {view.days.length === 0 ? (
          <div className="row mut">Nothing in this view. Try a longer time range or another tab.</div>
        ) : (
          view.days.map((day) => <AuditDay key={day.heading} day={day} busy={busy} />)
        )}
        {view.paged || view.nextCursor ? (
          <div className="foot inline g8">
            {view.paged ? (
              <Link to={href(query, {})} className="btn">
                Newest
              </Link>
            ) : null}
            {view.nextCursor ? (
              <Link to={href(query, { before: view.nextCursor })} className="btn">
                Older
              </Link>
            ) : null}
          </div>
        ) : null}
      </section>
      <p className="sm mut">
        Entries cannot be edited. When a customer asks to be forgotten, the entries about them keep the amounts and lose
        the details.
      </p>
    </div>
  );
}
