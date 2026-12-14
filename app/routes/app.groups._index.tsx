import type { LoaderFunctionArgs } from 'react-router';
import { Form, Link, useLoaderData, useSearchParams } from 'react-router';
import prisma from '../db.server';
import { Bar, Chip, DotChip, Icon, Menu, PageHeader, TabLinks, Tile } from '../components/ui';
import { moneyShort, personName } from '../lib/format';
import { GROUP_TEMPLATES } from '../lib/group-templates';
import { requireAdmin } from '../services/context.server';
import { groupUsage, mainPeriod, PERIOD_THIS } from '../services/overview.server';

const PERIOD_A = { MONTH: 'a month', QUARTER: 'a quarter', YEAR: 'a year', NEVER: 'in total' } as const;
const PERIOD_PER = { MONTH: 'month', QUARTER: 'quarter', YEAR: 'year', NEVER: 'period' } as const;
const TABS = ['all', 'allowance', 'paused'] as const;
type Tab = (typeof TABS)[number];

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { shop } = await requireAdmin(request);
  const url = new URL(request.url);
  const tab: Tab = (TABS as readonly string[]).includes(url.searchParams.get('tab') ?? '')
    ? (url.searchParams.get('tab') as Tab)
    : 'all';
  const query = (url.searchParams.get('q') ?? '').trim().toLowerCase();

  const groups = await groupUsage(shop);
  const tags = groups.map((group) => group.tag);
  // Someone with two group tags, to explain priority with a real name.
  let priorityExample: string | null = null;
  const candidates = await prisma.employee.findMany({
    where: { shopDomain: shop.domain, status: 'ACTIVE', groupId: { not: null } },
    include: { group: true },
    orderBy: { createdAt: 'asc' },
  });
  for (const person of candidates) {
    const own = person.tags.filter((tag) => tags.includes(tag));
    if (own.length >= 2 && person.group) {
      priorityExample = `${personName(person)} has ${own.join(' and ')}, so they are in ${person.group.name}.`;
      break;
    }
  }

  const counts = {
    all: groups.length,
    allowance: groups.filter((group) => group.allowanceCents !== null).length,
    paused: groups.filter((group) => !group.enabled).length,
  };
  const shown = groups
    .filter((group) => (tab === 'allowance' ? group.allowanceCents !== null : tab === 'paused' ? !group.enabled : true))
    .filter((group) => !query || group.name.toLowerCase().includes(query) || group.tag.includes(query));

  return {
    currency: shop.currency,
    tab,
    query,
    counts,
    periodThis: PERIOD_THIS[mainPeriod(groups)],
    priorityExample,
    all: groups.map((group) => ({ id: group.id, name: group.name })),
    groups: shown.map((group) => ({
      id: group.id,
      name: group.name,
      tag: group.tag,
      enabled: group.enabled,
      period: group.period,
      allowanceCents: group.allowanceCents,
      storeCredit: group.storeCredit,
      priority: group.priority,
      people: group.people,
      spentCents: group.spentCents,
      totalCents: group.totalCents,
      limits: [
        group.maxQuantityPerProduct === null ? null : `${String(group.maxQuantityPerProduct)} per product`,
        group.maxOrderValueCents === null ? null : `${moneyShort(group.maxOrderValueCents, shop.currency)} an order`,
        group.maxOrdersPerPeriod === null
          ? null
          : `${String(group.maxOrdersPerPeriod)} ${group.maxOrdersPerPeriod === 1 ? 'order' : 'orders'} a ${PERIOD_PER[group.period]}`,
        ...group.lockedCollections.map((title) => `${title} only`),
      ].filter((item): item is string => item !== null),
    })),
  };
};

