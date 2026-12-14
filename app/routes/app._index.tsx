import type { ActionFunctionArgs, HeadersFunction, LoaderFunctionArgs } from 'react-router';
import { Form, Link, useLoaderData } from 'react-router';
import { boundary } from '@shopify/shopify-app-react-router/server';
import prisma from '../db.server';
import { DownloadButton } from '../components/DownloadButton';
import { Bar, Chip, Icon, ModeChip, PageHeader, Tile, WithAmounts, type IconName } from '../components/ui';
import { actorLabel, dayAndTime, eventColour, localDay, moneyShort, plural, timeAgo } from '../lib/format';
import { requireAdmin } from '../services/context.server';
import {
  attentionItems,
  groupUsage,
  mainPeriod,
  periodInfo,
  PERIOD_THIS,
  spendingByMonth,
} from '../services/overview.server';
import { dismissSetupGuide, showSetupGuide, type SetupStep } from '../services/settings.server';

const CHART_COLOURS = ['#0f766e', '#5eb3a5', '#99d1c6', '#3b9a8a', '#c7e6df'];

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { shop, demo } = await requireAdmin(request);
  const now = new Date();
  const guide = await showSetupGuide(shop);
  if (guide.show) return { kind: 'guide' as const, demo, steps: guide.steps };

  const groups = await groupUsage(shop, now);
  const period = mainPeriod(groups);
  const info = periodInfo(shop, period, now);
  const [attention, months, recent, credit, unconfirmed] = await Promise.all([
    attentionItems(shop, now),
    spendingByMonth(shop, info.window, groups, now),
    prisma.auditEvent.findMany({ where: { shopDomain: shop.domain }, orderBy: { createdAt: 'desc' }, take: 4 }),
    prisma.ledgerEntry.findMany({
      where: {
        shopDomain: shop.domain,
        kind: 'CREDIT_ISSUED',
        periodKey: info.window.key,
        storeCreditStatus: 'ISSUED',
      },
      select: { amountCents: true, employeeId: true, employee: { select: { group: { select: { name: true } } } } },
    }),
    prisma.ledgerEntry.findFirst({
      where: { shopDomain: shop.domain, storeCreditStatus: { in: ['UNKNOWN', 'PENDING'] } },
      select: { employeeId: true },
    }),
  ]);

  const tracked = groups.filter((group) => group.allowanceCents !== null && group.totalCents !== null);
  const spentCents = tracked.reduce((sum, group) => sum + group.spentCents, 0);
  const totalCents = tracked.reduce((sum, group) => sum + (group.totalCents ?? 0), 0);
  const people = groups.reduce((sum, group) => sum + group.people, 0);
  const withAllowance = tracked.reduce((sum, group) => sum + group.people, 0);
  const creditGroups = [...new Set(credit.map((entry) => entry.employee.group?.name).filter(Boolean))];
  const creditPeople = new Set(credit.map((entry) => entry.employeeId)).size;
  const untracked = groups.filter((group) => group.allowanceCents === null && group.ordersCents > 0);

  // The chart stacks the biggest spender at the bottom in the darkest colour.
  const order = [...tracked].sort((a, b) => b.spentCents - a.spentCents);
  const series = order.map((group, index) => ({
    id: group.id,
    name: group.name,
    cents: group.spentCents,
    colour: CHART_COLOURS[index % CHART_COLOURS.length] ?? '#0f766e',
  }));
  const resetDay = info.resetsInDays === null ? null : localDay(nextDay(info.endDate), true);

  return {
    kind: 'overview' as const,
    demo,
    currency: shop.currency,
    mode: shop.enforcementMode,
    period: {
      label: info.label,
      start: localDay(info.startDate),
      end: localDay(info.endDate),
      resetsInDays: info.resetsInDays,
      resetDay,
      this: PERIOD_THIS[period],
      never: period === 'NEVER',
    },
    attention: { ...attention, unconfirmedEmployeeId: unconfirmed?.employeeId ?? null },
    stats: {
      people,
      groups: groups.length,
      withAllowance,
      spentCents,
      totalCents,
      creditCents: credit.reduce((sum, entry) => sum + entry.amountCents, 0),
      creditPeople,
      creditGroup: creditGroups.length === 1 ? (creditGroups[0] ?? null) : null,
      creditGroupsExist: groups.some((group) => group.storeCredit && group.allowanceCents !== null),
    },
    months: months.map((month) => ({
      label: month.label,
      parts: series.map((item) => ({
        colour: item.colour,
        cents: month.values.find((value) => value.groupId === item.id)?.cents ?? 0,
      })),
    })),
    series,
    untracked: untracked.map((group) => ({ name: group.name, cents: group.ordersCents })),
    groups: groups.map((group) => ({
      id: group.id,
      name: group.name,
      tag: group.tag,
      enabled: group.enabled,
      people: group.people,
      allowanceCents: group.allowanceCents,
      periodName: group.period,
      storeCredit: group.storeCredit,
      maxOrderValueCents: group.maxOrderValueCents,
      spentCents: group.spentCents,
      totalCents: group.totalCents,
      locked: group.lockedCollections,
    })),
    resetGroups: tracked.filter((group) => group.period !== 'NEVER').map((group) => group.name),
    recent: recent.map((event) => ({
      id: event.id,
      colour: eventColour(event.action),
      summary: event.summary,
      who: actorLabel(event.actor),
      when:
        now.getTime() - event.createdAt.getTime() < 4 * 3_600_000
          ? timeAgo(event.createdAt, now)
          : dayAndTime(event.createdAt, shop.timezone, now),
    })),
  };
};

