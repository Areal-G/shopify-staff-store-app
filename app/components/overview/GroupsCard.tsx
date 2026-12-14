import { Link } from 'react-router';
import { joinNames, moneyShort, plural } from '../../lib/format';
import type { OverviewData } from '../../services/overview-page.server';
import { Bar, Chip, Icon, usageTone } from '../ui';

const PERIOD_WORD = { MONTH: '/ month', QUARTER: '/ quarter', YEAR: '/ year', NEVER: 'in total' } as const;
const TONE_WORD = { teal: '', info: '', warn: ' · Low', bad: ' · Over' } as const;

function GroupRow({ group, currency }: { group: OverviewData['groups'][number]; currency: string }) {
  const total = group.totalCents;
  const percent = total && total > 0 ? Math.round((group.spentCents / total) * 100) : 0;
  const tone = total === null ? 'teal' : usageTone(group.spentCents, total);
  return (
    <div className="row group-row">
      <div className="inline g8">
        <Link to={`/app/groups/${group.id}`} className="ink strong">
          {group.name}
        </Link>
        {/* A phone shows only the name, Paused and the bar (board 13). */}
        <span className="contents hide-phone">
          <Chip>tag: {group.tag}</Chip>
          {group.allowanceCents === null ? (
            <Chip>No cap</Chip>
          ) : (
            <Chip tone="teal">
              {moneyShort(group.allowanceCents, currency)} {PERIOD_WORD[group.periodName]}
            </Chip>
          )}
          {group.storeCredit && group.allowanceCents !== null ? <Chip tone="credit">store credit</Chip> : null}
          {group.maxOrderValueCents !== null ? (
            <Chip>Max {moneyShort(group.maxOrderValueCents, currency)} an order</Chip>
          ) : null}
          {group.locked.map((title) => (
            <Chip key={title}>{title} only</Chip>
          ))}
        </span>
        {group.enabled ? null : <Chip tone="warn">Paused</Chip>}
        <span className="sm mut push hide-phone">{plural(group.people, 'person', 'people')}</span>
      </div>
      <div className="inline g12 nowrap-row">
        <div className="grow">
          <Bar percent={percent} tone={tone} label={`${String(percent)}% used`} />
        </div>
        <span className="sm mut num nowrap">
          {total === null
            ? 'No cap to track'
            : `${moneyShort(group.spentCents, currency)} of ${moneyShort(total, currency)}`}
          {TONE_WORD[tone]}
        </span>
      </div>
    </div>
  );
}

export function GroupsCard({
  groups,
  resetGroups,
  period,
  currency,
}: Pick<OverviewData, 'groups' | 'resetGroups' | 'period' | 'currency'>) {
  return (
    <section className="card clip groups-card">
      <div className="card-head">
        <h2 className="h2">Groups</h2>
        <Link to="/app/groups">All groups</Link>
      </div>
      {groups.length === 0 ? (
        <div className="row">
          <span className="grow mut">No groups yet.</span>
          <Link to="/app/groups/new">Create a group</Link>
        </div>
      ) : null}
      {groups.map((group) => (
        <GroupRow key={group.id} group={group} currency={currency} />
      ))}
      {period.resetDay && resetGroups.length > 0 ? (
        <div className="row sm mut reset-note">
          <Icon name="clock" size={14} className="c-muted" />
          <span className="grow">
            Next reset {period.resetDay}: {joinNames(resetGroups)} start again at their full allowance.
          </span>
        </div>
      ) : null}
    </section>
  );
}