export default function Groups() {
  const data = useLoaderData<typeof loader>();
  const [params] = useSearchParams();
  const link = (tab: Tab) => {
    const next = new URLSearchParams(params);
    if (tab === 'all') next.delete('tab');
    else next.set('tab', tab);
    const search = next.toString();
    return search ? `?${search}` : '.';
  };
  const empty = data.counts.all === 0;

  return (
    <div className="page">
      <PageHeader
        title="Groups"
        subtitle="Each group is a customer tag with its own allowance and limits."
        actions={
          <>
            {data.all.length > 0 ? (
              <Menu label="Duplicate" icon="copy">
                {data.all.map((group) => (
                  <Link key={group.id} to={`/app/groups/new?copy=${group.id}`}>
                    Copy {group.name}
                  </Link>
                ))}
              </Menu>
            ) : null}
            <Link className="btn p" to="/app/groups/new">
              <Icon name="plus" size={15} />
              Create group
            </Link>
          </>
        }
      />

      {empty ? null : (
        <section className="card clip">
          <div className="inline g8" style={{ padding: 8 }}>
            <TabLinks
              current={data.tab}
              tabs={[
                { key: 'all', label: 'All', to: link('all'), count: data.counts.all },
                { key: 'allowance', label: 'With allowance', to: link('allowance'), count: data.counts.allowance },
                { key: 'paused', label: 'Paused', to: link('paused'), count: data.counts.paused },
              ]}
            />
            <Form method="get" className="push" role="search">
              {data.tab === 'all' ? null : <input type="hidden" name="tab" value={data.tab} />}
              <label className="search">
                <Icon name="search" size={14} />
                <input name="q" defaultValue={data.query} placeholder="Search groups" aria-label="Search groups" />
              </label>
            </Form>
          </div>
          <div className="tbl-wrap">
            <table className="tbl">
              <thead>
                <tr>
                  <th scope="col">Group</th>
                  <th scope="col">Allowance</th>
                  <th scope="col">Limits</th>
                  <th scope="col" className="r">
                    People
                  </th>
                  <th scope="col">Spent {data.periodThis}</th>
                  <th scope="col" className="r">
                    Priority
                  </th>
                  <th scope="col">Status</th>
                </tr>
              </thead>
              <tbody>
                {data.groups.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="mut">
                      No groups match.
                    </td>
                  </tr>
                ) : null}
                {data.groups.map((group) => {
                  const percent =
                    group.totalCents && group.totalCents > 0
                      ? Math.round((group.spentCents / group.totalCents) * 100)
                      : 0;
                  const tone = percent > 100 ? 'bad' : percent >= 75 ? 'warn' : 'teal';
                  return (
                    <tr key={group.id}>
                      <td>
                        <Link to={`/app/groups/${group.id}`} className="ink" style={{ fontWeight: 650 }}>
                          {group.name}
                        </Link>
                        <div className="sm mut">tag: {group.tag}</div>
                      </td>
                      <td>
                        {group.allowanceCents === null ? (
                          <span className="mut">No allowance</span>
                        ) : (
                          <>
                            <span className="num strong">{moneyShort(group.allowanceCents, data.currency)}</span>
                            <div className="sm mut">
                              {PERIOD_A[group.period]} · {group.storeCredit ? 'store credit' : 'tracked'}
                            </div>
                          </>
                        )}
                      </td>
                      <td>
                        {group.limits.length ? (
                          <div className="inline g4">
                            {group.limits.map((limit) => (
                              <Chip key={limit}>{limit}</Chip>
                            ))}
                          </div>
                        ) : (
                          <span className="mut">None</span>
                        )}
                      </td>
                      <td className="r num">{group.people}</td>
                      <td>
                        {group.totalCents === null ? (
                          <span className="sm mut">No cap to track</span>
                        ) : (
                          <div style={{ minWidth: 150 }}>
                            <div className="sm num spread">
                              <span>
                                {moneyShort(group.spentCents, data.currency)} of{' '}
                                {moneyShort(group.totalCents, data.currency)}
                              </span>
                              <span className="mut">
                                {tone === 'warn' ? 'Low · ' : tone === 'bad' ? 'Over · ' : ''}
                                {percent}%
                              </span>
                            </div>
                            <div style={{ marginTop: 4 }}>
                              <Bar percent={percent} tone={tone} />
                            </div>
                          </div>
                        )}
                      </td>
                      <td className="r num">{group.priority}</td>
                      <td>{group.enabled ? <DotChip tone="ok">On</DotChip> : <DotChip tone="off">Paused</DotChip>}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <div className="foot sm mut">
            <Icon name="info" size={14} color="#616161" />
            <span>
              A customer with two group tags gets the group with the lower priority number.
              {data.priorityExample ? ` ${data.priorityExample}` : ''}
            </span>
          </div>
        </section>
      )}

      <div className="grid-auto" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(300px, 1fr))' }}>
        {empty ? (
          <section className="card pad inline g14" style={{ alignItems: 'flex-start', flexWrap: 'nowrap' }}>
            <Tile icon="people" background="#e6f4f1" color="#0f766e" size={40} />
            <div className="stack g8">
              <h2 className="h2">Create your first group</h2>
              <p className="mut">
                Start with Staff: a tag, an allowance and an order cap. You can change all of it later.
              </p>
              <div>
                <Link className="btn p" to="/app/groups/new?template=discount">
                  Create a Staff group
                </Link>
              </div>
            </div>
          </section>
        ) : null}
        <section className="card pad inline g14" style={{ alignItems: 'flex-start', flexWrap: 'nowrap' }}>
          <Tile icon="copy" background="#eef0ff" color="#4338ca" size={40} />
          <div className="grow">
            <h2 className="h2">Templates</h2>
            <p className="mut" style={{ marginTop: 4 }}>
              One click fills the form; nothing saves until you press Save.
            </p>
            <div className="stack g8" style={{ marginTop: 12 }}>
              {GROUP_TEMPLATES.map((template) => (
                <div key={template.key} className="spread box-line">
                  <span>
                    <strong>{template.title}</strong> <span className="mut sm">{template.blurb}</span>
                  </span>
                  <Link to={`/app/groups/new?template=${template.key}`} aria-label={`Use ${template.title}`}>
                    Use
                  </Link>
                </div>
              ))}
            </div>
          </div>
        </section>
      </div>
    </div>
  );
}