function nextDay(value: string): string {
  const [year, month, day] = value.split('-').map(Number) as [number, number, number];
  const at = new Date(Date.UTC(year, month - 1, day + 1));
  return at.toISOString().slice(0, 10);
}

export const action = async ({ request }: ActionFunctionArgs) => {
  const { shop, actor, redirect } = await requireAdmin(request);
  const form = await request.formData();
  if (form.get('intent') === 'skip-guide') await dismissSetupGuide(shop, actor);
  return redirect('/app');
};

const PERIOD_WORD = { MONTH: 'month', QUARTER: 'quarter', YEAR: 'year', NEVER: 'in total' } as const;

export default function Overview() {
  const data = useLoaderData<typeof loader>();
  if (data.kind === 'guide') return <SetupGuide steps={data.steps} />;

  const { stats, attention, currency } = data;
  const leftCents = Math.max(0, stats.totalCents - stats.spentCents);
  const usedPercent = stats.totalCents > 0 ? Math.round((stats.spentCents / stats.totalCents) * 100) : 0;
  const leftPercent = stats.totalCents > 0 ? 100 - usedPercent : 0;
  const attentionRows: { icon: IconName; colour: string; text: React.ReactNode; to: string; link: string }[] = [];
  if (attention.rulesNotSynced)
    attentionRows.push({
      icon: 'sync',
      colour: '#8e1f0b',
      text: <>The latest rules did not reach your store, so checkout still uses the previous ones</>,
      to: '/app/settings',
      link: 'Sync now',
    });
  if (attention.snapshotsFailed)
    attentionRows.push({
      icon: 'wallet',
      colour: '#8e1f0b',
      text: <>Some balances did not reach your store, so checkout may use an older balance</>,
      to: '/app/settings',
      link: 'Sync now',
    });
  if (attention.lowBalance > 0)
    attentionRows.push({
      icon: 'wallet',
      colour: '#8a6100',
      text: (
        <>
          <strong className="num">{plural(attention.lowBalance, 'employee')}</strong>{' '}
          {attention.lowBalance === 1 ? 'has' : 'have'} less than 10% of their allowance left
        </>
      ),
      to: '/app/employees?tab=low',
      link: 'See them',
    });
  if (attention.noAccount > 0)
    attentionRows.push({
      icon: 'people',
      colour: '#616161',
      text: (
        <>
          <strong className="num">{plural(attention.noAccount, 'imported employee')}</strong>{' '}
          {attention.noAccount === 1 ? 'has' : 'have'} no store account yet, so checkout can&apos;t see their group
        </>
      ),
      to: '/app/employees?tab=noaccount',
      link: 'See them',
    });
  if (attention.unconfirmedCredit > 0)
    attentionRows.push({
      icon: 'gift',
      colour: '#9d174d',
      text: (
        <>
          <strong className="num">
            {plural(attention.unconfirmedCredit, 'store credit entry', 'store credit entries')}
          </strong>{' '}
          {attention.unconfirmedCredit === 1 ? 'was' : 'were'} sent but your store hasn&apos;t confirmed{' '}
          {attention.unconfirmedCredit === 1 ? 'it' : 'them'}
        </>
      ),
      to: attention.unconfirmedEmployeeId ? `/app/employees/${attention.unconfirmedEmployeeId}` : '/app/employees',
      link: 'Review',
    });
  if (data.mode === 'OFF')
    attentionRows.push({
      icon: 'shield',
      colour: '#616161',
      text: <>Checkout rules are off: limits and access rules are saved but not checked</>,
      to: '/app/settings',
      link: 'Turn on',
    });

  const subtitle = data.period.never
    ? 'Allowances never reset'
    : `${data.period.label} · ${data.period.start} to ${data.period.end} · allowances reset in ${plural(
        data.period.resetsInDays ?? 0,
        'day',
      )}`;
  const chartMax = Math.max(1, ...data.months.map((month) => month.parts.reduce((sum, part) => sum + part.cents, 0)));

  return (
    <div className="page">
      <PageHeader
        title="Overview"
        subtitle={subtitle}
        extra={<ModeChip mode={data.mode} />}
        actions={
          <>
            <Link className="btn" to="/app/preview">
              <Icon name="eye" size={15} />
              Checkout preview
            </Link>
            <Link className="btn p" to="/app/employees/import">
              <Icon name="plus" size={15} />
              Add employees
            </Link>
          </>
        }
      />

      {attentionRows.length > 0 ? (
        <section className="card clip" aria-labelledby="attention-heading">
          <div className="inline g10" style={{ padding: '12px 16px', background: '#fff8e6' }}>
            <Icon name="alert" size={16} color="#8a6100" />
            <h2 className="h2" id="attention-heading">
              Needs your attention
            </h2>
            <span className="sm mut">{plural(attentionRows.length, 'thing')}</span>
          </div>
          {attentionRows.map((row) => (
            <div key={row.to + row.link + row.icon} className="row" style={{ padding: '10px 16px' }}>
              <Icon name={row.icon} size={16} color={row.colour} />
              <span className="grow">{row.text}</span>
              <Link to={row.to}>{row.link}</Link>
            </div>
          ))}
        </section>
      ) : null}

      <div className="grid-auto stats">
        <Stat
          icon="people"
          tile={['#e6f4f1', '#0f766e']}
          label="Active employees"
          value={stats.people.toLocaleString('en-US')}
          foot={`in ${plural(stats.groups, 'group')} · ${stats.withAllowance.toLocaleString('en-US')} with an allowance`}
        />
        <Stat
          icon="wallet"
          tile={['#eef0ff', '#4338ca']}
          label={`Spent ${data.period.this}`}
          value={moneyShort(stats.spentCents, currency)}
          foot={`of ${moneyShort(stats.totalCents, currency)} in allowances`}
          bar={<Bar percent={usedPercent} tone="info" label={`${String(usedPercent)}% of allowances used`} />}
        />
        <Stat
          icon="check"
          tile={['#e3f5ec', '#0c5132']}
          label="Left to spend"
          value={moneyShort(leftCents, currency)}
          foot={
            data.period.never
              ? `${String(leftPercent)}% of all allowances`
              : `${String(leftPercent)}% of ${data.period.this}'s allowances`
          }
        />
        <Stat
          icon="gift"
          tile={['#fdeef6', '#9d174d']}
          label="Store credit issued"
          value={moneyShort(stats.creditCents, currency)}
          foot={
            stats.creditPeople > 0
              ? `to ${plural(stats.creditPeople, 'person', 'people')}${stats.creditGroup ? ` in ${stats.creditGroup}` : ''}${data.period.resetDay ? ` · expires ${data.period.end}` : ''}`
              : stats.creditGroupsExist
                ? 'None issued yet this period'
                : 'No group pays with store credit'
          }
        />
      </div>

      <div className="cols" style={{ alignItems: 'stretch' }}>
        <section className="card pad16 stack g12" style={{ flex: '1 1 360px', minWidth: 0 }}>
          <div className="spread">
            <h2 className="h2">Allowance spending by month</h2>
            <span className="sm mut">{data.period.never ? 'Last 3 months' : capitalise(data.period.this)}</span>
          </div>
          {data.series.length === 0 ? (
            <p className="mut">No group has an allowance yet, so there is nothing to chart.</p>
          ) : (
            <>
              <div
                className="inline"
                style={{
                  alignItems: 'flex-end',
                  gap: 12,
                  padding: '8px 12px 0',
                  borderBottom: '1px solid #ebebeb',
                  flexWrap: 'nowrap',
                }}
                role="img"
                aria-label={data.months
                  .map(
                    (month) =>
                      `${month.label}: ${moneyShort(
                        month.parts.reduce((sum, part) => sum + part.cents, 0),
                        currency,
                      )}`,
                  )
                  .join(', ')}
              >
                {data.months.map((month) => {
                  const total = month.parts.reduce((sum, part) => sum + part.cents, 0);
                  const visible = month.parts.filter((part) => part.cents > 0);
                  return (
                    <div key={month.label} className="stack g8" style={{ flex: 1, alignItems: 'center' }}>
                      <span className="sm num strong">{moneyShort(total, currency)}</span>
                      <div
                        style={{
                          width: 56,
                          height: 180,
                          display: 'flex',
                          flexDirection: 'column-reverse',
                          gap: 2,
                        }}
                      >
                        {visible.map((part, index) => (
                          <div
                            key={part.colour}
                            style={{
                              height: Math.max(2, Math.round((part.cents / chartMax) * 178)),
                              background: part.colour,
                              borderRadius:
                                visible.length === 1
                                  ? 6
                                  : index === 0
                                    ? '2px 2px 6px 6px'
                                    : index === visible.length - 1
                                      ? '6px 6px 2px 2px'
                                      : 2,
                            }}
                          />
                        ))}
                      </div>
                      <span className="sm mut">{month.label}</span>
                    </div>
                  );
                })}
              </div>
              <div className="inline g16 sm">
                {data.series.map((item) => (
                  <span key={item.id} className="inline g6">
                    <span className="legend-dot" style={{ background: item.colour }} />
                    {item.name} <span className="num mut">{moneyShort(item.cents, currency)}</span>
                  </span>
                ))}
              </div>
            </>
          )}
          {data.untracked.map((group) => (
            <p key={group.name} className="hint">
              {group.name} has no allowance, so its {moneyShort(group.cents, currency)} in orders isn&apos;t counted
              here.
            </p>
          ))}
        </section>

        <section className="card clip" style={{ flex: '2 1 480px', minWidth: 0 }}>
          <div className="card-head">
            <h2 className="h2">Groups</h2>
            <Link to="/app/groups">All groups</Link>
          </div>
          {data.groups.length === 0 ? (
            <div className="row">
              <span className="grow mut">No groups yet.</span>
              <Link to="/app/groups/new">Create a group</Link>
            </div>
          ) : null}
          {data.groups.map((group) => {
            const percent =
              group.totalCents && group.totalCents > 0 ? Math.round((group.spentCents / group.totalCents) * 100) : 0;
            const tone = group.totalCents === null ? 'teal' : percent > 100 ? 'bad' : percent >= 75 ? 'warn' : 'teal';
            return (
              <div
                key={group.id}
                className="row"
                style={{ flexDirection: 'column', alignItems: 'stretch', gap: 8, padding: '14px 16px' }}
              >
                <div className="inline g8">
                  <Link to={`/app/groups/${group.id}`} className="ink" style={{ fontWeight: 650 }}>
                    {group.name}
                  </Link>
                  <Chip>tag: {group.tag}</Chip>
                  {group.allowanceCents === null ? (
                    <Chip>No cap</Chip>
                  ) : (
                    <Chip tone="teal">
                      {moneyShort(group.allowanceCents, currency)}{' '}
                      {group.periodName === 'NEVER' ? 'in total' : `/ ${PERIOD_WORD[group.periodName]}`}
                    </Chip>
                  )}
                  {group.storeCredit && group.allowanceCents !== null ? <Chip tone="credit">store credit</Chip> : null}
                  {group.maxOrderValueCents !== null ? (
                    <Chip>Max {moneyShort(group.maxOrderValueCents, currency)} an order</Chip>
                  ) : null}
                  {group.locked.map((title) => (
                    <Chip key={title}>{title} only</Chip>
                  ))}
                  {group.enabled ? null : <Chip tone="warn">Paused</Chip>}
                  <span className="sm mut push">{plural(group.people, 'person', 'people')}</span>
                </div>
                <div className="inline g12" style={{ flexWrap: 'nowrap' }}>
                  <div className="grow">
                    <Bar percent={percent} tone={tone} label={`${String(percent)}% used`} />
                  </div>
                  <span className="sm mut num" style={{ whiteSpace: 'nowrap' }}>
                    {group.totalCents === null
                      ? 'No cap to track'
                      : `${moneyShort(group.spentCents, currency)} of ${moneyShort(group.totalCents, currency)}`}
                    {tone === 'warn' ? ' · Low' : tone === 'bad' ? ' · Over' : ''}
                  </span>
                </div>
              </div>
            );
          })}
          {data.period.resetDay && data.resetGroups.length > 0 ? (
            <div className="row sm mut" style={{ background: '#fafafa' }}>
              <Icon name="clock" size={14} color="#616161" />
              <span className="grow">
                Next reset {data.period.resetDay}: {joinNames(data.resetGroups)} start again at their full allowance.
              </span>
            </div>
          ) : null}
        </section>
      </div>

      <section className="card pad16">
        <div className="spread" style={{ marginBottom: 12 }}>
          <h2 className="h2">Recent activity</h2>
          <Link to="/app/audit">Open the audit log</Link>
        </div>
        {data.recent.length === 0 ? (
          <p className="mut">Nothing yet. Changes and orders show up here.</p>
        ) : (
          <ol className="grid-2" style={{ listStyle: 'none', padding: 0, margin: 0, gap: '14px 32px' }}>
            {data.recent.map((event) => (
              <li key={event.id} className="inline g10" style={{ alignItems: 'flex-start', flexWrap: 'nowrap' }}>
                <span className="feed-dot" style={{ background: event.colour }} />
                <div>
                  <WithAmounts text={event.summary} />
                  <div className="sm mut">
                    {event.who} · {event.when}
                  </div>
                </div>
              </li>
            ))}
          </ol>
        )}
      </section>
    </div>
  );
}

