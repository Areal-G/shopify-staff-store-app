import type { ActionFunctionArgs, HeadersFunction, LoaderFunctionArgs } from 'react-router';
import { Link, useLoaderData } from 'react-router';
import { boundary } from '@shopify/shopify-app-react-router/server';
import { AttentionCard } from '../components/overview/AttentionCard';
import { GroupsCard } from '../components/overview/GroupsCard';
import { RecentActivity } from '../components/overview/RecentActivity';
import { SetupGuide } from '../components/overview/SetupGuide';
import { SpendingChart } from '../components/overview/SpendingChart';
import { StatCards } from '../components/overview/StatCards';
import { Icon, ModeChip, PageHeader } from '../components/ui';
import { plural } from '../lib/format';
import { requireAdmin } from '../services/context.server';
import { overviewPage } from '../services/overview-page.server';
import { dismissSetupGuide } from '../services/settings.server';

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { shop, demo } = await requireAdmin(request);
  return overviewPage(shop, demo);
};

export const action = async ({ request }: ActionFunctionArgs) => {
  const { shop, actor, redirect } = await requireAdmin(request);
  const form = await request.formData();
  if (form.get('intent') === 'skip-guide') await dismissSetupGuide(shop, actor);
  return redirect('/app');
};

export default function Overview() {
  const data = useLoaderData<typeof loader>();
  if (data.kind === 'guide') return <SetupGuide steps={data.steps} />;

  const { period } = data;
  const resetsIn = plural(period.resetsInDays ?? 0, 'day');
  const subtitle = period.never ? (
    'Allowances never reset'
  ) : (
    <>
      <span className="hide-phone">
        {period.label} · {period.start} to {period.end} · allowances reset in {resetsIn}
      </span>
      <span className="only-phone">
        {period.label} · resets in {resetsIn}
      </span>
    </>
  );

  return (
    <div className="page">
      <PageHeader
        title="Overview"
        subtitle={subtitle}
        extra={<ModeChip mode={data.mode} />}
        actions={
          <div className="inline g8 hide-phone">
            <Link className="btn" to="/app/preview">
              <Icon name="eye" size={15} />
              Checkout preview
            </Link>
            <Link className="btn p" to="/app/employees/import">
              <Icon name="plus" size={15} />
              Add employees
            </Link>
          </div>
        }
      />
      <AttentionCard attention={data.attention} mode={data.mode} />
      <StatCards stats={data.stats} period={period} currency={data.currency} />
      <div className="cols stretch">
        <SpendingChart
          months={data.months}
          series={data.series}
          untracked={data.untracked}
          period={period}
          currency={data.currency}
        />
        <GroupsCard groups={data.groups} resetGroups={data.resetGroups} period={period} currency={data.currency} />
      </div>
      <RecentActivity recent={data.recent} />
      <Link className="btn p wide only-phone" to="/app/employees/import">
        Add employees
      </Link>
    </div>
  );
}

export const headers: HeadersFunction = (headersArgs) => {
  return boundary.headers(headersArgs);
};