function capitalise(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function joinNames(names: readonly string[]): string {
  if (names.length <= 1) return names[0] ?? '';
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1] ?? ''}`;
}

function Stat({
  icon,
  tile,
  label,
  value,
  foot,
  bar,
}: {
  icon: IconName;
  tile: [string, string];
  label: string;
  value: string;
  foot: string;
  bar?: React.ReactNode;
}) {
  return (
    <div className="card pad16 stack g10">
      <div className="inline g8 mut">
        <Tile icon={icon} background={tile[0]} color={tile[1]} size={28} />
        <span style={{ fontWeight: 550 }}>{label}</span>
      </div>
      <div className="figure num">{value}</div>
      {bar ? <div className="stat-bar">{bar}</div> : null}
      <div className="sm mut stat-foot">{foot}</div>
    </div>
  );
}

const STEPS: Record<SetupStep['key'], { title: string; text: string }> = {
  group: {
    title: 'Create a group',
    text: 'A group is a customer tag with an allowance and limits, such as Staff with $500 a quarter.',
  },
  rule: { title: 'Lock a collection', text: 'Only the groups you pick can buy it, for example Staff Uniforms.' },
  employees: {
    title: 'Add your employees',
    text: 'Upload a CSV or pick existing customers. We tag them in your store so checkout knows their group.',
  },
  preview: {
    title: 'Try a cart in checkout preview',
    text: 'See exactly what a staff member sees before anyone does.',
  },
  checkout: {
    title: 'Turn on checkout rules',
    text: 'Start with Warn only if you want to watch for a week before blocking.',
  },
};

function StepActions({ step }: { step: SetupStep['key'] }) {
  switch (step) {
    case 'group':
      return (
        <>
          <Link className="btn p" to="/app/groups/new?template=uniform">
            <Icon name="plus" size={15} />
            Create a group
          </Link>
          <Link className="btn" to="/app/groups/new">
            Start from scratch
          </Link>
        </>
      );
    case 'rule':
      return (
        <Link className="btn p" to="/app/rules/new">
          <Icon name="lock" size={15} />
          Lock a collection
        </Link>
      );
    case 'employees':
      return (
        <>
          <Link className="btn p" to="/app/employees/import">
            <Icon name="upload" size={15} />
            Upload a CSV
          </Link>
          <Link className="btn" to="/app/groups">
            Pick customers
          </Link>
          <DownloadButton href="/app/employees/template" filename="employees-template.csv">
            <Icon name="download" size={15} />
            Download the template
          </DownloadButton>
        </>
      );
    case 'preview':
      return (
        <Link className="btn p" to="/app/preview">
          <Icon name="eye" size={15} />
          Open checkout preview
        </Link>
      );
    case 'checkout':
      return (
        <Link className="btn p" to="/app/settings#checkout">
          <Icon name="shield" size={15} />
          Choose what checkout does
        </Link>
      );
  }
}

function SetupGuide({ steps }: { steps: SetupStep[] }) {
  const done = steps.filter((step) => step.done).length;
  const current = steps.find((step) => !step.done)?.key;
  return (
    <div className="page">
      <PageHeader
        title="Welcome to Staff Store"
        subtitle="Five short steps and your staff can shop with their own allowances."
        actions={
          <Form method="post">
            <button type="submit" name="intent" value="skip-guide" className="btn g">
              Skip the guide
            </button>
          </Form>
        }
      />
      <div className="cols">
        <section className="card clip col-main" style={{ gap: 0 }}>
          <div className="pad16 stack g10">
            <div className="spread">
              <h2 className="h2">Setup guide</h2>
              <span className="sm mut num">
                {done} of {steps.length} done
              </span>
            </div>
            <Bar
              percent={(done / steps.length) * 100}
              label={`${String(done)} of ${String(steps.length)} steps done`}
            />
          </div>
          <ol style={{ listStyle: 'none', margin: 0, padding: 0 }}>
            {steps.map((step, index) => {
              const now = step.key === current;
              return (
                <li
                  key={step.key}
                  className="row top"
                  style={{ padding: '14px 16px', background: now ? '#f7fbfa' : undefined }}
                  aria-current={now ? 'step' : undefined}
                >
                  {step.done ? (
                    <span className="step-mark done">
                      <Icon name="check" size={14} color="#fff" stroke={3} />
                    </span>
                  ) : (
                    <span className={now ? 'step-mark now' : 'step-mark'} />
                  )}
                  <div className="grow" style={{ minWidth: 0 }}>
                    <div
                      style={{
                        fontWeight: 650,
                        color: step.done ? '#616161' : now ? '#1a1a1a' : '#303030',
                        textDecoration: step.done ? 'line-through' : undefined,
                      }}
                    >
                      {index + 1}. {STEPS[step.key].title}
                      {step.done ? <span className="sr-only"> (done)</span> : null}
                    </div>
                    <p className="mut" style={{ marginTop: 2 }}>
                      {STEPS[step.key].text}
                    </p>
                    {now ? (
                      <div className="inline g8" style={{ marginTop: 12 }}>
                        <StepActions step={step.key} />
                      </div>
                    ) : null}
                  </div>
                </li>
              );
            })}
          </ol>
        </section>
        <div className="col-side">
          <section className="card pad16 stack g14">
            <h2 className="h2">How it works</h2>
            <HowItem icon="tag" tile={['#e6f4f1', '#0f766e']} title="Tags decide the group">
              A customer tagged staff is in Staff.
            </HowItem>
            <HowItem icon="wallet" tile={['#eef0ff', '#4338ca']} title="Orders count against the allowance">
              Cancelled orders give the money back.
            </HowItem>
            <HowItem icon="shield" tile={['#e3f5ec', '#0c5132']} title="Checkout checks every cart">
              Over the limit? The shopper sees why and can fix it.
            </HowItem>
          </section>
          <section className="card pad16 note-info">
            <div className="inline g10" style={{ alignItems: 'flex-start', flexWrap: 'nowrap' }}>
              <Icon name="info" size={18} color="#2b3a9e" />
              <div>
                <div style={{ fontWeight: 650 }}>Nothing changes for other customers</div>
                <p className="sm" style={{ marginTop: 2 }}>
                  Shoppers without a group tag check out exactly as before.
                </p>
              </div>
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}

function HowItem({
  icon,
  tile,
  title,
  children,
}: {
  icon: IconName;
  tile: [string, string];
  title: string;
  children: React.ReactNode;
}) {
  return (
    <div className="inline g10" style={{ alignItems: 'flex-start', flexWrap: 'nowrap' }}>
      <Tile icon={icon} background={tile[0]} color={tile[1]} size={32} />
      <div>
        <div style={{ fontWeight: 650 }}>{title}</div>
        <p className="mut sm">{children}</p>
      </div>
    </div>
  );
}

export const headers: HeadersFunction = (headersArgs) => {
  return boundary.headers(headersArgs);
};
